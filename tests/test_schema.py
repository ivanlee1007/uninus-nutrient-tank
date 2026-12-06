"""Slice 1 (RED→GREEN): shared config field structure.

The same fields and validation back the native Options flow, the card-editor
WebSocket API and runtime evaluation (requirement 3 of 養液桶狀態卡.txt):
one schema module, one validation boundary, no second copy of the fields.
"""
import math

import pytest

from custom_components.uninus_nutrient_tank.schema import SchemaError, revision, validate, validate_changes

BASE = {"name": "養液桶 (1-1)", "level_sensor": "sensor.tank_level", "scale_max": 2.5}


def test_minimal_valid_passes_and_strips_text():
    out = validate({**BASE, "subtitle": " 水耕養液監測 "}, require_name=True)
    assert out["name"] == "養液桶 (1-1)"
    assert out["subtitle"] == "水耕養液監測"
    assert out["scale_max"] == 2.5


def test_missing_name_rejected_when_required():
    with pytest.raises(SchemaError):
        validate({"level_sensor": "sensor.a", "scale_max": 1}, require_name=True)


@pytest.mark.parametrize("bad", ["Sensor.X", "nodot", "sensor.", ".x", "sensor.a b", 42])
def test_bad_entity_ids_rejected(bad):
    with pytest.raises(SchemaError):
        validate({**BASE, "ph_sensor": bad})


def test_refill_switch_must_be_switch_domain():
    validate({**BASE, "refill_switch": "switch.pump"})
    with pytest.raises(SchemaError):
        validate({**BASE, "refill_switch": "button.pump"})


def test_level_sensor_requires_positive_scale():
    with pytest.raises(SchemaError):
        validate({"name": "t", "level_sensor": "sensor.a"})
    with pytest.raises(SchemaError):
        validate({**BASE, "scale_max": 0})
    with pytest.raises(SchemaError):
        validate({**BASE, "scale_max": -1})


def test_refill_band_requires_both_order_and_scale_cap():
    validate({**BASE, "refill_low": 0.8, "refill_high": 2.0})
    with pytest.raises(SchemaError):
        validate({**BASE, "refill_low": 0.8})
    with pytest.raises(SchemaError):
        validate({**BASE, "refill_low": 2.0, "refill_high": 0.8})
    with pytest.raises(SchemaError):
        validate({**BASE, "refill_low": 0.8, "refill_high": 2.6})
    with pytest.raises(SchemaError):
        validate({"name": "t", "refill_low": 0.5, "refill_high": 1.5})  # band without level sensor


def test_metric_thresholds_independent_with_order_rule():
    validate({**BASE, "ph_low": 5.8, "ph_high": 8.2})
    validate({**BASE, "ph_low": 5.8})
    with pytest.raises(SchemaError):
        validate({**BASE, "ph_low": 8.2, "ph_high": 5.8})
    validate({**BASE, "ph_enabled": False, "ph_low": 5.8, "ph_high": 8.2})


def test_action_service_format():
    validate({**BASE, "action_service": "notify.persistent_notification"})
    for bad in ("notify", "notify.", ".x", "Notify.app", "notify.app extra"):
        with pytest.raises(SchemaError):
            validate({**BASE, "action_service": bad})


def test_event_type_format():
    validate({**BASE, "event_type": "uninus_nutrient_alarm"})
    with pytest.raises(SchemaError):
        validate({**BASE, "event_type": "Bad Event"})


def test_action_data_value_types():
    validate({**BASE, "action_service": "notify.persistent_notification",
              "action_data": {"message": "DO {value}", "grpid": 1, "sticky": True, "n": 1.5}})
    with pytest.raises(SchemaError):
        validate({**BASE, "action_data": {"x": [1, 2]}})


def test_numbers_reject_nan_inf_bool_and_unsafe():
    for bad in (math.nan, math.inf, True, False, 2**53):
        with pytest.raises(SchemaError):
            validate({**BASE, "ph_low": bad})


def test_unknown_field_rejected():
    with pytest.raises(SchemaError):
        validate({**BASE, "typo_field": 1})


# ---- changes API (card editor / WebSocket save) ----

def test_changes_merge_and_null_clears():
    current = {**BASE, "subtitle": "old"}
    out = validate_changes(current, {"subtitle": None, "ph_low": 5.5})
    assert "subtitle" not in out
    assert out["ph_low"] == 5.5
    assert out["name"] == BASE["name"]


def test_validate_accepts_readonly_mappings():
    """HA 2026.12 exposes ConfigEntry.data as MappingProxyType, not dict.

    Regression guard for the .223 field report ("Tank configuration is
    invalid: options: must be a mapping"): every isinstance check must use
    collections.abc.Mapping so read-only entry mappings validate too.
    """
    from types import MappingProxyType

    out = validate(MappingProxyType(BASE))
    assert out == BASE
    assert isinstance(out, dict)  # cleaned output is always a plain dict

    merged = validate_changes(MappingProxyType(BASE), {"subtitle": "x"})
    assert merged["subtitle"] == "x"
    assert revision(MappingProxyType(BASE)) == revision(BASE)


def test_changes_unknown_or_invalid_key_rejects_wholesale():
    current = {**BASE}
    with pytest.raises(SchemaError):
        validate_changes(current, {"nope": 1})
    with pytest.raises(SchemaError):
        validate_changes(current, {"ph_low": "abc"})
    with pytest.raises(SchemaError):
        validate_changes(current, {"refill_low": 2.5, "refill_high": 2.0})


def test_revision_is_content_hash_and_order_insensitive():
    a = revision({"b": 1, "a": 2})
    b = revision({"a": 2, "b": 1})
    c = revision({"a": 2, "b": 2})
    assert a == b
    assert a != c
    assert isinstance(a, str) and len(a) == 64