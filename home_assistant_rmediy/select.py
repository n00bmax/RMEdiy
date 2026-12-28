"""Select entities: enumerated ADI-2 parameters and the meter colour."""

from __future__ import annotations

from homeassistant.components.select import SelectEntity

from .const import DOMAIN
from .coordinator import RmeDiyCoordinator
from .entity import QuietEntity, RmeParameterEntity, adi_device_info


async def async_setup_entry(hass, entry, async_add_entities) -> None:
    coordinator: RmeDiyCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[SelectEntity] = [
        RmeSelectEntity(coordinator, parameter)
        for parameter in coordinator.parameters
        if parameter.is_enum
    ]
    if coordinator.meter_color_options:
        entities.append(MeterColorSelect(coordinator))
    async_add_entities(entities)


class RmeSelectEntity(RmeParameterEntity, SelectEntity):
    """A writable enumerated ADI-2 parameter."""

    @property
    def options(self) -> list[str]:
        return self.parameter.options

    @property
    def current_option(self) -> str | None:
        return self.parameter.option_for(self.raw_value)

    async def async_select_option(self, option: str) -> None:
        await self.async_set_parameter(self.parameter.options.index(option))


METER_COLOR_ADDRESS = 12
METER_COLOR_INDEX = 33


class MeterColorSelect(QuietEntity, SelectEntity):
    """The ADI-2's front panel meter colour.

    Separate from the generic parameter entity because RMEdiy drives it
    through its own endpoint, which is also what the screen-colour sync uses -
    so the two can never disagree about the current colour.
    """

    _attr_has_entity_name = True
    _attr_name = "Meter Colour"
    _attr_icon = "mdi:palette"

    def __init__(self, coordinator: RmeDiyCoordinator) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{DOMAIN}_meter_color"
        self._attr_device_info = adi_device_info(coordinator)

    @property
    def available(self) -> bool:
        return self.coordinator.last_update_success and self.coordinator.adi_available

    @property
    def options(self) -> list[str]:
        return self.coordinator.meter_color_options

    @property
    def current_option(self) -> str | None:
        # The pushed value first: the other one is only polled once a minute.
        current = self.coordinator.raw_value(METER_COLOR_ADDRESS, METER_COLOR_INDEX)
        if current is None:
            current = self.coordinator.meter_color.get("current")
        options = self.options
        if isinstance(current, int) and 0 <= current < len(options):
            return options[current]
        return None

    @property
    def extra_state_attributes(self) -> dict[str, str | bool]:
        sync = self.coordinator.meter_sync
        return {
            "screen_sync": bool(sync.get("enabled")),
            "detected": str(sync.get("detected", {}).get("hex", "")),
            "mapped_to": str(sync.get("mapped_name", "")),
        }

    async def async_select_option(self, option: str) -> None:
        await self.coordinator.async_set_meter_color(self.options.index(option))
