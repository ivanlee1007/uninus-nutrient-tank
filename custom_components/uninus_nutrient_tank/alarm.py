"""Pure threshold evaluation — no Home Assistant imports.

The runtime snapshots bound entities into ``{entity_id: {"state": str|None,
"unit": str|None}}`` and asks :func:`evaluate` for alarm booleans, parsed
values and the refill-band relation. Unavailable or non-numeric samples are
honestly ``None``/``False``: a missing reading never counts as an alarm and
never counts as normal.
"""
from __future__ import annotations

import math
import re
from collections.abc import Mapping

from .schema import METRICS, with_defaults

_NUMBER = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")
LEVEL_UNITS = {"m": 1.0, "cm": 0.01, "mm": 0.001}


def parse_number(sample):
    """Numeric sample → finite float, else ``None`` (unavailable/garbage)."""
    if not isinstance(sample, Mapping):
        return None
    raw = sample.get("state")
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not _NUMBER.fullmatch(text):
        return None
    try:
        value = float(text)
    except ValueError:  # pragma: no cover - regex already gates this
        return None
    return value if math.isfinite(value) else None


def parse_level(sample):
    """Level sample → metres via a known length unit, else ``None``."""
    value = parse_number(sample)
    if value is None or not isinstance(sample, Mapping):
        return None
    unit = str(sample.get("unit") or "").strip().lower()
    factor = LEVEL_UNITS.get(unit)
    if factor is None:
        return None
    return value * factor


def evaluate(options, states):
    """Evaluate every bound metric and the level against its thresholds.

    Returns ``{"values": {...}, "alarms": {...}, "level_low": bool,
    "level_high": bool, "relation": str}``. Metric values are reported raw
    (thresholds must be entered in the sensor's own unit); level values are
    converted to metres.
    """
    options = with_defaults(options if isinstance(options, Mapping) else {})
    states = states if isinstance(states, Mapping) else {}

    values = {}
    alarms = {}
    for metric in METRICS:
        entity = options.get(f"{metric}_sensor")
        value = parse_number(states.get(entity)) if entity else None
        values[metric] = value
        fired = False
        if entity and value is not None and options.get(f"{metric}_enabled", True):
            low = options.get(f"{metric}_low")
            high = options.get(f"{metric}_high")
            if low is not None and value < low:
                fired = True
            if high is not None and value > high:
                fired = True
        alarms[metric] = fired

    level_entity = options.get("level_sensor")
    level = parse_level(states.get(level_entity)) if level_entity else None
    values["level"] = level

    level_low = level_high = False
    if level_entity and level is not None:
        low = options.get("level_alarm_low")
        high = options.get("level_alarm_high")
        if low is not None and level < low:
            level_low = True
        if high is not None and level > high:
            level_high = True

    band_low = options.get("refill_low")
    band_high = options.get("refill_high")
    if level is None:
        relation = "unknown"
    elif band_low is None or band_high is None:
        relation = "no_band"
    elif level < band_low:
        relation = "below_band"
    elif level > band_high:
        relation = "above_band"
    else:
        relation = "in_band"

    return {
        "values": values,
        "alarms": alarms,
        "level_low": level_low,
        "level_high": level_high,
        "relation": relation,
    }