"""Hearth: dashboard cards for heating, security and chores, room thermostats, and the chores log."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse, callback
from homeassistant.exceptions import ServiceValidationError
import homeassistant.helpers.config_validation as cv
from homeassistant.helpers.typing import ConfigType

from .const import CONF_PEOPLE, DOMAIN, FRONTEND_URL, MAX_SCORE, MIN_SCORE, VERSION
from .data import ChoresData, person_for_user

PLATFORMS = [Platform.CLIMATE, Platform.SENSOR]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

type HearthConfigEntry = ConfigEntry[ChoresData]

SCORE = vol.All(vol.Coerce(int), vol.Range(min=MIN_SCORE, max=MAX_SCORE))

SCHEMA_LOG = vol.Schema(
    {
        vol.Required("chore"): cv.string,
        vol.Optional("person"): cv.string,
        vol.Optional("time"): cv.datetime,
        vol.Optional("id"): vol.All(cv.string, vol.Length(min=1, max=40)),
    }
)
SCHEMA_REMOVE = vol.Schema({vol.Required("id"): cv.string})
SCHEMA_ENTRY_TIME = vol.Schema({vol.Required("id"): cv.string, vol.Required("time"): cv.datetime})
SCHEMA_ADD = vol.Schema(
    {
        vol.Required("name"): cv.string,
        vol.Optional("size", default=""): cv.string,
        vol.Optional("group"): cv.string,
        vol.Optional("scores", default={}): {cv.string: SCORE},
        vol.Optional("key"): cv.string,
        vol.Optional("added_by"): cv.string,
        vol.Optional("added_at"): cv.datetime,
    }
)
SCHEMA_UPDATE = vol.Schema(
    {
        vol.Required("chore"): cv.string,
        vol.Optional("name"): cv.string,
        vol.Optional("size"): cv.string,
        vol.Optional("group"): cv.string,
    }
)
SCHEMA_SCORE = vol.Schema(
    {
        vol.Required("chore"): cv.string,
        vol.Optional("person"): cv.string,
        vol.Required("score"): vol.Any(None, SCORE),
    }
)
SCHEMA_DELETE = vol.Schema({vol.Required("chore"): vol.All(cv.ensure_list, [cv.string])})
SCHEMA_WORD_ADD = vol.Schema({vol.Required("word"): cv.string, vol.Required("finds"): cv.string})
SCHEMA_WORD_REMOVE = vol.Schema({vol.Required("word"): cv.string, vol.Optional("finds"): cv.string})


def _data(hass: HomeAssistant) -> ChoresData:
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    if not entries:
        raise ServiceValidationError("Hearth isn't set up")
    return entries[0].runtime_data


def _caller(hass: HomeAssistant, call: ServiceCall) -> str | None:
    return person_for_user(hass, call.context.user_id)


def _who(hass: HomeAssistant, call: ServiceCall) -> str:
    who = call.data.get("person") or _caller(hass, call)
    if not who:
        raise ServiceValidationError("Say who did it: person is needed when the caller isn't one of the people")
    return who


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Serve the cards and load them on every dashboard; register the actions and the websocket command."""
    # No dashboard resource needed: the frontend loads this module itself. The version
    # in the URL makes browsers fetch the new file after an update.
    await hass.http.async_register_static_paths(
        [StaticPathConfig(FRONTEND_URL, str(Path(__file__).parent / "frontend" / "hearth.js"), True)]
    )
    add_extra_js_url(hass, f"{FRONTEND_URL}?v={VERSION}")

    @callback
    def log_chore(call: ServiceCall) -> ServiceResponse:
        entry = _data(hass).log_chore(
            call.data["chore"],
            _who(hass, call),
            by=_caller(hass, call),
            when=call.data.get("time"),
            entry_id=call.data.get("id"),
        )
        return {"entry": entry}

    @callback
    def remove_entry(call: ServiceCall) -> None:
        _data(hass).remove_entry(call.data["id"])

    @callback
    def set_entry_time(call: ServiceCall) -> ServiceResponse:
        return {"entry": _data(hass).set_entry_time(call.data["id"], call.data["time"])}

    @callback
    def add_chore(call: ServiceCall) -> ServiceResponse:
        data = _data(hass)
        chore = data.add_chore(
            call.data["name"],
            size=call.data["size"],
            group=call.data.get("group") or "Other",
            scores=call.data["scores"],
            key=call.data.get("key"),
            added_by=call.data.get("added_by") or _caller(hass, call),
            added_at=call.data.get("added_at"),
        )
        return {"chore": chore}

    @callback
    def update_chore(call: ServiceCall) -> ServiceResponse:
        chore = _data(hass).update_chore(
            call.data["chore"], name=call.data.get("name"), size=call.data.get("size"), group=call.data.get("group")
        )
        return {"chore": chore}

    @callback
    def set_score(call: ServiceCall) -> ServiceResponse:
        chore = _data(hass).set_score(call.data["chore"], _who(hass, call), call.data["score"])
        return {"chore": chore}

    @callback
    def delete_chore(call: ServiceCall) -> None:
        _data(hass).delete_chores(call.data["chore"])

    @callback
    def add_search_word(call: ServiceCall) -> None:
        _data(hass).add_search_word(call.data["word"], call.data["finds"])

    @callback
    def remove_search_word(call: ServiceCall) -> None:
        _data(hass).remove_search_word(call.data["word"], call.data.get("finds"))

    opt = SupportsResponse.OPTIONAL
    hass.services.async_register(DOMAIN, "log_chore", log_chore, SCHEMA_LOG, opt)
    hass.services.async_register(DOMAIN, "remove_entry", remove_entry, SCHEMA_REMOVE)
    hass.services.async_register(DOMAIN, "set_entry_time", set_entry_time, SCHEMA_ENTRY_TIME, opt)
    hass.services.async_register(DOMAIN, "add_chore", add_chore, SCHEMA_ADD, opt)
    hass.services.async_register(DOMAIN, "update_chore", update_chore, SCHEMA_UPDATE, opt)
    hass.services.async_register(DOMAIN, "set_score", set_score, SCHEMA_SCORE, opt)
    hass.services.async_register(DOMAIN, "delete_chore", delete_chore, SCHEMA_DELETE)
    hass.services.async_register(DOMAIN, "add_search_word", add_search_word, SCHEMA_WORD_ADD)
    hass.services.async_register(DOMAIN, "remove_search_word", remove_search_word, SCHEMA_WORD_REMOVE)
    websocket_api.async_register_command(hass, ws_subscribe)
    return True


@websocket_api.websocket_command({vol.Required("type"): "hearth/chores/subscribe"})
@callback
def ws_subscribe(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """Send everything now, and again after every change. Any signed-in user may read it."""
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    if not entries:
        connection.send_error(msg["id"], "not_loaded", "Hearth isn't set up")
        return
    data: ChoresData = entries[0].runtime_data

    @callback
    def forward() -> None:
        connection.send_message(websocket_api.event_message(msg["id"], data.snapshot()))

    connection.subscriptions[msg["id"]] = data.async_listen(forward)
    connection.send_result(msg["id"])
    forward()


async def async_setup_entry(hass: HomeAssistant, entry: HearthConfigEntry) -> bool:
    people = [p.split(".", 1)[1] for p in entry.options.get(CONF_PEOPLE, [])]
    data = ChoresData(hass, people)
    await data.async_load()
    entry.runtime_data = data
    entry.async_on_unload(entry.add_update_listener(_options_changed))
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def _options_changed(hass: HomeAssistant, entry: HearthConfigEntry) -> None:
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: HearthConfigEntry) -> bool:
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        await entry.runtime_data.async_save_now()
    return unloaded
