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
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import RmeDiyCoordinator
from .entity import adi_device_info, totalmix_device_info


async def async_setup_entry(hass, entry, async_add_entities) -> None:
    coordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[BinarySensorEntity] = [AdiConnectedBinarySensor(coordinator)]
    if coordinator.totalmix.get("enabled"):
        entities.append(TotalMixOnlineBinarySensor(coordinator))
    async_add_entities(entities)


class TotalMixOnlineBinarySensor(CoordinatorEntity[RmeDiyCoordinator], BinarySensorEntity):
    """Whether TotalMix is answering RMEdiy over OSC."""

    _attr_has_entity_name = True
    _attr_name = "Online"
    _attr_device_class = BinarySensorDeviceClass.CONNECTIVITY
    _unrecorded_attributes = frozenset({"last_feedback"})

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
            "last_feedback": str(totalmix.get("last_feedback", "")),
            "meters": bool(totalmix.get("meters")),
            "live_stream": self.coordinator.connected,
        }


class AdiConnectedBinarySensor(CoordinatorEntity[RmeDiyCoordinator], BinarySensorEntity):
    """Whether RMEdiy has a synced picture of the ADI-2."""

    _attr_has_entity_name = True
    _attr_name = "Synced"
    _attr_device_class = BinarySensorDeviceClass.CONNECTIVITY

    def __init__(self, coordinator: RmeDiyCoordinator) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{DOMAIN}_adi_synced"
        self._attr_device_info = adi_device_info(coordinator)

    @property
    def is_on(self) -> bool:
        return bool(self.coordinator.adi.get("status_loaded"))

    @property
    def extra_state_attributes(self) -> dict[str, str | int]:
        adi = self.coordinator.adi
        return {
            "midi_port_in": int(adi.get("midi_port_in", -1)),
            "midi_port_out": int(adi.get("midi_port_out", -1)),
            "last_change": str(adi.get("last_change", "")),
        }
