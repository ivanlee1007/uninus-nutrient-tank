"""Constants shared across the UNiNUS Nutrient Tank integration."""

DOMAIN = "uninus_nutrient_tank"

#: Fired on the event bus whenever a tank's stored configuration changes
#: (card-editor WS save, native options flow, rename). Open cards and
#: editors subscribe and immediately refresh their cached settings.
EVENT_UPDATED = f"{DOMAIN}_updated"