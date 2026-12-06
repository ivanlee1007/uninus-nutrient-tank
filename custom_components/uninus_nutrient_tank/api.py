"""Card-editor configuration transport: admin-only WebSocket API with CAS.

The pure core (:func:`apply_save`, :func:`is_active_admin`) is unit-tested;
the ``websocket_command`` handlers are thin glue that authorize, delegate to
the core, persist through ``async_update_entry`` and read the result back.

Wire contract (v1), mirroring the shipped uninus-water-control pattern:

``{type: "<domain>/config_get", version: 1, entry_id}``
    → ``{version: 1, entry_id, revision, tank, fields}``
``{type: "<domain>/config_save", version: 1, entry_id, if_revision, changes}``
    → ``{version: 1, entry_id, revision, tank}``

``changes`` values follow the shared field table; ``null`` clears a field.
Errors are sanitized wire codes: ``unauthorized``, ``entry_not_loaded``,
``settings_unavailable``, ``stale_revision``, ``invalid_format``.
"""
from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant.components import websocket_api as ws
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from .const import DOMAIN
from .schema import FIELD_TYPES, FIELDS, SchemaError, revision, validate, validate_changes, with_defaults


class SaveError(HomeAssistantError):
    """Atomic save failure with a sanitized, wire-safe code."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def is_active_admin(user) -> bool:
    """Only active, non-system human accounts with admin rights may save."""
    return (
        user is not None
        and bool(getattr(user, "is_active", False))
        and bool(getattr(user, "is_admin", False))
        and not bool(getattr(user, "system_generated", False))
    )


def apply_save(current_options, if_revision, changes):
    """CAS core: verify the revision, then merge + validate atomically.

    Returns the cleaned merged mapping. Raises ``SaveError("stale_revision")``
    when the caller's revision no longer matches, or ``SchemaError`` with
    per-field messages when any change is invalid — nothing is applied.
    """
    if not isinstance(if_revision, str) or if_revision != revision(current_options):
        raise SaveError("stale_revision")
    return validate_changes(current_options, changes)


async def _authorize(hass: HomeAssistant, connection) -> None:
    user = await hass.auth.async_get_user(connection.user.id)
    token = hass.auth.async_get_refresh_token(connection.refresh_token_id)
    if not is_active_admin(user):
        raise SaveError("unauthorized")
    if token is None or token.user is not user:
        raise SaveError("unauthorized")


def _entry_or_error(hass: HomeAssistant, entry_id):
    entry = hass.config_entries.async_get_entry(entry_id)
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        raise SaveError("entry_not_loaded")
    return entry


def _current_options(hass: HomeAssistant, entry) -> dict:
    try:
        return validate(entry.data)
    except SchemaError as exc:
        raise SaveError("settings_unavailable") from exc


@ws.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/config_get",
        vol.Required("version"): 1,
        vol.Required("entry_id"): str,
    }
)
@ws.async_response
async def ws_config_get(hass: HomeAssistant, connection, msg):
    try:
        await _authorize(hass, connection)
        entry = _entry_or_error(hass, msg["entry_id"])
        options = _current_options(hass, entry)
    except SaveError as err:
        connection.send_error(msg["id"], err.code, str(err))
        return
    connection.send_result(msg["id"], {
        "version": 1,
        "entry_id": entry.entry_id,
        "revision": revision(options),
        "tank": with_defaults(options),
        "fields": sorted(FIELDS),
        "field_types": dict(FIELD_TYPES),
    })


@ws.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/config_save",
        vol.Required("version"): 1,
        vol.Required("entry_id"): str,
        vol.Required("if_revision"): str,
        vol.Required("changes"): dict,
    }
)
@ws.async_response
async def ws_config_save(hass: HomeAssistant, connection, msg):
    try:
        await _authorize(hass, connection)
        entry = _entry_or_error(hass, msg["entry_id"])
        current = _current_options(hass, entry)
        try:
            merged = apply_save(current, msg["if_revision"], msg["changes"])
        except SchemaError as exc:
            # Per-field messages are our own validation text — safe to show.
            connection.send_error(msg["id"], "invalid_format", str(exc))
            return
        hass.config_entries.async_update_entry(entry, data=merged)
        stored = hass.config_entries.async_get_entry(entry.entry_id)
        if stored is None or stored.data != merged:
            raise SaveError("settings_unavailable")
    except SaveError as err:
        connection.send_error(msg["id"], err.code, str(err))
        return
    connection.send_result(msg["id"], {
        "version": 1,
        "entry_id": entry.entry_id,
        "revision": revision(merged),
        "tank": with_defaults(merged),
    })


@ws.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/entries_get",
        vol.Required("version"): 1,
    }
)
@ws.async_response
async def ws_entries_get(hass: HomeAssistant, connection, msg):
    """List this integration's entries so the card can bind or pick one."""
    try:
        await _authorize(hass, connection)
        entries = [
            {
                "entry_id": entry.entry_id,
                "name": str(entry.data.get("name") or entry.title),
                "loaded": entry.state is ConfigEntryState.LOADED,
            }
            for entry in hass.config_entries.async_entries(DOMAIN)
        ]
    except SaveError as err:
        connection.send_error(msg["id"], err.code, str(err))
        return
    connection.send_result(msg["id"], {"version": 1, "entries": entries})


def register(hass: HomeAssistant) -> None:
    """Attach the config WebSocket commands to a running Home Assistant."""
    ws.async_register_command(hass, ws_config_get)
    ws.async_register_command(hass, ws_config_save)
    ws.async_register_command(hass, ws_entries_get)