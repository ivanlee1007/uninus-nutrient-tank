"""Native configuration flows — one config entry per tank.

The setup and options flows render the SAME shared field table as the
card-editor WebSocket API (requirement 3 of 養液桶狀態卡.txt): one field
structure, one validation boundary. The tank configuration lives in
``entry.data``; the options flow writes back through ``async_update_entry``
so there is exactly one source of truth.

Form semantics: fields left untouched keep their current value (suggested
values pre-fill the form); explicitly emptied text clears an optional field;
``action_data`` is edited as a JSON object string and parsed/validated here.
"""
from __future__ import annotations

import json
import uuid
from collections.abc import Mapping

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers.selector import (
    BooleanSelector,
    EntitySelector,
    NumberSelector,
    TextSelector,
)

from .const import DOMAIN
from .schema import FIELDS, SchemaError, validate

_NUMBER_FIELDS = frozenset({
    "scale_max", "refill_low", "refill_high", "level_alarm_low", "level_alarm_high",
    "ph_low", "ph_high", "ec_low", "ec_high", "do_low", "do_high", "temp_low", "temp_high",
})
_BOOL_FIELDS = frozenset({"event_enabled", "ph_enabled", "ec_enabled", "do_enabled", "temp_enabled"})


def parse_action_data_input(text) -> dict:
    """Parse the flow's JSON-object text field; raise ValueError on bad input."""
    if not isinstance(text, str) or not text.strip():
        return {}
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError("action data must be valid JSON") from exc
    if not isinstance(data, dict):
        raise ValueError("action data must be a JSON object")
    return data


def merge_user_input(current: dict, user_input: dict) -> dict:
    """Merge form input over current values; empties clear, JSON parses."""
    merged = dict(current)
    for key, value in user_input.items():
        if key == "action_data":
            parsed = parse_action_data_input(value if isinstance(value, str) else "")
            if parsed:
                merged[key] = parsed
            else:
                merged.pop(key, None)
        elif value is None or (isinstance(value, str) and not value.strip()):
            merged.pop(key, None)
        else:
            merged[key] = value
    return merged


def _selector(key: str):
    """Form control for one shared field — also the schema's validator.

    HA 2026.12 (probatio) serializes the flow's data_schema into a field
    list for the form UI; bare callables are not serializable there (flow
    creation then answers 500). Selector instances are the canonical,
    serializable pattern (core integrations and water-control use them).
    All detailed rules still run handler-side through ``schema.validate``.
    """
    if key.endswith("_sensor"):
        return EntitySelector({"domain": ["sensor"]})
    if key == "refill_switch":
        return EntitySelector({"domain": ["switch"]})
    if key in _NUMBER_FIELDS:
        # step="any": HA's NumberSelector defaults to step=1, and the settings
        # UI frontend then rejects decimal thresholds (EC 0.3 → "closest valid
        # value 0/1"). "any" matches the card editor's step="any" inputs and
        # the server-side float validation in schema.py.
        return NumberSelector({"mode": "box", "step": "any"})
    if key in _BOOL_FIELDS:
        return BooleanSelector()
    return TextSelector()


def tank_schema(*, required=(), values=None):
    """Build the vol.Schema rendering every shared field (optionally pre-filled)."""
    values = values or {}
    fields = {}
    for key in FIELDS:
        suggested = values.get(key)
        if key == "action_data" and isinstance(suggested, Mapping):
            suggested = json.dumps(suggested, ensure_ascii=False)
        if suggested is None:
            marker = vol.Required(key) if key in required else vol.Optional(key)
        else:
            marker = (
                vol.Required(key, description={"suggested_value": suggested})
                if key in required
                else vol.Optional(key, description={"suggested_value": suggested})
            )
        fields[marker] = _selector(key)
    return vol.Schema(fields)


def _submit(errors: dict, user_input: dict, current: dict) -> dict | None:
    """Merge + validate one form submission; returns cleaned data or None."""
    try:
        merged = merge_user_input(current, user_input)
    except ValueError as exc:
        errors["action_data"] = str(exc)
        return None
    try:
        return validate(merged, require_name=True)
    except SchemaError as exc:
        errors.update(exc.errors)
        return None


class NutrientTankConfigFlow(ConfigFlow, domain=DOMAIN):
    """Add a tank: name plus optional sensors, band, thresholds and bindings.

    ``domain=DOMAIN`` is mandatory: since HA 2025.12+ (and required on the
    2026.12 test host) ConfigFlow subclasses register into HANDLERS only via
    this class keyword — without it the flow manager answers
    "Invalid handler specified" even though the integration is discovered.
    """

    VERSION = 1

    async def async_step_user(
        self, user_input: dict | None = None
    ) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            cleaned = _submit(errors, user_input, {})
            if cleaned is not None:
                await self.async_set_unique_id(uuid.uuid4().hex)
                self._abort_if_unique_id_configured()
                return self.async_create_entry(title=cleaned["name"], data=cleaned)
        return self.async_show_form(
            step_id="user",
            data_schema=tank_schema(required=("name",), values=user_input or {}),
            errors=errors,
        )

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return NutrientTankOptionsFlow()


class NutrientTankOptionsFlow(OptionsFlow):
    """Edit the same field structure after setup."""

    async def async_step_init(
        self, user_input: dict | None = None
    ) -> ConfigFlowResult:
        entry = self.config_entry
        errors: dict[str, str] = {}
        if user_input is not None:
            cleaned = _submit(errors, user_input, entry.data)
            if cleaned is not None:
                self.hass.config_entries.async_update_entry(entry, data=cleaned)
                return self.async_create_entry(title="", data={})
        return self.async_show_form(
            step_id="init",
            data_schema=tank_schema(required=("name",), values=entry.data),
            errors=errors,
        )