"""Shared configuration field structure — the single source of truth.

The native Options flow, the card-editor WebSocket API and runtime
evaluation all validate against this one module (requirement 3 of
養液桶狀態卡.txt): the same fields, the same validation boundary,
and no second copy of the schema.

Field values are stored in the config entry options. ``None`` in a changes
batch means "clear this field"; the whole batch is rejected atomically when
any field or cross-field rule fails.
"""
from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping
from hashlib import sha256

METRICS = ("ph", "ec", "do", "temp")
MAX_SAFE_NUMBER = 2**53 - 1

_ENTITY = re.compile(r"^[a-z0-9_]+\.[a-z0-9_]+$")
_SERVICE = re.compile(r"^[a-z0-9_]+\.[a-z0-9_]+$")
_EVENT = re.compile(r"^[a-z0-9_]+$")


class _Bad(ValueError):
    """Internal: a single field failed its checker."""


def _entity(value):
    if not isinstance(value, str) or not _ENTITY.fullmatch(value) or len(value) > 128:
        raise _Bad("invalid entity ID")
    return value


def _switch_entity(value):
    entity = _entity(value)
    if not entity.startswith("switch."):
        raise _Bad("must be a switch entity")
    return entity


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise _Bad("must be a number")
    number = float(value)
    if not math.isfinite(number) or abs(number) > MAX_SAFE_NUMBER:
        raise _Bad("number out of range")
    return number


def _positive(value):
    number = _number(value)
    if number <= 0:
        raise _Bad("must be positive")
    return number


def _nonnegative(value):
    number = _number(value)
    if number < 0:
        raise _Bad("must not be negative")
    return number


def _bool(value):
    if not isinstance(value, bool):
        raise _Bad("must be true or false")
    return value


def _text(maxlen):
    def check(value):
        if not isinstance(value, str):
            raise _Bad("must be text")
        stripped = value.strip()
        if len(stripped) > maxlen:
            raise _Bad(f"too long (max {maxlen})")
        return stripped
    return check


def _name(value):
    stripped = _text(64)(value)
    if not stripped:
        raise _Bad("must not be empty")
    return stripped


def _service(value):
    if not isinstance(value, str) or not _SERVICE.fullmatch(value) or len(value) > 128:
        raise _Bad("invalid service (expected domain.service)")
    return value


def _event_type(value):
    if not isinstance(value, str) or not _EVENT.fullmatch(value) or len(value) > 64:
        raise _Bad("invalid event type (lowercase letters, digits, underscore)")
    return value


def _action_data(value):
    if not isinstance(value, Mapping) or len(value) > 16:
        raise _Bad("must be a mapping of at most 16 entries")
    out = {}
    for key, item in value.items():
        if not isinstance(key, str) or not key or len(key) > 64:
            raise _Bad("invalid data key")
        if isinstance(item, bool):
            out[key] = item
        elif isinstance(item, (int, float)):
            number = float(item)
            if not math.isfinite(number) or abs(number) > MAX_SAFE_NUMBER:
                raise _Bad("invalid data number")
            out[key] = item
        elif isinstance(item, str):
            if len(item) > 256:
                raise _Bad("invalid data text")
            out[key] = item
        else:
            raise _Bad("data values must be text, number or bool")
    return out


# The single field table. Every consumer is built from these checkers.
FIELDS = {
    "name": _name,
    "subtitle": _text(64),
    "ph_sensor": _entity,
    "ec_sensor": _entity,
    "do_sensor": _entity,
    "temp_sensor": _entity,
    "level_sensor": _entity,
    "refill_switch": _switch_entity,
    "scale_max": _positive,
    "refill_low": _nonnegative,
    "refill_high": _nonnegative,
    "level_alarm_low": _number,
    "level_alarm_high": _number,
    "event_enabled": _bool,
    "event_type": _event_type,
    "recovery_event_type": _event_type,
    "action_service": _service,
    "action_data": _action_data,
}
for _metric in METRICS:
    FIELDS[f"{_metric}_low"] = _number
    FIELDS[f"{_metric}_high"] = _number
    FIELDS[f"{_metric}_enabled"] = _bool

DEFAULTS = {
    "subtitle": "",
    "event_enabled": True,
    "event_type": "uninus_nutrient_alarm",
    "recovery_event_type": "uninus_nutrient_recovery",
}


def _field_type(key):
    """UI input kind for one field — the card editor renders from this."""
    if key.endswith("_sensor"):
        return "entity"
    if key == "refill_switch":
        return "switch"
    if (key in ("scale_max", "refill_low", "refill_high",
                "level_alarm_low", "level_alarm_high")
            or key.endswith(("_low", "_high"))):
        return "number"
    if key.endswith("_enabled"):
        return "bool"
    if key == "action_service":
        return "service"
    if key == "action_data":
        return "json"
    return "text"


# Single source for both transports: the card editor renders inputs from
# these types; validation always runs server-side against FIELDS.
FIELD_TYPES = {key: _field_type(key) for key in FIELDS}


class SchemaError(Exception):
    """Validation failure with per-field messages (mirrors flow error keys)."""

    def __init__(self, errors: dict):
        self.errors = dict(errors)
        super().__init__("; ".join(f"{key}: {msg}" for key, msg in sorted(self.errors.items())))


def _cross_field(errors, cleaned):
    """Cross-field rules, run after per-field cleaning."""

    def has(key):
        return key in cleaned

    if has("level_sensor") and not has("scale_max"):
        errors["scale_max"] = "required when a level sensor is bound"

    band = [key for key in ("refill_low", "refill_high") if has(key)]
    if band:
        if len(band) < 2:
            errors["refill_low"] = "refill band needs both low and high"
            errors["refill_high"] = "refill band needs both low and high"
        else:
            if cleaned["refill_low"] >= cleaned["refill_high"]:
                errors["refill_high"] = "must be above the refill lower bound"
            if not has("level_sensor"):
                errors["level_sensor"] = "required for a refill band"
            elif has("scale_max") and cleaned["refill_high"] > cleaned["scale_max"]:
                errors["refill_high"] = "must not exceed the gauge scale"

    for metric in METRICS:
        low, high = f"{metric}_low", f"{metric}_high"
        if has(low) and has(high) and cleaned[low] >= cleaned[high]:
            errors[high] = "must be above the warning lower bound"


def validate(options, *, require_name=False):
    """Validate a full options mapping; returns a cleaned copy.

    Raises ``SchemaError`` with per-field messages when anything fails.
    """
    if not isinstance(options, Mapping):
        raise SchemaError({"options": "must be a mapping"})
    errors = {}
    cleaned = {}
    for key, value in options.items():
        check = FIELDS.get(key)
        if check is None:
            errors[key] = "unknown field"
            continue
        try:
            cleaned[key] = check(value)
        except _Bad as exc:
            errors[key] = str(exc)
    if require_name and "name" not in cleaned and "name" not in errors:
        errors["name"] = "required"
    _cross_field(errors, cleaned)
    if errors:
        raise SchemaError(errors)
    return cleaned


def validate_changes(current, changes):
    """Merge a partial changes batch over ``current`` and validate the result.

    ``None`` values clear the field. Any unknown or invalid key rejects the
    whole batch atomically — nothing is partially applied.
    """
    if not isinstance(current, Mapping) or not isinstance(changes, Mapping):
        raise SchemaError({"changes": "must be mappings"})
    errors = {key: "unknown field" for key in changes if key not in FIELDS}
    if errors:
        raise SchemaError(errors)
    merged = dict(current)
    for key, value in changes.items():
        if value is None:
            merged.pop(key, None)
        else:
            merged[key] = value
    return validate(merged, require_name="name" not in merged)


def with_defaults(options):
    """Return options with runtime defaults filled in (never stored)."""
    out = dict(options)
    for key, value in DEFAULTS.items():
        out.setdefault(key, value)
    return out


def revision(options):
    """Content fingerprint for optimistic-concurrency saves."""

    def normalize(value):
        if isinstance(value, Mapping):
            return {key: normalize(value[key]) for key in sorted(value)}
        if isinstance(value, bool):
            return value
        if isinstance(value, (int, float)):
            return float(value)
        return value

    payload = json.dumps(normalize(options), sort_keys=True,
                         separators=(",", ":"), ensure_ascii=False)
    return sha256(payload.encode("utf-8")).hexdigest()