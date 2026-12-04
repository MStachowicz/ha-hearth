"""Points per person: all time, and the last 7 days."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from homeassistant.components.sensor import SensorEntity, SensorStateClass
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.util import dt as dt_util

from . import HearthConfigEntry
from .const import DOMAIN
from .data import ChoresData


async def async_setup_entry(
    hass: HomeAssistant, entry: HearthConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    data = entry.runtime_data
    entities: list[SensorEntity] = []
    for person in data.people:
        state = hass.states.get(f"person.{person}")
        name = state.name if state else person.capitalize()
        entities.append(ChoresPoints(entry, data, person, name, week=False))
        entities.append(ChoresPoints(entry, data, person, name, week=True))
    async_add_entities(entities)


class ChoresPoints(SensorEntity):
    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_native_unit_of_measurement = "points"
    _attr_icon = "mdi:broom"

    def __init__(self, entry: HearthConfigEntry, data: ChoresData, person: str, name: str, week: bool) -> None:
        self._data = data
        self._person = person
        self._week = week
        self._attr_name = f"{name} points last 7 days" if week else f"{name} points"
        self._attr_unique_id = f"{entry.entry_id}_{person}_{'week' if week else 'total'}"
        # The all-time total only goes down when an entry is removed, so "total" rather than total_increasing.
        self._attr_state_class = SensorStateClass.MEASUREMENT if week else SensorStateClass.TOTAL
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)}, name="Chores", entry_type=DeviceEntryType.SERVICE
        )

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(self._data.async_listen(self.async_write_ha_state))
        if self._week:
            # Entries drop out of the last 7 days with nothing changing, so look again now and then.
            self.async_on_remove(
                async_track_time_interval(self.hass, self._tick, timedelta(minutes=10))
            )

    @callback
    def _tick(self, _now: Any) -> None:
        self.async_write_ha_state()

    @property
    def native_value(self) -> int:
        since = dt_util.utcnow() - timedelta(days=7) if self._week else None
        return self._data.points_for(self._person, since)

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        if self._week:
            return None
        return {"person": f"person.{self._person}", "chores_logged": self._data.count_for(self._person)}
