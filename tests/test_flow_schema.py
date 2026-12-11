"""Slice 5 (RED→GREEN): the native flows render the SAME shared field
structure as the card-editor WebSocket API (requirement 3 of
養液桶狀態卡.txt): one field table, one validation boundary.
"""
import pytest

from custom_components.uninus_nutrient_tank import schema
from custom_components.uninus_nutrient_tank.config_flow import (
    merge_user_input,
    parse_action_data_input,
    tank_schema,
)


def test_number_selectors_use_step_any_for_decimal_thresholds():
    """Regression: HA's NumberSelector defaults to step=1, so the settings UI
    frontend rejected decimal thresholds (EC 0.3/1.1 → "closest valid values
    0 and 1"). Every numeric field must use step="any", matching the card
    editor's step="any" inputs and the server-side float validation."""
    from homeassistant.helpers.selector import NumberSelector

    from custom_components.uninus_nutrient_tank.config_flow import (
        _NUMBER_FIELDS,
        _selector,
    )

    assert {"ec_low", "ec_high", "ph_low", "do_high", "temp_low",
            "scale_max", "refill_low", "level_alarm_high"} <= _NUMBER_FIELDS
    for key in _NUMBER_FIELDS:
        sel = _selector(key)
        assert isinstance(sel, NumberSelector), key
        assert sel.config.get("step") == "any", key


def test_flow_schema_exposes_exactly_the_shared_fields():
    built = tank_schema()
    keys = {getattr(marker, "schema", marker) for marker in built.schema}
    assert keys == set(schema.FIELDS)


def test_action_data_input_parsing():
    assert parse_action_data_input("") == {}
    assert parse_action_data_input("   ") == {}
    assert parse_action_data_input('{"message": "DO {value}"}') == {"message": "DO {value}"}
    for bad in ("nope", "[1,2]", "5", '"str"', "{"):
        with pytest.raises(ValueError):
            parse_action_data_input(bad)


def test_merge_user_input_clears_empties_and_parses_json():
    current = {"name": "t", "subtitle": "old", "ph_low": 5.8, "action_data": {"m": "x"}}
    merged = merge_user_input(current, {
        "name": "t",
        "subtitle": "",          # cleared text → removed
        "ph_low": 5.5,           # updated number
        "action_data": '{"m": "y"}',  # JSON text → dict
    })
    assert "subtitle" not in merged
    assert merged["ph_low"] == 5.5
    assert merged["action_data"] == {"m": "y"}


def test_merge_user_input_keeps_untouched_fields():
    current = {"name": "t", "ec_sensor": "sensor.ec"}
    merged = merge_user_input(current, {"name": "t"})
    assert merged["ec_sensor"] == "sensor.ec"


def test_merge_user_input_rejects_bad_action_data_json():
    with pytest.raises(ValueError):
        merge_user_input({"name": "t"}, {"action_data": "not json"})


def test_config_flow_class_is_registered_for_its_domain():
    """HA resolves flow handlers via HANDLERS registration (domain= kwarg).

    Regression guard for the .223 field report: without ``domain=DOMAIN`` on
    the class, HA 2026.12 answers "Invalid handler specified" when starting
    the config flow even though flow_handlers lists the domain.
    """
    from homeassistant.config_entries import HANDLERS

    import custom_components.uninus_nutrient_tank.config_flow  # noqa: F401

    assert HANDLERS.get("uninus_nutrient_tank") is not None


def test_flow_schema_serializes_for_the_frontend():
    """HA 2026.12 (probatio) serializes data_schema into the form field list.

    Regression guard for the .223 field report: bare callables as schema
    values are not serializable ("unable to serialize schema"), so flow
    creation answered 500. Fields must be selector instances. Skipped where
    probatio is absent (HA 2025.12 leg).
    """
    probatio = pytest.importorskip("probatio")
    from homeassistant.helpers import config_validation as cv

    for values in ({}, {"name": "t", "ph_low": 5.8, "action_data": {"m": 1}}):
        built = tank_schema(required=("name",), values=values)
        fields = probatio.to_field_list(built, custom_serializer=cv.custom_serializer)
        assert isinstance(fields, list)
        assert {field["name"] for field in fields} == set(schema.FIELDS)