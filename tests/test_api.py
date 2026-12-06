"""Slice 4 (RED→GREEN): CAS save core and the admin gate (pure logic).

The WebSocket handlers are thin glue over these functions; the decision
logic — revision comparison, atomic merge — lives here and is unit-tested.
"""
import pytest

from custom_components.uninus_nutrient_tank.api import SaveError, apply_save, is_active_admin
from custom_components.uninus_nutrient_tank.schema import SchemaError, revision

BASE = {"name": "tank", "level_sensor": "sensor.level", "scale_max": 2.5}


class FakeUser:
    def __init__(self, active=True, admin=True, system=False):
        self.is_active = active
        self.is_admin = admin
        self.system_generated = system


def test_admin_gate_accepts_only_active_human_admins():
    assert is_active_admin(FakeUser()) is True
    assert is_active_admin(None) is False
    assert is_active_admin(FakeUser(active=False)) is False
    assert is_active_admin(FakeUser(admin=False)) is False
    assert is_active_admin(FakeUser(system=True)) is False


def test_apply_save_merges_and_returns_new_options():
    out = apply_save(BASE, revision(BASE), {"subtitle": "葉萵苣"})
    assert out["subtitle"] == "葉萵苣"
    assert out["name"] == "tank"
    assert out["level_sensor"] == "sensor.level"


def test_apply_save_rejects_stale_revision_with_wire_code():
    with pytest.raises(SaveError) as info:
        apply_save(BASE, "0" * 64, {"subtitle": "x"})
    assert info.value.code == "stale_revision"
    assert str(info.value) == "stale_revision"


def test_stale_revision_is_checked_before_field_validation():
    with pytest.raises(SaveError):
        apply_save(BASE, "f" * 64, {"nope": 1})


def test_apply_save_rejects_invalid_changes_atomically():
    with pytest.raises(SchemaError):
        apply_save(BASE, revision(BASE), {"refill_low": 2.0})  # half band
    with pytest.raises(SchemaError):
        apply_save(BASE, revision(BASE), {"ph_low": "abc"})


def test_apply_save_non_string_revision_is_stale():
    with pytest.raises(SaveError):
        apply_save(BASE, None, {"subtitle": "x"})


def test_entry_or_error_requires_loaded_state():
    """ConfigEntryState is a plain Enum: .name is "LOADED", never "loaded".

    Regression guard for the .223 field report (card showed "設定條目未載入"
    while the entry was loaded): the state check must compare the enum
    member, not a lowercased .name string.
    """
    from homeassistant.config_entries import ConfigEntryState

    from custom_components.uninus_nutrient_tank.api import SaveError, _entry_or_error

    class FakeEntry:
        domain = "uninus_nutrient_tank"

        def __init__(self, state):
            self.state = state

    def fake_hass(entry):
        class Entries:
            def async_get_entry(self, _entry_id):
                return entry

        class Hass:
            config_entries = Entries()

        return Hass()

    loaded = FakeEntry(ConfigEntryState.LOADED)
    assert _entry_or_error(fake_hass(loaded), "x") is loaded
    for state in (ConfigEntryState.SETUP_ERROR, ConfigEntryState.NOT_LOADED):
        with pytest.raises(SaveError):
            _entry_or_error(fake_hass(FakeEntry(state)), "x")
    with pytest.raises(SaveError):
        _entry_or_error(fake_hass(None), "x")


def test_field_types_cover_every_shared_field():
    from custom_components.uninus_nutrient_tank.schema import FIELD_TYPES, FIELDS

    assert set(FIELD_TYPES) == set(FIELDS)
    assert FIELD_TYPES["ph_sensor"] == "entity"
    assert FIELD_TYPES["level_sensor"] == "entity"
    assert FIELD_TYPES["refill_switch"] == "switch"
    assert FIELD_TYPES["scale_max"] == "number"
    assert FIELD_TYPES["do_low"] == "number"
    assert FIELD_TYPES["event_enabled"] == "bool"
    assert FIELD_TYPES["ph_enabled"] == "bool"
    assert FIELD_TYPES["action_service"] == "service"
    assert FIELD_TYPES["action_data"] == "json"
    assert FIELD_TYPES["name"] == "text"
    assert FIELD_TYPES["event_type"] == "text"