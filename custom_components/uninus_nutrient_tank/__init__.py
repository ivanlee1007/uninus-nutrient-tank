"""UNiNUS Nutrient Tank: one config entry per tank — water-quality monitoring,
threshold alarms with HA event/service bindings, and the companion Lovelace card.

Architecture (three layers, mirroring the shipped uninus-water-control split):

* pure logic — :mod:`.schema`, :mod:`.alarm`, :mod:`.engine`, :mod:`.api`
  (unit-tested without Home Assistant);
* runtime — :class:`TankRuntime` snapshots bound entities, evaluates edges and
  dispatches events/services; fixed binary sensors project the alarm state;
* transports — native config/options flows and the admin-only WebSocket API,
  both rendering the SAME shared field table (requirement 3).

The dashboard card module is served at ``/{DOMAIN}/dashboard.js`` and its
Lovelace resource registration converges on every start (bounded retry), the
same documented pattern as the shipped integration.
"""
from __future__ import annotations

import asyncio
import logging
from pathlib import Path
from urllib.parse import urlsplit

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import CoreState, HomeAssistant, callback
from homeassistant.exceptions import ConfigEntryError
from homeassistant.helpers.event import Event

from . import alarm, engine
from .api import register as register_api
from .config_flow import NutrientTankConfigFlow, NutrientTankOptionsFlow  # noqa: F401 (registration)
from .const import DOMAIN, EVENT_UPDATED
from .engine import ALARM_KEYS
from .schema import METRICS, SchemaError, validate, with_defaults

_LOGGER = logging.getLogger(__name__)

PLATFORMS = [Platform.BINARY_SENSOR]
URL_BASE = f"/{DOMAIN}"
DASHBOARD_RESOURCE = f"{URL_BASE}/dashboard.js"
_RESOURCE_LOCK = f"{DOMAIN}.dashboard_resource_lock"
_RESOURCE_REMOVED = f"{DOMAIN}.dashboard_resource_removed"


def _integration_version() -> str:
    try:
        return str(Path(__file__).with_name("manifest.json").read_text(encoding="utf-8").split('"version"')[1].split('"')[1])
    except (IndexError, OSError, ValueError):
        return "0"


# ---------------------------------------------------------------------------
# Card module serving + Lovelace resource convergence (shipped pattern)
# ---------------------------------------------------------------------------

async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    """Expose the card module, its resource, and the config WebSocket API."""
    register_api(hass)
    if hass.http is not None:
        from aiohttp import web
        from homeassistant.helpers.http import HomeAssistantView

        class DashboardModuleView(HomeAssistantView):
            url = f"{URL_BASE}/dashboard.js"
            name = f"{DOMAIN}:dashboard"
            requires_auth = False

            async def get(self, request: web.Request) -> web.FileResponse:
                return web.FileResponse(
                    Path(__file__).with_name("dashboard.js"),
                    headers={"Content-Type": "text/javascript", "Cache-Control": "no-store"},
                )

        hass.http.register_view(DashboardModuleView)
    _async_schedule_resource_registration(hass)
    return True


def _async_schedule_resource_registration(hass: HomeAssistant) -> None:
    """Register the dashboard resource once the Lovelace collection is ready.

    A one-shot started-event listener can be missed on fast core restarts, so
    run a bounded background retry that converges the resource on every start.
    """
    from homeassistant.components.lovelace.const import LOVELACE_DATA

    async def _ensure_when_ready() -> None:
        for _ in range(10):
            lovelace = hass.data.get(LOVELACE_DATA)
            if lovelace is not None and getattr(lovelace, "resources", None) is not None:
                break
            if hass.state is CoreState.running:
                break
            await asyncio.sleep(0.5)
        async with hass.data.setdefault(_RESOURCE_LOCK, asyncio.Lock()):
            if not hass.data.get(_RESOURCE_REMOVED):
                await _async_converge_dashboard_resource(hass)

    hass.async_create_task(_ensure_when_ready())


def _ours(hass: HomeAssistant, url: str) -> bool:
    """True only for resources that point at this integration's own module."""
    parts = urlsplit(url)
    if parts.path != DASHBOARD_RESOURCE:
        return False
    if not parts.netloc:
        return True
    own = [getattr(hass.config, "server_host", None)]
    for field in ("internal_url", "external_url"):
        value = getattr(hass.config, field, None)
        if value:
            own.append(urlsplit(value).netloc)
    own = [value for value in own if value]
    if not own:
        return False
    for value in own:
        if parts.netloc == value:
            return True
        own_host = urlsplit(f"http://{value}").hostname
        if parts.hostname and parts.hostname == own_host:
            return True
    return False


def _storage_resources(hass: HomeAssistant):
    from homeassistant.components.lovelace.const import LOVELACE_DATA, MODE_STORAGE

    lovelace = hass.data.get(LOVELACE_DATA)
    mode = getattr(lovelace, "resource_mode", None)
    if mode is None:
        mode = getattr(lovelace, "mode", None)
    return getattr(lovelace, "resources", None) if mode == MODE_STORAGE else None


async def _async_converge_dashboard_resource(hass: HomeAssistant) -> None:
    """Create or update the Lovelace module resource so the card loads itself."""
    resources = _storage_resources(hass)
    if resources is None:
        _LOGGER.warning(
            "Dashboard resource registration skipped (Lovelace storage mode unavailable). "
            "Add it manually under Settings > Dashboards > Resources: %s",
            DASHBOARD_RESOURCE,
        )
        return
    try:
        await resources.async_get_info()
    except Exception:  # noqa: BLE001 - registration is best effort
        _LOGGER.exception("Could not load the Lovelace resource collection; the dashboard card will not load automatically")
        return
    desired = f"{DASHBOARD_RESOURCE}?v={_integration_version()}"
    try:
        items = [item for item in resources.async_items()]
        ours = [item for item in items if _ours(hass, item.get("url") or "")]
        keep = next((item for item in ours if item.get("url") == desired), None)
        if keep is None:
            keep = ours[0] if ours else None
        if keep is None:
            await resources.async_create_item({"res_type": "module", "url": desired})
            _LOGGER.info("Registered dashboard resource %s", desired)
            return
        if keep.get("url") != desired or keep.get("type") != "module":
            await resources.async_update_item(keep["id"], {"res_type": "module", "url": desired})
        for item in ours:
            if item["id"] != keep["id"]:
                await resources.async_delete_item(item["id"])
        _LOGGER.info("Converged dashboard resource to %s", desired)
    except Exception:  # noqa: BLE001 - registration is best effort
        _LOGGER.exception(
            "Could not register the dashboard resource; add it manually under Settings > Dashboards > Resources: %s",
            desired,
        )


async def _async_ensure_dashboard_resource(hass: HomeAssistant) -> None:
    """Serialize startup and config-entry repairs of the shared resource."""
    async with hass.data.setdefault(_RESOURCE_LOCK, asyncio.Lock()):
        await _async_converge_dashboard_resource(hass)


async def async_remove_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Remove our shared module only after the last entry is permanently removed."""
    async with hass.data.setdefault(_RESOURCE_LOCK, asyncio.Lock()):
        if any(other.entry_id != entry.entry_id for other in hass.config_entries.async_entries(DOMAIN)):
            return
        hass.data[_RESOURCE_REMOVED] = True
        if (resources := _storage_resources(hass)) is None:
            return
        await resources.async_get_info()
        for item in list(resources.async_items()):
            if _ours(hass, item.get("url") or ""):
                await resources.async_delete_item(item["id"])


# ---------------------------------------------------------------------------
# Per-entry runtime
# ---------------------------------------------------------------------------

class TankRuntime:
    """Snapshot bound entities, evaluate alarm edges, dispatch actions.

    Evaluation is synchronous (bus fire and state reads are sync; service
    calls are spawned as tasks), so listeners can never interleave edges.
    Unavailable readings are honest ``None``: they never fire and never count
    as normal. Binary sensors project ``alarms`` and go UNAVAILABLE when the
    bound sensor is missing or its last reading did not parse.
    """

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry):
        self.hass = hass
        self.entry = entry
        self.tank_name = str(entry.data.get("name") or entry.title or "Tank")
        self.alarms = {key: False for key in ALARM_KEYS}
        self.values: dict = {}
        self.prev_values: dict = {}
        self.entities: dict = {}
        self._unsub_state = None
        self._unsub_update = None

    @property
    def options(self):
        return with_defaults(validate(self.entry.data))

    def _bound_entities(self) -> set:
        data = self.entry.data
        ids = [data.get(f"{metric}_sensor") for metric in METRICS]
        ids += [data.get("level_sensor"), data.get("refill_switch")]
        return {entity for entity in ids if isinstance(entity, str)}

    def _snapshot(self) -> dict:
        states = {}
        for entity in self._bound_entities():
            state = self.hass.states.get(entity)
            if state is None:
                continue
            states[entity] = {
                "state": state.state,
                "unit": state.attributes.get("unit_of_measurement"),
            }
        return states

    def evaluate(self) -> None:
        """One synchronous evaluation pass; safe from any listener."""
        try:
            options = self.options
        except SchemaError as exc:
            _LOGGER.error("Tank %s configuration became invalid: %s", self.entry.title, exc)
            return
        current = alarm.evaluate(options, self._snapshot())
        current_alarms = {key: bool(current["alarms"].get(key)) for key in METRICS}
        current_alarms["level_low"] = bool(current["level_low"])
        current_alarms["level_high"] = bool(current["level_high"])
        meta = {"tank_id": self.entry.entry_id, "tank_name": self.tank_name}
        for action in engine.compute_actions(
            self.alarms, current_alarms, options, meta,
            current["values"], prev_values=self.prev_values,
        ):
            self._dispatch(action)
        self.alarms = current_alarms
        self.prev_values = current["values"]
        self.values = current["values"]
        for entity in self.entities.values():
            entity.async_write_ha_state()

    def _dispatch(self, action: dict) -> None:
        if action["kind"] == "event":
            self.hass.bus.async_fire(action["event_type"], action["data"])
            return
        domain, _, service = action["service"].partition(".")
        self.hass.async_create_task(
            self.hass.services.async_call(domain, service, action["data"], blocking=False)
        )

    @callback
    def _handle_state_changed(self, event: Event) -> None:
        if event.data.get("entity_id") in self._bound_entities():
            self.evaluate()

    async def _handle_entry_update(self, hass, entry: ConfigEntry) -> None:
        """Update listener — HA invokes ``listener(hass, entry)`` as a coroutine
        (``UpdateListenerType`` on both 2025.12 and 2026.12)."""
        self.tank_name = str(entry.data.get("name") or entry.title or "Tank")
        self.evaluate()
        # Announce the change so open cards/editors refresh cached settings.
        hass.bus.async_fire(EVENT_UPDATED, {"entry_id": entry.entry_id})

    def async_start(self) -> None:
        if self._unsub_state is not None:
            return
        self._unsub_state = self.hass.bus.async_listen("state_changed", self._handle_state_changed)
        self._unsub_update = self.entry.add_update_listener(self._handle_entry_update)
        self.evaluate()

    def async_stop(self) -> None:
        if self._unsub_state is not None:
            self._unsub_state()
            self._unsub_state = None
        if self._unsub_update is not None:
            self._unsub_update()
            self._unsub_update = None
        self.entities.clear()


# ---------------------------------------------------------------------------
# Entry lifecycle
# ---------------------------------------------------------------------------

async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Validate the stored config, load the runtime and the alarm sensors."""
    try:
        validate(entry.data)
    except SchemaError as exc:
        raise ConfigEntryError(f"Tank configuration is invalid: {exc}") from exc
    runtime = TankRuntime(hass, entry)
    entry.runtime_data = runtime
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    runtime.async_start()
    # Config-entry setup runs again on a warm reinstall; component setup does
    # not. Repair the resource collection before reporting the entry loaded.
    from homeassistant.components.lovelace.const import LOVELACE_DATA

    if hass.http is not None and hass.data.get(LOVELACE_DATA) is not None:
        await _async_ensure_dashboard_resource(hass)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Stop listeners and source tracking before unloading the platforms."""
    runtime = entry.runtime_data
    runtime.async_stop()
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)