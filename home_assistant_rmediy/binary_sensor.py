"""Connection state for the RMEdiy backends.

These are the entities to automate against when the TotalMix host sleeps: when
"TotalMix Online" goes off, nothing can reach the mixer, so a scene that sets
faders should either wake the host first or hold off.
"""

from __future__ import annotations

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
)

from .const import DOMAIN
from .coordinator import RmeDiyCoordinator
from .entity import QuietEntity, adi_device_info, totalmix_device_info


async def async_setup_entry(hass, entry, async_add_entities) -> None:
    coordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[BinarySensorEntity] = [AdiConnectedBinarySensor(coordinator)]
    if coordinator.totalmix.get("enabled"):
        entities.append(TotalMixOnlineBinarySensor(coordinator))
    async_add_entities(entities)
    add_watch_entities(entry, coordinator, async_add_entities)


def add_watch_entities(entry, coordinator: RmeDiyCoordinator, async_add_entities) -> None:
    """One sensor for every level watch, now and as more are made."""
    known: set[str] = set()

    def _sync() -> None:
        fresh = [w for w in coordinator.watches if w["id"] not in known]
        if fresh:
            known.update(w["id"] for w in fresh)
            async_add_entities([LevelWatchBinarySensor(coordinator, w) for w in fresh])

    _sync()
    entry.async_on_unload(coordinator.async_add_listener(_sync))


class LevelWatchBinarySensor(QuietEntity, BinarySensorEntity):
    """On while a watched channel is silent or too loud, or one side of a pair is louder."""

    _attr_has_entity_name = True
    _attr_device_class = BinarySensorDeviceClass.PROBLEM

    def __init__(self, coordinator: RmeDiyCoordinator, watch: dict) -> None:
        super().__init__(coordinator)
        self.watch_id = str(watch["id"])
        self._attr_unique_id = f"{DOMAIN}_watch_{self.watch_id}"
        self._attr_name = f"{watch['name']} {watch['kind']}"
        self._attr_device_info = totalmix_device_info(coordinator)

    @property
    def watch(self) -> dict:
        return next((w for w in self.coordinator.watches if w["id"] == self.watch_id), {})

    @property
    def available(self) -> bool:
        # Deleted, or RMEdiy cannot judge it now: the desk is asleep, or the
        # average it needs does not arrive.
        return super().available and bool(self.watch) and not self.watch.get("problem")

    @property
    def is_on(self) -> bool:
        return bool(self.watch.get("active"))

    @property
    def extra_state_attributes(self) -> dict[str, str | int | float]:
        watch = self.watch
        return {
            "channels": ", ".join(watch.get("channels") or []),
            "level_db": float(watch.get("db", 0)),
            "seconds": int(watch.get("seconds", 0)),
        }


class TotalMixOnlineBinarySensor(QuietEntity, BinarySensorEntity):
    """Whether TotalMix is answering RMEdiy over OSC."""

    _attr_has_entity_name = True
    _attr_name = "Online"
    _attr_device_class = BinarySensorDeviceClass.CONNECTIVITY

    def __init__(self, coordinator: RmeDiyCoordinator) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{DOMAIN}_totalmix_online"
        self._attr_device_info = totalmix_device_info(coordinator)

    @property
    def is_on(self) -> bool:
        return self.coordinator.totalmix_online

    @property
    def extra_state_attributes(self) -> dict[str, str | bool]:
        totalmix = self.coordinator.totalmix
        return {
            "mode": str(totalmix.get("mode", "")),
            "device": str(totalmix.get("device", "")),
            "meters": bool(totalmix.get("meters")),
            "live_stream": self.coordinator.connected,
        }


class AdiConnectedBinarySensor(QuietEntity, BinarySensorEntity):
    """Whether the ADI-2 has sent its settings and still answers."""

    _attr_has_entity_name = True
    _attr_name = "Synced"
    _attr_device_class = BinarySensorDeviceClass.CONNECTIVITY

    def __init__(self, coordinator: RmeDiyCoordinator) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{DOMAIN}_adi_synced"
        self._attr_device_info = adi_device_info(coordinator)

    @property
    def is_on(self) -> bool:
        return self.coordinator.adi_online

    @property
    def extra_state_attributes(self) -> dict[str, str | int]:
        adi = self.coordinator.adi
        return {
            "midi_port_in": int(adi.get("midi_port_in", -1)),
            "midi_port_out": int(adi.get("midi_port_out", -1)),
        }
