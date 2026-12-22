"""Switch entities: ADI-2 toggles, TotalMix mute/solo, meter colour sync."""

from __future__ import annotations

from homeassistant.components.switch import SwitchEntity
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import RmeDiyCoordinator
from .entity import (
    RmeParameterEntity,
    TotalMixEntity,
    add_channel_entities,
    adi_device_info,
)


async def async_setup_entry(hass, entry, async_add_entities) -> None:
    coordinator: RmeDiyCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[SwitchEntity] = [
        RmeSwitchEntity(coordinator, parameter)
        for parameter in coordinator.parameters
        if parameter.is_binary
    ]

    if coordinator.adi_available:
        entities.append(MeterColorSyncSwitch(coordinator))

    async_add_entities(entities)

    if coordinator.totalmix.get("enabled"):
        await coordinator.async_totalmix_channels()
        add_channel_entities(hass, entry, coordinator, async_add_entities, lambda channel: [
            TotalMixChannelSwitch(coordinator, channel, "mute", "Mute"),
            TotalMixChannelSwitch(coordinator, channel, "solo", "Solo"),
        ])


class RmeSwitchEntity(RmeParameterEntity, SwitchEntity):
    """A binary writable ADI-2 parameter."""

    @property
    def is_on(self) -> bool | None:
        raw = self.raw_value
        return None if raw is None else raw != 0

    async def async_turn_on(self, **kwargs) -> None:
        await self.async_set_parameter(1)

    async def async_turn_off(self, **kwargs) -> None:
        await self.async_set_parameter(0)


class TotalMixChannelSwitch(TotalMixEntity, SwitchEntity):
    """A TotalMix mute or solo button."""

    def __init__(self, coordinator: RmeDiyCoordinator, channel: dict, action: str, label: str) -> None:
        super().__init__(coordinator, channel, action, label)
        self.action = action

    @property
    def is_on(self) -> bool:
        return bool(self.channel.get(self.action, False))

    async def async_turn_on(self, **kwargs) -> None:
        await self.coordinator.async_set_totalmix_channel(self.channel_id, self.action, True)
        self.async_write_ha_state()

    async def async_turn_off(self, **kwargs) -> None:
        await self.coordinator.async_set_totalmix_channel(self.channel_id, self.action, False)
        self.async_write_ha_state()


class MeterColorSyncSwitch(CoordinatorEntity[RmeDiyCoordinator], SwitchEntity):
    """Follow the desktop's dominant colour with the ADI-2's meters.

    RMEdiy samples the screen and maps it to one of the six meter colours. The
    attributes expose both halves of that, so an automation can see what was
    detected as well as what it became.
    """

    _attr_has_entity_name = True
    _attr_name = "Meter Colour Sync"
    _attr_icon = "mdi:monitor-eye"

    def __init__(self, coordinator: RmeDiyCoordinator) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{DOMAIN}_meter_color_sync"
        self._attr_device_info = adi_device_info(coordinator)

    @property
    def available(self) -> bool:
        sync = self.coordinator.meter_sync
        return self.coordinator.last_update_success and bool(sync.get("available", True))

    @property
    def is_on(self) -> bool:
        return bool(self.coordinator.meter_sync.get("enabled"))

    @property
    def extra_state_attributes(self) -> dict[str, str | int]:
        sync = self.coordinator.meter_sync
        detected = sync.get("detected") or {}
        return {
            "detected_colour": str(detected.get("hex", "")),
            "mapped_colour": str(sync.get("mapped_name", "")),
            "refresh_rate_ms": int(sync.get("refresh_rate", 0) or 0),
            "last_sync": str(sync.get("last_sync", "")),
        }

    async def async_turn_on(self, **kwargs) -> None:
        await self.coordinator.async_set_meter_sync(True)

    async def async_turn_off(self, **kwargs) -> None:
        await self.coordinator.async_set_meter_sync(False)
