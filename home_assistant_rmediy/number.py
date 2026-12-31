"""Number entities: ADI-2 numeric parameters and TotalMix faders."""

from __future__ import annotations

from homeassistant.components.number import NumberEntity, NumberMode
from homeassistant.const import SIGNAL_STRENGTH_DECIBELS, UnitOfFrequency

from .const import DOMAIN
from .coordinator import RmeDiyCoordinator
from .entity import (
    RmeParameterEntity,
    TotalMixEntity,
    add_channel_entities,
    totalmix_device_info,
)
from .parameters import RmeParameter

# TotalMix fader travel, matching RMEdiy's own clamp.
MIN_DB = -65.0
MAX_DB = 6.0


def _unit(parameter: RmeParameter) -> str | None:
    if parameter.unit == "dB":
        return SIGNAL_STRENGTH_DECIBELS
    if parameter.unit == "Hz":
        return UnitOfFrequency.HERTZ
    return None


async def async_setup_entry(hass, entry, async_add_entities) -> None:
    coordinator: RmeDiyCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[NumberEntity] = [
        RmeNumberEntity(coordinator, parameter)
        for parameter in coordinator.parameters
        if parameter.is_number
    ]

    if coordinator.totalmix.get("enabled"):
        entities.append(TotalMixMasterEntity(coordinator))

    async_add_entities(entities)

    if coordinator.totalmix.get("enabled"):
        await coordinator.async_totalmix_channels()
        add_channel_entities(hass, entry, coordinator, async_add_entities, lambda channel: [
            TotalMixLevelEntity(coordinator, channel),
            TotalMixPanEntity(coordinator, channel),
        ])


class RmeNumberEntity(RmeParameterEntity, NumberEntity):
    """A writable numeric ADI-2 parameter, in its own units."""

    def __init__(self, coordinator: RmeDiyCoordinator, parameter: RmeParameter) -> None:
        super().__init__(coordinator, parameter)
        self._attr_native_min_value = parameter.minimum
        self._attr_native_max_value = parameter.maximum
        self._attr_native_step = parameter.step
        self._attr_native_unit_of_measurement = _unit(parameter)
        # A frequency spanning 20 Hz to 20 kHz is unusable as a slider.
        self._attr_mode = NumberMode.BOX if parameter.unit == "Hz" else NumberMode.SLIDER

    @property
    def native_value(self) -> float | None:
        return self.value

    async def async_set_native_value(self, value: float) -> None:
        await self.async_set_parameter(value)


class TotalMixLevelEntity(TotalMixEntity, NumberEntity):
    """A TotalMix channel fader, in dB."""

    _attr_native_min_value = MIN_DB
    _attr_native_max_value = MAX_DB
    _attr_native_step = 0.5
    _attr_native_unit_of_measurement = SIGNAL_STRENGTH_DECIBELS
    _attr_mode = NumberMode.SLIDER

    def __init__(self, coordinator: RmeDiyCoordinator, channel: dict) -> None:
        super().__init__(coordinator, channel, "level", "Level")

    @property
    def native_value(self) -> float | None:
        level = self.channel.get("level")
        return None if level is None else max(MIN_DB, float(level))

    async def async_set_native_value(self, value: float) -> None:
        await self.coordinator.async_set_totalmix_channel(self.channel_id, "level", value)
        self.async_write_ha_state()


class TotalMixPanEntity(TotalMixEntity, NumberEntity):
    """A TotalMix channel pan: -1 hard left, 0 centre, +1 hard right."""

    _attr_native_min_value = -1.0
    _attr_native_max_value = 1.0
    _attr_native_step = 0.02
    _attr_mode = NumberMode.SLIDER
    _attr_entity_registry_enabled_default = False

    def __init__(self, coordinator: RmeDiyCoordinator, channel: dict) -> None:
        super().__init__(coordinator, channel, "pan", "Pan")

    @property
    def native_value(self) -> float | None:
        pan = self.channel.get("pan")
        return None if pan is None else float(pan)

    async def async_set_native_value(self, value: float) -> None:
        await self.coordinator.async_set_totalmix_channel(self.channel_id, "pan", value)
        self.async_write_ha_state()


class TotalMixMasterEntity(TotalMixEntity, NumberEntity):
    """The TotalMix main output level."""

    _attr_native_min_value = MIN_DB
    _attr_native_max_value = MAX_DB
    _attr_native_step = 0.5
    _attr_native_unit_of_measurement = SIGNAL_STRENGTH_DECIBELS
    _attr_mode = NumberMode.SLIDER

    def __init__(self, coordinator: RmeDiyCoordinator) -> None:
        super().__init__(coordinator, {"id": -1, "key": "master", "name": "Main Out"}, "master", "Level")
        self._attr_unique_id = f"{DOMAIN}_totalmix_master_level"
        self._attr_name = "Main Out Level"
        self._attr_device_info = totalmix_device_info(coordinator)

    def _shown(self) -> tuple:
        return (self.coordinator.totalmix.get("master"),)

    @property
    def channel(self) -> dict:
        # Not one of the channels, so there is none to be missing.
        return self.coordinator.totalmix

    @property
    def native_value(self) -> float | None:
        master = self.coordinator.totalmix.get("master")
        return None if master is None else max(MIN_DB, float(master))

    @property
    def extra_state_attributes(self) -> dict[str, str | int | float]:
        return {"source": "controlroom/mainout"}

    async def async_set_native_value(self, value: float) -> None:
        await self.coordinator.async_set_totalmix_master(value)
        self.async_write_ha_state()
