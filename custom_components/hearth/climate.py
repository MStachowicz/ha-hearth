"""Room thermostats: each keeps a room at its target by driving the room's own valves or thermostats.

The decisions are in heating.py. This reads the sensors, windows and valves from Home Assistant,
sends the valves their commands, and is the thermostat people and automations see.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from datetime import datetime, timedelta
import logging
import time
from typing import Any

from homeassistant.components.climate import (
    ATTR_CURRENT_HUMIDITY,
    ATTR_CURRENT_TEMPERATURE,
    ATTR_HVAC_MODE,
    ATTR_MAX_TEMP,
    ATTR_MIN_TEMP,
    ATTR_TARGET_TEMP_STEP,
    DOMAIN as CLIMATE_DOMAIN,
    SERVICE_SET_HVAC_MODE,
    SERVICE_SET_TEMPERATURE,
    ClimateEntity,
    ClimateEntityFeature,
    HVACAction,
    HVACMode,
)
from homeassistant.config_entries import ConfigSubentry
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_TEMPERATURE,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
    UnitOfTemperature,
)
from homeassistant.core import Context, Event, EventStateChangedData, HomeAssistant, State, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.event import async_track_state_change_event, async_track_time_interval
from homeassistant.helpers.restore_state import RestoredExtraData, RestoreEntity

from . import HearthConfigEntry
from .const import (
    CONF_CLOSE_DELAY,
    CONF_CONTROL,
    CONF_HUMIDITY,
    CONF_MAX,
    CONF_OPEN_DELAY,
    CONF_SENSORS,
    CONF_VALVES,
    CONF_WINDOWS,
    DEFAULT_MAX,
    DOMAIN,
    MIN_TEMP,
    SUBENTRY_THERMOSTAT,
)
from .heating import (
    HEAT,
    HOLD_READING,
    OFF,
    Command,
    RoomReading,
    Valve,
    ValveLink,
    WindowPause,
    average,
    needs_heat,
    number,
    valve_target,
)

_LOGGER = logging.getLogger(__name__)

PARALLEL_UPDATES = 0
TICK = timedelta(seconds=10)
SEND_TIMEOUT = 30
STEP = 0.5
START_TARGET = 20.0


async def async_setup_entry(
    hass: HomeAssistant, entry: HearthConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    for subentry in entry.subentries.values():
        if subentry.subentry_type == SUBENTRY_THERMOSTAT:
            async_add_entities([RoomThermostat(subentry)], config_subentry_id=subentry.subentry_id)


def _there(state: State | None) -> bool:
    return state is not None and state.state not in (STATE_UNAVAILABLE, STATE_UNKNOWN)


def _valve(state: State | None) -> Valve:
    if state is None or not _there(state):
        return Valve()
    return Valve(
        True,
        state.state,
        number(state.attributes.get(ATTR_TEMPERATURE)),
        number(state.attributes.get(ATTR_CURRENT_TEMPERATURE)),
    )


class RoomThermostat(ClimateEntity, RestoreEntity):
    _attr_has_entity_name = True
    _attr_name = None
    _attr_should_poll = False
    _attr_native_temperature_unit = UnitOfTemperature.CELSIUS
    _attr_hvac_modes = [HVACMode.HEAT, HVACMode.OFF]
    _attr_supported_features = (
        ClimateEntityFeature.TARGET_TEMPERATURE | ClimateEntityFeature.TURN_ON | ClimateEntityFeature.TURN_OFF
    )
    _attr_target_temperature_step = STEP
    _attr_min_temp = MIN_TEMP

    def __init__(self, subentry: ConfigSubentry) -> None:
        conf = subentry.data
        self._valves: list[str] = list(conf[CONF_VALVES])
        self._sensors: list[str] = list(conf.get(CONF_SENSORS) or [])
        self._humidity: list[str] = list(conf.get(CONF_HUMIDITY) or [])
        self._windows: list[str] = list(conf.get(CONF_WINDOWS) or [])
        self._control: bool = conf.get(CONF_CONTROL, False)
        self._attr_max_temp = float(conf.get(CONF_MAX) or DEFAULT_MAX)
        self._attr_unique_id = subentry.subentry_id
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, subentry.subentry_id)},
            name=subentry.title,
            manufacturer="Hearth",
            model="Thermostat",
        )
        self._mode: str | None = None  # None until it's known, on the very first start
        self._target = START_TARGET
        self._needs_heat = False
        self._room = RoomReading()
        self._pause = WindowPause(_seconds(conf.get(CONF_OPEN_DELAY)), _seconds(conf.get(CONF_CLOSE_DELAY)))
        self._links = {valve: ValveLink() for valve in self._valves}
        self._wanted: dict[str, Command] = {}
        self._sending: set[str] = set()
        self._failing: set[str] = set()

    # --- starting up ---

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        # Only when starting: a change of entity ID also comes through here, with everything still in place.
        if self._mode is None and (extra := await self.async_get_last_extra_data()) is not None:
            self._restore(extra.as_dict())
        self.async_on_remove(
            async_track_state_change_event(self.hass, self._valves, self._valve_changed)
        )
        if others := {*self._sensors, *self._humidity, *self._windows}:
            self.async_on_remove(async_track_state_change_event(self.hass, others, self._something_changed))
        self.async_on_remove(async_track_time_interval(self.hass, self._tick, TICK))
        self._work_out()

    def _restore(self, saved: dict[str, Any]) -> None:
        if saved.get("mode") in (HEAT, OFF):
            self._mode = saved["mode"]
        if (target := number(saved.get("target"))) is not None:
            self._target = self._tidy(target)
        # Still paused, if the window is still open: a restart mustn't start the wait again.
        self._pause.paused = saved.get("paused") is True
        # The sensors take a minute to appear after a restart. Until then, go by the last reading if it's recent.
        read_at = number(saved.get("room_at"))
        if read_at is not None and 0 <= time.time() - read_at <= HOLD_READING:
            self._room.update([number(saved.get("room"))], self.hass.loop.time())
        for valve, target in (saved.get("heat_targets") or {}).items():
            if valve in self._links:
                self._links[valve].heat_target = number(target)

    @property
    def extra_restore_state_data(self) -> RestoredExtraData:
        return RestoredExtraData(
            {
                "mode": self._mode,
                "target": self._target,
                "paused": self._pause.paused,
                "room": self._room.value,
                "room_at": time.time(),
                "heat_targets": {valve: link.heat_target for valve, link in self._links.items()},
            }
        )

    # --- what it shows ---

    @property
    def available(self) -> bool:
        """Out of reach when all its valves are, as nothing it's asked would happen."""
        return any(_there(self.hass.states.get(v)) for v in self._valves)

    @property
    def hvac_action(self) -> HVACAction | None:
        if self._mode is None:
            return None
        if self._mode == OFF:
            return HVACAction.OFF
        if self._pause.paused:
            return HVACAction.IDLE
        if self._sensors and self._room.value is not None:
            heating = self._needs_heat
        else:
            reading = self.native_current_temperature
            heating = reading is not None and reading < self._target
        return HVACAction.HEATING if heating else HVACAction.IDLE

    @property
    def hvac_mode(self) -> HVACMode | None:
        return HVACMode(self._mode) if self._mode else None

    @property
    def native_target_temperature(self) -> float:
        return self._target

    @property
    def native_current_temperature(self) -> float | None:
        value = self._room.value if self._sensors else None
        if value is None:
            value = average(_valve(self.hass.states.get(v)).temperature for v in self._valves)
        return None if value is None else round(value, 2)

    @property
    def current_humidity(self) -> float | None:
        if self._humidity:
            value = average(self._readings(self._humidity))
        else:
            states = (self.hass.states.get(v) for v in self._valves)
            value = average(number(s.attributes.get(ATTR_CURRENT_HUMIDITY)) for s in states if s)
        return None if value is None else round(value, 1)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {
            "window_open": self._pause.paused,
            "heating_blocked_by": "window" if self._pause.paused and self._mode == HEAT else None,
            "controlling": self._control,
            # What each valve should be set to, whether or not Hearth is the one setting it.
            "valve_settings": {valve: str(command) for valve, command in self._wanted.items()},
            "valves_offline": [v for v in self._valves if not _there(self.hass.states.get(v))],
            "sensors_offline": [s for s in self._sensors if self._reading(s) is None],
        }

    # --- what people and automations ask for ---

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        self._ask(mode=HEAT if hvac_mode == HVACMode.HEAT else OFF)

    async def async_set_temperature(self, **kwargs: Any) -> None:
        mode = kwargs.get(ATTR_HVAC_MODE)
        self._ask(
            mode=None if mode is None else HEAT if mode == HVACMode.HEAT else OFF,
            target=number(kwargs.get(ATTR_TEMPERATURE)),
        )

    async def async_turn_on(self) -> None:
        self._ask(mode=HEAT)

    async def async_turn_off(self) -> None:
        self._ask(mode=OFF)

    @callback
    def _ask(self, mode: str | None = None, target: float | None = None, turned: ValveLink | None = None) -> None:
        """Someone wants something else. Mode and target change together, never one before the other.

        turned: the valve they did it at, which is left alone until they've finished.
        """
        if mode is not None:
            self._mode = mode
        if target is not None:
            self._target = self._tidy(target)
        for link in self._links.values():
            if link is not turned:
                link.hurry()
        self._work_out()

    def _tidy(self, target: float) -> float:
        return min(max(round(target / STEP) * STEP, self.min_temp), self.max_temp)

    # --- keeping the room there ---

    @callback
    def _tick(self, _now: datetime) -> None:
        self._work_out()

    @callback
    def _something_changed(self, _event: Event[EventStateChangedData]) -> None:
        self._work_out()

    @callback
    def _valve_changed(self, event: Event[EventStateChangedData]) -> None:
        valve = event.data["entity_id"]
        if self._control and self._mode is not None:
            change = self._links[valve].report(
                _valve(event.data["old_state"]), _valve(event.data["new_state"]), self.hass.loop.time()
            )
            if change:
                _LOGGER.debug("%s: %s was changed by hand: %s", self.entity_id, valve, change)
                # A context of its own, so automations can tell this was a person and not another automation.
                self.async_set_context(Context())
                self._ask(change.mode, change.target, self._links[valve])
                return
        self._work_out()

    def _reading(self, entity_id: str) -> float | None:
        state = self.hass.states.get(entity_id)
        return number(state.state) if state else None

    def _readings(self, entity_ids: list[str]) -> list[float | None]:
        return [self._reading(e) for e in entity_ids]

    @callback
    def _work_out(self) -> None:
        """Look at everything, decide, tell the valves, and show the result."""
        now = self.hass.loop.time()
        if self._mode is None:
            self._start_from_valve()
        room = self._room.update(self._readings(self._sensors), now) if self._sensors else None
        paused = self._pause.update(self._window_open(), now)
        off = self._mode == OFF or paused
        self._needs_heat = not off and room is not None and needs_heat(self._needs_heat, self._target, room)
        if self._mode is not None and not (self._sensors and not off and self._room.waiting(now)):
            for valve in self._valves:
                self._drive(valve, room, off, now)
        self.async_write_ha_state()

    def _window_open(self) -> bool | None:
        states = [self.hass.states.get(w) for w in self._windows]
        if any(s is not None and s.state == STATE_ON for s in states):
            return True
        return False if all(_there(s) for s in states) else None

    def _start_from_valve(self) -> None:
        """The very first start: take over what the valve is doing."""
        for entity_id in self._valves:
            valve = _valve(self.hass.states.get(entity_id))
            if valve.available:
                self._mode = OFF if valve.mode == OFF else HEAT
                if valve.target is not None:
                    self._target = self._tidy(valve.target)
                return

    @callback
    def _drive(self, entity_id: str, room: float | None, off: bool, now: float) -> None:
        state = self.hass.states.get(entity_id)
        valve = _valve(state)
        if state is None or not valve.available:
            return
        link = self._links[entity_id]
        attrs: Mapping[str, Any] = state.attributes
        link.step = max(STEP, number(attrs.get(ATTR_TARGET_TEMP_STEP)) or STEP)
        if off:
            wanted = Command(OFF)
        else:
            low = max(self.min_temp, number(attrs.get(ATTR_MIN_TEMP)) or self.min_temp)
            high = min(self.max_temp, number(attrs.get(ATTR_MAX_TEMP)) or self.max_temp)
            kept = valve.target if valve.mode == HEAT and not link.urgent else None
            wanted = Command(
                HEAT,
                valve_target(self._target, room, valve.temperature, self._needs_heat, link.step, low, high, kept),
            )
        self._wanted[entity_id] = wanted
        if not self._control or entity_id in self._sending:
            return
        shut = not off and room is not None and not self._needs_heat
        if command := link.next(valve, wanted, now, shut=shut):
            self._sending.add(entity_id)
            self.hass.async_create_task(self._send(entity_id, command), f"hearth {entity_id}")

    async def _send(self, entity_id: str, command: Command) -> None:
        data: dict[str, Any] = {ATTR_ENTITY_ID: entity_id}
        if command.mode == OFF:
            service = SERVICE_SET_HVAC_MODE
            data[ATTR_HVAC_MODE] = HVACMode.OFF
        else:
            # On and the temperature in one go: on its own, a Tado switches on at whatever it was set to last.
            service = SERVICE_SET_TEMPERATURE
            data |= {ATTR_HVAC_MODE: HVACMode.HEAT, ATTR_TEMPERATURE: command.target}
        try:
            async with asyncio.timeout(SEND_TIMEOUT):
                await self.hass.services.async_call(CLIMATE_DOMAIN, service, data, blocking=True, context=Context())
        except Exception as err:  # noqa: BLE001 - whatever the valve's integration raises, try again later
            if entity_id not in self._failing:
                self._failing.add(entity_id)
                _LOGGER.warning("%s couldn't set %s to %s, will keep trying: %r", self.entity_id, entity_id, command, err)
        else:
            if entity_id in self._failing:
                self._failing.discard(entity_id)
                _LOGGER.warning("%s can set %s again", self.entity_id, entity_id)
        finally:
            self._sending.discard(entity_id)


def _seconds(delay: dict[str, int] | None) -> float:
    return cv.time_period_dict(delay).total_seconds() if delay else 0
