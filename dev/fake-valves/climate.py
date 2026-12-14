"""Set up from configuration.yaml: climate: [{platform: fake_valves}]. Makes climate.fake_1 to climate.fake_4."""

import asyncio

import voluptuous as vol

from homeassistant.components.climate import ClimateEntity, ClimateEntityFeature, HVACAction, HVACMode
from homeassistant.const import UnitOfTemperature
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv


async def async_setup_platform(hass, config, async_add_entities, discovery_info=None):
    valves = {f"climate.fake_{n}": FakeValve(n) for n in range(1, 5)}
    async_add_entities(valves.values())

    async def fake(call):
        data = dict(call.data)
        await valves[data.pop("entity_id")].async_fake(**data)

    # Not an entity service: Home Assistant doesn't pass those on to an entity that's out of reach.
    hass.services.async_register(
        "fake_valves",
        "fake",
        fake,
        vol.Schema({
            vol.Required("entity_id"): vol.In(valves),
            vol.Optional("turn"): vol.Coerce(float),  # someone turns the dial
            vol.Optional("switch"): vol.In(["heat", "off"]),  # someone switches it
            vol.Optional("reads"): vol.Coerce(float),
            vol.Optional("there"): cv.boolean,
            vol.Optional("refuse"): cv.boolean,
            vol.Optional("stale"): vol.Any(None, vol.Coerce(float)),  # shown first when switched on, like a Tado
            vol.Optional("delay"): vol.Coerce(float),
            vol.Optional("forget"): cv.boolean,  # clear the count and list of commands
        }),
    )


class FakeValve(ClimateEntity):
    _attr_should_poll = False
    _attr_native_temperature_unit = UnitOfTemperature.CELSIUS
    _attr_hvac_modes = [HVACMode.OFF, HVACMode.HEAT]
    _attr_supported_features = (
        ClimateEntityFeature.TARGET_TEMPERATURE | ClimateEntityFeature.TURN_ON | ClimateEntityFeature.TURN_OFF
    )
    _attr_min_temp = 5
    _attr_max_temp = 25

    def __init__(self, n):
        self._attr_name = f"Fake {n}"
        self._attr_unique_id = f"fake_{n}"
        self._mode = HVACMode.HEAT
        self._target = 18.0
        self._attr_native_current_temperature = 20.0
        self._attr_current_humidity = 50
        self._refuse, self._stale, self._delay = False, None, 0.0
        self._got = []

    @property
    def hvac_mode(self):
        return self._mode

    @property
    def native_target_temperature(self):
        return self._target if self._mode == HVACMode.HEAT else None

    @property
    def hvac_action(self):
        on = self._mode == HVACMode.HEAT and self._target > self._attr_native_current_temperature
        return HVACAction.HEATING if on else HVACAction.IDLE

    @property
    def extra_state_attributes(self):
        return {"got": self._got}

    async def _take(self, mode, target):
        self._got = [*self._got, f"{mode} {target}" if target is not None else str(mode)]
        if self._refuse:
            self.async_write_ha_state()
            raise HomeAssistantError("fake refusal")
        if self._delay:
            await asyncio.sleep(self._delay)
        if mode == HVACMode.HEAT and self._mode == HVACMode.OFF and self._stale is not None:
            self._mode, self._target = mode, self._stale
            self.async_write_ha_state()
            await asyncio.sleep(0.05)
        self._mode = mode
        if target is not None:
            self._target = target
        self.async_write_ha_state()

    async def async_set_hvac_mode(self, hvac_mode):
        await self._take(hvac_mode, None)

    async def async_set_temperature(self, temperature=None, hvac_mode=None, **_):
        await self._take(hvac_mode or self._mode, temperature)

    async def async_fake(self, turn=None, switch=None, reads=None, there=None, refuse=None, delay=None, forget=False, **kw):
        # A person's hand has nothing to do with whichever call came last.
        self._context = None
        if switch is not None:
            self._mode = HVACMode(switch)
        if turn is not None:
            self._target = turn
        if reads is not None:
            self._attr_native_current_temperature = reads
        if there is not None:
            self._attr_available = there
        if refuse is not None:
            self._refuse = refuse
        if "stale" in kw:
            self._stale = kw["stale"]
        if delay is not None:
            self._delay = delay
        if forget:
            self._got = []
        self.async_write_ha_state()
