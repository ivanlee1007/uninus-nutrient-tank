"""Slice 2 (RED→GREEN): pure threshold evaluation, no Home Assistant imports.

The runtime feeds bound-entity snapshots ({entity_id: {state, unit}}) into
``evaluate`` and acts on its result; the logic itself is fully testable here.
"""
import pytest

from custom_components.uninus_nutrient_tank.alarm import evaluate, parse_level, parse_number
from custom_components.uninus_nutrient_tank.schema import with_defaults

BASE = {"name": "測試桶", "level_sensor": "sensor.level"}


def snap(state, unit=None):
    return {"state": state, "unit": unit}


def test_metric_alarm_fires_below_low_and_above_high():
    options = {**BASE, "ph_sensor": "sensor.ph", "ph_low": 5.8, "ph_high": 8.2}
    states = {"sensor.ph": snap("5.5")}
    assert evaluate(options, states)["alarms"]["ph"] is True
    states = {"sensor.ph": snap("8.5")}
    assert evaluate(options, states)["alarms"]["ph"] is True
    states = {"sensor.ph": snap("7.0")}
    result = evaluate(options, states)
    assert result["alarms"]["ph"] is False
    assert result["values"]["ph"] == pytest.approx(7.0)


def test_disabled_metric_never_alarms_but_still_reports_value():
    options = {**BASE, "ph_sensor": "sensor.ph", "ph_low": 5.8, "ph_enabled": False}
    result = evaluate(options, {"sensor.ph": snap("5.5")})
    assert result["alarms"]["ph"] is False
    assert result["values"]["ph"] == pytest.approx(5.5)


def test_unbound_or_thresholdless_metric_never_alarms():
    assert evaluate(BASE, {})["alarms"]["ph"] is False
    options = {**BASE, "ph_sensor": "sensor.ph"}  # bound, no thresholds
    result = evaluate(options, {"sensor.ph": snap("1.0")})
    assert result["alarms"]["ph"] is False
    assert result["values"]["ph"] == pytest.approx(1.0)


@pytest.mark.parametrize("raw", ["unavailable", "unknown", "not-a-number", "", None])
def test_unavailable_states_are_not_alarms(raw):
    options = {**BASE, "ph_sensor": "sensor.ph", "ph_low": 5.8}
    result = evaluate(options, {"sensor.ph": snap(raw)})
    assert result["alarms"]["ph"] is False
    assert result["values"]["ph"] is None


def test_level_converts_length_units_to_metres():
    assert parse_level(snap("160", "cm")) == pytest.approx(1.6)
    assert parse_level(snap("1600", "mm")) == pytest.approx(1.6)
    assert parse_level(snap("1.6", "m")) == pytest.approx(1.6)
    assert parse_level(snap("1.6", "M")) == pytest.approx(1.6)
    assert parse_level(snap("1.6", "ft")) is None  # unknown unit → honest None
    assert parse_level(snap("unavailable", "m")) is None


def test_level_alarm_thresholds_per_direction():
    options = {**BASE, "level_alarm_low": 0.8, "level_alarm_high": 2.2}
    assert evaluate(options, {"sensor.level": snap("0.5", "m")})["level_low"] is True
    result = evaluate(options, {"sensor.level": snap("1.0", "m")})
    assert result["level_low"] is False and result["level_high"] is False
    assert evaluate(options, {"sensor.level": snap("2.5", "m")})["level_high"] is True


def test_relation_tracks_refill_band():
    options = {**BASE, "refill_low": 0.8, "refill_high": 2.0}
    assert evaluate(options, {"sensor.level": snap("1.6", "m")})["relation"] == "in_band"
    assert evaluate(options, {"sensor.level": snap("0.5", "m")})["relation"] == "below_band"
    assert evaluate(options, {"sensor.level": snap("2.3", "m")})["relation"] == "above_band"
    assert evaluate(BASE, {"sensor.level": snap("1.6", "m")})["relation"] == "no_band"
    assert evaluate(options, {"sensor.level": snap("unavailable", "m")})["relation"] == "unknown"
    assert evaluate(BASE, {})["relation"] == "unknown"


def test_number_parser_rejects_non_finite_and_garbage():
    assert parse_number(snap("7.909")) == pytest.approx(7.909)
    assert parse_number(snap("-0.5")) == pytest.approx(-0.5)
    assert parse_number(snap("1e2")) == pytest.approx(100.0)
    assert parse_number(snap("nan")) is None
    assert parse_number(snap("inf")) is None
    assert parse_number(None) is None


def test_evaluate_accepts_readonly_options():
    from types import MappingProxyType

    options = MappingProxyType({**BASE, "ph_sensor": "sensor.ph", "ph_low": 5.8})
    states = MappingProxyType({"sensor.ph": {"state": "5.0", "unit": None}})
    result = evaluate(options, states)
    assert result["alarms"]["ph"] is True


def test_with_defaults_fills_runtime_fields():
    out = with_defaults({"name": "t"})
    assert out["event_enabled"] is True
    assert out["event_type"] == "uninus_nutrient_alarm"
    assert out["recovery_event_type"] == "uninus_nutrient_recovery"
    assert out["subtitle"] == ""