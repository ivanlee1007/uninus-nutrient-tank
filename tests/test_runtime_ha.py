"""End-to-end runtime tests against a real Home Assistant instance.

Pure-logic tests cannot reach these paths, and each one broke on the 2026.12
test host (.223) before:

1. entry setup — HA 2026.12 hands ``ConfigEntry.data`` as a read-only
   ``MappingProxyType`` ("must be a mapping" setup failure);
2. config flow — handler resolution (``domain=`` registration) and schema
   building through the real handler registry;
3. options flow — write-back into ``entry.data`` and runtime pickup;
4. alarm runtime — state_changed listener → edges → events → binary sensors.

Skipped automatically where pytest-homeassistant-custom-component is absent
(the default CI legs). PHACC runs these on Linux CI only: on Windows the
asyncio event loop itself needs a TCP loopback socketpair during fixture
setup, which PHACC/pytest-socket blocks (it allows AF_UNIX socketpair, which
is what Linux asyncio uses).
"""
import pytest

pytest.importorskip("pytest_homeassistant_custom_component")

# enable_socket: on Windows the asyncio event loop itself needs a loopback
# socketpair during fixture setup; PHACC/pytest-socket blocks sockets by
# default (Linux creates the loop before blocking — Windows does not).
pytestmark = [pytest.mark.asyncio, pytest.mark.enable_socket]

from pytest_homeassistant_custom_component.common import MockConfigEntry  # noqa: E402

from homeassistant.config_entries import ConfigEntryState  # noqa: E402
from homeassistant.core import HomeAssistant  # noqa: E402
from homeassistant.helpers import entity_registry as er  # noqa: E402

import custom_components.uninus_nutrient_tank as pkg  # noqa: E402
from custom_components.uninus_nutrient_tank.const import DOMAIN, EVENT_UPDATED  # noqa: E402

TANK_DATA = {
    "name": "測試桶",
    "level_sensor": "sensor.tank_level",
    "scale_max": 2.5,
    "refill_low": 0.8,
    "refill_high": 2.0,
    "level_alarm_low": 0.8,
    "level_alarm_high": 2.2,
    "do_sensor": "sensor.tank_do",
    "do_low": 1.5,
    "do_high": 8.0,
}

ALARM_KEYS = ["ph", "ec", "do", "temp", "level_low", "level_high"]


@pytest.fixture
def quiet_component(monkeypatch):
    """Neutralise side effects not under test (WS API, HTTP view, resources)."""
    monkeypatch.setattr(pkg, "register_api", lambda hass: None)
    monkeypatch.setattr(pkg, "_async_schedule_resource_registration", lambda hass: None)


def _alarm_entity(hass, entry, key):
    registry = er.async_get(hass)
    for row in er.async_entries_for_config_entry(registry, entry.entry_id):
        if row.domain == "binary_sensor" and row.unique_id == f"{entry.entry_id}_{key}":
            return row.entity_id
    return None


async def test_entry_update_fires_config_updated_event(
    hass: HomeAssistant, enable_custom_integrations, quiet_component
):
    """Any stored-config change announces itself on the bus (EVENT_UPDATED)
    so open cards/editors refresh their cached settings immediately."""
    entry = MockConfigEntry(domain=DOMAIN, data=dict(TANK_DATA), unique_id="rt-event")
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.LOADED

    fired = []
    cancel = hass.bus.async_listen(EVENT_UPDATED, fired.append)
    try:
        hass.config_entries.async_update_entry(
            entry, data={**entry.data, "subtitle": "更新後的副標"}
        )
        await hass.async_block_till_done()
        assert len(fired) == 1
        assert fired[0].data == {"entry_id": entry.entry_id}
    finally:
        cancel()


async def test_entry_setup_accepts_real_entry_data(
    hass: HomeAssistant, enable_custom_integrations, quiet_component
):
    """Regression for the .223 field failure: setup with live HA entry data."""
    entry = MockConfigEntry(domain=DOMAIN, data=dict(TANK_DATA), unique_id="rt-setup")
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.LOADED

    registry = er.async_get(hass)
    rows = er.async_entries_for_config_entry(registry, entry.entry_id)
    assert sorted(row.unique_id for row in rows) == sorted(
        f"{entry.entry_id}_{key}" for key in ALARM_KEYS
    )
    # Unbound/unreadable sensors are honestly unavailable, never "normal".
    do_entity = _alarm_entity(hass, entry, "do")
    assert hass.states.get(do_entity).state == "unavailable"


async def test_config_flow_creates_and_sets_up_entry(
    hass: HomeAssistant, enable_custom_integrations, quiet_component
):
    """The full user path: start flow → submit name → entry loaded."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": "user"}
    )
    assert result["type"] == "form"

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {"name": "流程桶"}
    )
    assert result["type"] == "create_entry"
    entry = result["result"]
    assert entry.data["name"] == "流程桶"
    assert entry.state is ConfigEntryState.LOADED


async def test_options_flow_writes_back_to_entry_data(
    hass: HomeAssistant, enable_custom_integrations, quiet_component
):
    """Options flow edits the same shared fields and the runtime follows."""
    entry = MockConfigEntry(domain=DOMAIN, data=dict(TANK_DATA), unique_id="rt-opts")
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)

    result = await hass.config_entries.options.async_init(entry.entry_id)
    assert result["type"] == "form"
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"name": "改名桶", "do_low": 2.0}
    )
    assert result["type"] == "create_entry"
    assert entry.data["name"] == "改名桶"
    assert entry.data["do_low"] == 2.0
    # untouched fields survive the merge
    assert entry.data["level_sensor"] == TANK_DATA["level_sensor"]


async def test_runtime_fires_alarm_and_recovery_edges(
    hass: HomeAssistant, enable_custom_integrations, quiet_component
):
    """state_changed → evaluate → edge → event + binary sensor projection."""
    entry = MockConfigEntry(domain=DOMAIN, data=dict(TANK_DATA), unique_id="rt-alarm")
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)

    events = []
    cancel = hass.bus.async_listen(
        "uninus_nutrient_alarm", lambda event: events.append(event)
    )
    recoveries = []
    cancel_rec = hass.bus.async_listen(
        "uninus_nutrient_recovery", lambda event: recoveries.append(event)
    )

    do_entity = _alarm_entity(hass, entry, "do")

    # Below the 1.5 mg/L warning → rising edge fires one alarm event.
    hass.states.async_set("sensor.tank_do", "1.0", {"unit_of_measurement": "mg/L"})
    await hass.async_block_till_done()
    assert len(events) == 1
    data = events[0].data
    assert (data["metric"], data["direction"], data["state"]) == ("do", "low", "alarm")
    assert data["value"] == pytest.approx(1.0)
    assert data["threshold"] == pytest.approx(1.5)
    assert data["tank_name"] == "測試桶"
    assert hass.states.get(do_entity).state == "on"

    # No repeat while staying in alarm.
    hass.states.async_set("sensor.tank_do", "1.2", {"unit_of_measurement": "mg/L"})
    await hass.async_block_till_done()
    assert len(events) == 1

    # Back inside the band → falling edge fires recovery only.
    hass.states.async_set("sensor.tank_do", "2.0", {"unit_of_measurement": "mg/L"})
    await hass.async_block_till_done()
    assert len(events) == 1
    assert len(recoveries) == 1
    assert recoveries[0].data["state"] == "recovery"
    assert hass.states.get(do_entity).state == "off"

    cancel()
    cancel_rec()


async def test_level_units_convert_and_feed_gauge_logic(
    hass: HomeAssistant, enable_custom_integrations, quiet_component
):
    """cm readings convert to metres for thresholds and relation display."""
    data = {**TANK_DATA, "level_alarm_low": 0.8}
    entry = MockConfigEntry(domain=DOMAIN, data=data, unique_id="rt-level")
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)

    events = []
    cancel = hass.bus.async_listen(
        "uninus_nutrient_alarm", lambda event: events.append(event)
    )
    # 50 cm = 0.5 m < 0.8 m low alarm.
    hass.states.async_set("sensor.tank_level", "50", {"unit_of_measurement": "cm"})
    await hass.async_block_till_done()
    assert len(events) == 1
    assert events[0].data["metric"] == "level"
    assert events[0].data["direction"] == "low"
    assert events[0].data["value"] == pytest.approx(0.5)
    cancel()