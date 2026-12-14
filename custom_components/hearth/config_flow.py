"""Set up Hearth: pick the people who share the chores, and add room thermostats."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import (
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    ConfigSubentryFlow,
    OptionsFlow,
    SubentryFlowResult,
)
from homeassistant.const import CONF_NAME
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.selector import (
    BooleanSelector,
    DurationSelector,
    EntitySelector,
    EntitySelectorConfig,
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    TextSelector,
)

from .const import (
    CONF_CLOSE_DELAY,
    CONF_CONTROL,
    CONF_HUMIDITY,
    CONF_MAX,
    CONF_OPEN_DELAY,
    CONF_PEOPLE,
    CONF_SENSORS,
    CONF_VALVES,
    CONF_WINDOWS,
    DEFAULT_MAX,
    DOMAIN,
    SUBENTRY_THERMOSTAT,
)


def _schema(default: list[str] | None = None) -> vol.Schema:
    return vol.Schema(
        {
            vol.Required(CONF_PEOPLE, default=default or []): EntitySelector(
                EntitySelectorConfig(domain="person", multiple=True)
            )
        }
    )


class HearthConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            if len(user_input[CONF_PEOPLE]) < 1:
                errors["base"] = "no_people"
            else:
                return self.async_create_entry(title="Hearth", data={}, options={CONF_PEOPLE: user_input[CONF_PEOPLE]})
        return self.async_show_form(step_id="user", data_schema=_schema(), errors=errors)

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return HearthOptionsFlow()

    @classmethod
    @callback
    def async_get_supported_subentry_types(cls, config_entry: ConfigEntry) -> dict[str, type[ConfigSubentryFlow]]:
        return {SUBENTRY_THERMOSTAT: ThermostatFlow}


class HearthOptionsFlow(OptionsFlow):
    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            if len(user_input[CONF_PEOPLE]) < 1:
                errors["base"] = "no_people"
            else:
                return self.async_create_entry(data={CONF_PEOPLE: user_input[CONF_PEOPLE]})
        return self.async_show_form(
            step_id="init", data_schema=_schema(self.config_entry.options.get(CONF_PEOPLE)), errors=errors
        )


def _entities(domain: str, device_class: str | None = None) -> EntitySelector:
    config = EntitySelectorConfig(domain=domain, multiple=True)
    if device_class:
        config["device_class"] = device_class
    return EntitySelector(config)


THERMOSTAT_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_NAME): TextSelector(),
        vol.Required(CONF_VALVES): _entities("climate"),
        vol.Optional(CONF_SENSORS, default=list): _entities("sensor", "temperature"),
        vol.Optional(CONF_HUMIDITY, default=list): _entities("sensor", "humidity"),
        vol.Optional(CONF_WINDOWS, default=list): _entities("binary_sensor"),
        vol.Optional(CONF_OPEN_DELAY, default={"minutes": 2}): DurationSelector(),
        vol.Optional(CONF_CLOSE_DELAY, default={"minutes": 0}): DurationSelector(),
        vol.Required(CONF_MAX, default=DEFAULT_MAX): NumberSelector(
            NumberSelectorConfig(min=15, max=35, step=0.5, unit_of_measurement="°C", mode=NumberSelectorMode.BOX)
        ),
        vol.Required(CONF_CONTROL, default=True): BooleanSelector(),
    }
)


class ThermostatFlow(ConfigSubentryFlow):
    """Add a room's thermostat, or change one."""

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        return self._form("user", user_input, None)

    async def async_step_reconfigure(self, user_input: dict[str, Any] | None = None) -> SubentryFlowResult:
        return self._form("reconfigure", user_input, self._get_reconfigure_subentry().subentry_id)

    @callback
    def _form(self, step: str, user_input: dict[str, Any] | None, editing: str | None) -> SubentryFlowResult:
        entry = self._get_entry()
        errors: dict[str, str] = {}
        if user_input is not None:
            errors = self._check(entry, user_input, editing)
            if not errors:
                data = dict(user_input)
                title = data.pop(CONF_NAME).strip()
                if editing is None:
                    return self.async_create_entry(title=title, data=data)
                return self.async_update_and_abort(entry, entry.subentries[editing], title=title, data=data)
            shown = user_input
        elif editing is not None:
            subentry = entry.subentries[editing]
            shown = {CONF_NAME: subentry.title, **subentry.data}
        else:
            shown = {}
        return self.async_show_form(
            step_id=step, data_schema=self.add_suggested_values_to_schema(THERMOSTAT_SCHEMA, shown), errors=errors
        )

    @callback
    def _check(self, entry: ConfigEntry, data: dict[str, Any], editing: str | None) -> dict[str, str]:
        if not data[CONF_NAME].strip():
            return {CONF_NAME: "no_name"}
        if not data[CONF_VALVES]:
            return {CONF_VALVES: "no_valves"}
        registry = er.async_get(self.hass)
        if any((e := registry.async_get(v)) is not None and e.platform == DOMAIN for v in data[CONF_VALVES]):
            return {CONF_VALVES: "own_thermostat"}
        if data[CONF_CONTROL]:
            # Two thermostats setting one valve would fight over it. Any number may watch.
            for other in entry.subentries.values():
                if (
                    other.subentry_type == SUBENTRY_THERMOSTAT
                    and other.subentry_id != editing
                    and other.data.get(CONF_CONTROL)
                    and set(other.data[CONF_VALVES]) & set(data[CONF_VALVES])
                ):
                    return {CONF_VALVES: "valve_in_use"}
        return {}
