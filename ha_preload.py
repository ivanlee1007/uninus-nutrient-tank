"""Pre-import Home Assistant before pytest entry-point plugins load.

HA 2026.12 installs an ``httpx2`` alias at ``homeassistant`` import time that
must run before anything imports ``httpx``; pytest-homeassistant-custom-
component's plugin chain can otherwise trip that ordering (``RuntimeError:
httpx was already imported``). Plugins given via ``-p`` are imported during
``consider_preparse`` — before entry-point plugins — so listing this module
in ``addopts`` makes the import order deterministic.

The import is guarded so environments without Home Assistant are unaffected.
"""

try:
    import homeassistant  # noqa: F401
except ImportError:  # pragma: no cover - HA absent in this environment
    pass