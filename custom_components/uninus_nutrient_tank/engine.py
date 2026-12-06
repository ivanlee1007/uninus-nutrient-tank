"""Pure alarm-edge engine — no Home Assistant imports.

``compute_actions`` compares the previous and current alarm states and
produces the event/service payloads for every rising and falling edge. The
integration runtime only performs the actual IO (fire events, call services,
update binary sensors); all decision logic lives here and is unit-tested.

Payload contract
----------------
event  ``{kind, event_type, data}`` — data carries tank_id, tank_name,
       metric ("ph"|"ec"|"do"|"temp"|"level"), direction ("low"|"high"),
       state ("alarm"|"recovery"), value and threshold.
service``{kind, service, data}``   — ``action_service`` with ``{tank}``,
       ``{tank_id}``, ``{name}``, ``{tank_name}``, ``{metric}``,
       ``{direction}``, ``{value}``, ``{threshold}`` placeholders substituted
       into string values of ``action_data``. Services fire on alarm edges
       only; recovery edges fire events only.
"""
from __future__ import annotations

from collections.abc import Mapping

from .schema import METRICS, with_defaults

ALARM_KEYS = [*METRICS, "level_low", "level_high"]


def _format(value):
    if isinstance(value, float):
        if value == int(value) and abs(value) < 1e15:
            return str(int(value))
        return f"{value:g}"
    return str(value)


def _substitute(text, mapping):
    out = text
    for key, replacement in mapping.items():
        out = out.replace("{" + key + "}", replacement)
    return out


def _alarm_spec(key, options, values):
    """(metric, direction, threshold) for an alarm key, else None.

    Direction comes from the thresholds violated by ``values`` — on falling
    edges the runtime passes the previous readings, because the current
    reading has already recovered inside the band.
    """
    if key in ("level_low", "level_high"):
        direction = "low" if key == "level_low" else "high"
        threshold = options.get(f"level_alarm_{direction}")
        if threshold is None:
            return None
        return "level", direction, threshold
    value = values.get(key)
    if value is None:
        return None
    low = options.get(f"{key}_low")
    high = options.get(f"{key}_high")
    if low is not None and value < low:
        return key, "low", low
    if high is not None and value > high:
        return key, "high", high
    return None


def _service_action(options, mapping):
    service = options.get("action_service")
    if not service:
        return None
    data = {}
    for key, value in (options.get("action_data") or {}).items():
        data[key] = _substitute(value, mapping) if isinstance(value, str) else value
    return {"kind": "service", "service": service, "data": data}


def compute_actions(prev, cur, options, meta, values, prev_values=None):
    """Return the ordered action list for alarm state transitions.

    ``prev``/``cur`` map alarm keys to booleans; ``values`` carries the
    current parsed readings used in payloads and ``prev_values`` the
    readings that were active before (used to orient falling-edge
    recovery payloads). Order: metrics in configured order, then level low,
    then level high; each key yields its event before its service.
    """
    options = with_defaults(options if isinstance(options, Mapping) else {})
    prev = prev if isinstance(prev, Mapping) else {}
    cur = cur if isinstance(cur, Mapping) else {}
    values = values if isinstance(values, Mapping) else {}
    prev_values = prev_values if isinstance(prev_values, Mapping) else {}
    meta = meta if isinstance(meta, Mapping) else {}

    tank_id = meta.get("tank_id")
    tank_name = meta.get("tank_name")
    actions = []
    for key in ALARM_KEYS:
        was = bool(prev.get(key))
        now = bool(cur.get(key))
        if was == now:
            continue
        spec = _alarm_spec(key, options, values if now else (prev_values or values))
        if spec is None:
            continue
        metric, direction, threshold = spec
        value = values.get(metric if metric != "level" else "level")
        if now:
            event_type = options.get("event_type")
            state = "alarm"
        else:
            event_type = options.get("recovery_event_type")
            state = "recovery"
        if options.get("event_enabled", True) and event_type:
            actions.append({
                "kind": "event",
                "event_type": event_type,
                "data": {
                    "tank_id": tank_id,
                    "tank_name": tank_name,
                    "metric": metric,
                    "direction": direction,
                    "state": state,
                    "value": value,
                    "threshold": threshold,
                },
            })
        if now:
            mapping = {
                "tank": tank_id or "",
                "tank_id": tank_id or "",
                "name": tank_name or "",
                "tank_name": tank_name or "",
                "metric": metric,
                "direction": direction,
                "value": _format(value),
                "threshold": _format(threshold),
            }
            service_action = _service_action(options, mapping)
            if service_action is not None:
                actions.append(service_action)
    return actions