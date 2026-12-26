"""Sensor entities: read-only ADI-2 values, TotalMix meters, diagnostics."""

from __future__ import annotations

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorStateClass,
)
from homeassistant.const import SIGNAL_STRENGTH_DECIBELS, EntityCategory
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import RmeDiyCoordinator
from .entity import (
    RmeParameterEntity,
    TotalMixEntity,
    add_channel_entities,
    adi_device_info,
    totalmix_device_info,
)


async def async_setup_entry(hass, entry, async_add_entities) -> None:
    coordinator: RmeDiyCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[SensorEntity] = [
        RmeSensorEntity(coordinator, parameter)
        for parameter in coordinator.parameters
        # Everything writable is exposed by its own platform; what is left
        # here is the read-only remainder.
        if not parameter.is_number and not parameter.is_binary and not parameter.is_enum
    ]

    entities.append(AdiClockSensor(coordinator))
    entities.append(MadiDevicesSensor(coordinator))

    if coordinator.totalmix.get("enabled"):
        entities.append(TotalMixModeSensor(coordinator))

    async_add_entities(entities)

    if coordinator.totalmix.get("enabled"):
        await coordinator.async_totalmix_channels()
        add_channel_entities(hass, entry, coordinator, async_add_entities,
                             lambda channel: [TotalMixMeterSensor(coordinator, channel)])


class RmeSensorEntity(RmeParameterEntity, SensorEntity):
    """A read-only ADI-2 parameter value."""

    @property
    def native_value(self) -> str | float | int | None:
        option = self.parameter.option_for(self.raw_value)
        return option if option is not None else self.value


class TotalMixMeterSensor(TotalMixEntity, SensorEntity):
    """A channel's peak level in dBFS.

    Disabled by default on purpose. The meter stream runs at up to twenty
    frames a second; the coordinator throttles listener notifications to one a
    second, but a recorder still keeps every one of those, so enable these
    only for the handful of channels worth logging.
    """

    _attr_device_class = SensorDeviceClass.SIGNAL_STRENGTH
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_native_unit_of_measurement = SIGNAL_STRENGTH_DECIBELS
    _attr_entity_registry_enabled_default = False
    _attr_suggested_display_precision = 1

    def __init__(self, coordinator: RmeDiyCoordinator, channel: dict) -> None:
        super().__init__(coordinator, channel, "meter", "Level Meter")

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(
            self.coordinator.async_add_meter_listener(self._handle_coordinator_update)
        )

    def _shown(self) -> tuple:
        return (self.native_value,)

    @property
    def native_value(self) -> float | None:
        return self.coordinator.meter(self.channel_key)


class AdiClockSensor(CoordinatorEntity[RmeDiyCoordinator], SensorEntity):
    """Clock source and sample rate, read from the device parameters."""

    _attr_has_entity_name = True
    _attr_name = "Clock"
    _attr_icon = "mdi:sine-wave"
    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(self, coordinator: RmeDiyCoordinator) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{DOMAIN}_adi_clock"
        self._attr_device_info = adi_device_info(coordinator)

    def _parameter(self, name: str):
        for parameter in self.coordinator.parameters:
            if parameter.address == 12 and parameter.name == name:
                return parameter
        return None

    def _option(self, name: str) -> str | None:
        parameter = self._parameter(name)
        if parameter is None:
            return None
        return parameter.option_for(self.coordinator.raw_value(parameter.address, parameter.index))

    @property
    def available(self) -> bool:
        return self.coordinator.last_update_success and self.coordinator.adi_available

    @property
    def native_value(self) -> str | None:
        return self._option("Sample Rate")

    @property
    def extra_state_attributes(self) -> dict[str, str]:
        return {
            "clock_source": self._option("Clock Source") or "",
            "device": str(self.coordinator.adi.get("name", "")),
        }


class TotalMixModeSensor(CoordinatorEntity[RmeDiyCoordinator], SensorEntity):
    """What RMEdiy is speaking to TotalMix, and how much of it is mapped."""

    _attr_has_entity_name = True
    _attr_name = "OSC Mode"
    _attr_icon = "mdi:transit-connection-variant"
    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(self, coordinator: RmeDiyCoordinator) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{DOMAIN}_totalmix_mode"
        self._attr_device_info = totalmix_device_info(coordinator)

    @property
    def native_value(self) -> str | None:
        return str(self.coordinator.totalmix.get("mode", "")) or None

    @property
    def extra_state_attributes(self) -> dict[str, str | int | bool]:
        totalmix = self.coordinator.totalmix
        reported = totalmix.get("reported") or {}
        return {
            "device": str(totalmix.get("device", "")),
            "host": f"{totalmix.get('host', '')}:{totalmix.get('port', '')}",
            "listen_port": int(totalmix.get("listen_port", 0) or 0),
            "channels": len(self.coordinator.channels),
            "sends": len(self.coordinator.sends),
            "main_destination": self.coordinator.main_destination,
            "mirrored_addresses": len(self.coordinator.controls),
            "dsp": str(reported.get("dsp", "")),
            "live_stream": self.coordinator.connected,
        }


class MadiDevicesSensor(CoordinatorEntity[RmeDiyCoordinator], SensorEntity):
    """RME Premium Line units found over MIDI, including MIDI over MADI."""

    _attr_has_entity_name = True
    _attr_name = "MADI Devices"
    _attr_icon = "mdi:lan-connect"
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_entity_registry_enabled_default = False

    def __init__(self, coordinator: RmeDiyCoordinator) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{DOMAIN}_madi_devices"
        self._attr_device_info = adi_device_info(coordinator)

    @property
    def native_value(self) -> int:
        return len(self.coordinator.madi.get("devices") or [])

    @property
    def extra_state_attributes(self) -> dict[str, str | list]:
        madi = self.coordinator.madi
        return {
            "detail": str(madi.get("detail", "not scanned")),
            "scanned_ports": list(madi.get("scanned") or []),
            "devices": [
                {
                    "model": device.get("model"),
                    "device_id": device.get("device_id"),
                    "port": device.get("port_name"),
                }
                for device in (madi.get("devices") or [])
            ],
        }
