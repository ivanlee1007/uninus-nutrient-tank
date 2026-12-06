"""Fixed alarm binary sensors — one per alarm key, honest availability.

The six entities (ph / ec / do / temp / level_low / level_high) always exist
for an entry so binding changes never churn entity add/remove; an entity is
UNAVAILABLE when its sensor is not bound or the last reading did not parse —
a missing reading is never projected as "normal".
"""
from __future__ import annotations

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.helpers.entity import DeviceInfo

from .const import DOMAIN
from .engine import ALARM_KEYS

LABELS = {
    "ph": "pH",
    "ec": "EC",
    "do": "DO",
    "temp": "Temperature",
    "level_low": "Low level",
    "level_high": "High level",
}


class AlarmBinarySensor(BinarySensorEntity):
    """Push-updated alarm projection driven by the entry's TankRuntime."""

    _attr_device_class = BinarySensorDeviceClass.PROBLEM
    _attr_should_poll = False

    def __init__(self, runtime, key: str):
        self._runtime = runtime
        self._key = key
        runtime.entities[key] = self

    @property
    def unique_id(self) -> str:
        return f"{self._runtime.entry.entry_id}_{self._key}"

    @property
    def name(self) -> str:
        return f"{self._runtime.tank_name} {LABELS[self._key]} alarm"

    @property
    def device_info(self) -> DeviceInfo:
        return DeviceInfo(
            identifiers={(DOMAIN, self._runtime.entry.entry_id)},
            name=self._runtime.tank_name,
            manufacturer="UNiNUS",
            model="Nutrient Tank Monitor",
        )

    @property
    def _value_key(self) -> str:
        return "level" if self._key.startswith("level_") else self._key

    @property
    def _binding(self):
        if self._key.startswith("level_"):
            return self._runtime.entry.data.get("level_sensor")
        return self._runtime.entry.data.get(f"{self._key}_sensor")

    @property
    def available(self) -> bool:
        """Bound AND the last reading parsed; otherwise honestly unavailable."""
        if not self._binding:
            return False
        return self._runtime.values.get(self._value_key) is not None

    @property
    def is_on(self) -> bool:
        return bool(self._runtime.alarms.get(self._key))


async def async_setup_entry(hass, entry, async_add_entities) -> None:
    """Create the six fixed alarm entities for one tank entry."""
    runtime = entry.runtime_data
    async_add_entities([AlarmBinarySensor(runtime, key) for key in ALARM_KEYS], True)


async def async_unload_entry(hass, entry) -> bool:
    """Drop the runtime's entity references; state stops being projected."""
    runtime = getattr(entry, "runtime_data", None)
    if runtime is not None:
        runtime.entities.clear()
    return True