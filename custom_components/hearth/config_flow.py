"""Set up Hearth: pick the people who share the chores."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers.selector import EntitySelector, EntitySelectorConfig

from .const import CONF_PEOPLE, DOMAIN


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
