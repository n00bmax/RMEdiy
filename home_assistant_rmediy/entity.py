"""Base entity for RMEdiY parameter entities."""

from __future__ import annotations

from homeassistant.core import callback
from homeassistant.helpers.entity import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import RmeDiyCoordinator
from .parameters import RmeParameter


class QuietEntity(CoordinatorEntity[RmeDiyCoordinator]):
    """An entity that is only written when something it shows has changed.

    There are several hundred of these and one frame can carry any of them, so
    writing them all on every frame held up Home Assistant's event loop.
    """

    _written: tuple | None = None

    def _shown(self) -> tuple:
        """What the state is made of. Entities there are hundreds of name less."""
        return (self.state, self.extra_state_attributes)

    @callback
    def async_write_ha_state(self) -> None:
        # Noted here and not in the update, so that a value shown ahead of the
        # server's answer is corrected if the answer is different.
        self._written = (self.available, self._shown())
        super().async_write_ha_state()

    @callback
    def _handle_coordinator_update(self) -> None:
        if self._written != (self.available, self._shown()):
            self.async_write_ha_state()


class RmeParameterEntity(QuietEntity):
    """Common behaviour for entities backed by one ADI-2 parameter.

    Values are read and written in display units - dB, Hz, option index - and
    the server applies the wire scale. That keeps the factor-of-ten frequency
    encoding and the tenths-of-a-dB volume scale in exactly one place.
    """

    _attr_has_entity_name = True

    def __init__(self, coordinator: RmeDiyCoordinator, parameter: RmeParameter) -> None:
        super().__init__(coordinator)
        self.parameter = parameter
        self._attr_unique_id = f"{DOMAIN}_{parameter.key}"
        self._attr_name = parameter.title
        self._attr_entity_registry_enabled_default = parameter.enabled_default
        self._attr_device_info = adi_device_info(coordinator)

    def _shown(self) -> tuple:
        return (self.raw_value,)

    @property
    def available(self) -> bool:
        return self.coordinator.last_update_success and self.coordinator.adi_online

    @property
    def extra_state_attributes(self) -> dict[str, str | int | float]:
        attrs: dict[str, str | int | float] = {
            "address": self.parameter.address,
            "parameter_index": self.parameter.index,
            "section": self.parameter.section,
            "group": self.parameter.group,
        }
        if self.parameter.unit:
            attrs["unit"] = self.parameter.unit
        if self.parameter.band:
            attrs["eq_band"] = self.parameter.band
            attrs["eq_role"] = self.parameter.role
        raw = self.raw_value
        if raw is not None:
            attrs["raw_value"] = raw
        return attrs

    @property
    def raw_value(self) -> int | None:
        return self.coordinator.raw_value(self.parameter.address, self.parameter.index)

    @property
    def value(self) -> float | None:
        """The parameter in display units."""
        return self.parameter.display(self.raw_value)

    async def async_set_parameter(self, value: float) -> None:
        await self.coordinator.async_set_parameter(
            self.parameter.address, self.parameter.index, self.parameter.clamp(value)
        )


class TotalMixEntity(QuietEntity):
    """Common behavior for entities backed by one TotalMix channel.

    Channel state is always read back through the coordinator rather than
    copied into the entity, so a fader moved in TotalMix, in the RMEdiy console
    or in Home Assistant all end up showing the same value.
    """

    _attr_has_entity_name = True

    def __init__(self, coordinator: RmeDiyCoordinator, channel: dict, suffix: str, label: str) -> None:
        super().__init__(coordinator)
        self.channel_id = int(channel["id"])
        self.channel_key = str(channel.get("key", self.channel_id))
        self._fallback_name = str(channel.get("name", self.channel_id))
        self._attr_unique_id = f"{DOMAIN}_totalmix_channel_{self.channel_id}_{suffix}"
        self._attr_name = f"{self._fallback_name} {label}"
        self._attr_device_info = totalmix_device_info(coordinator)

    def _shown(self) -> tuple:
        channel = self.channel
        return tuple(channel.get(key) for key in ("type", "level", "pan", "mute", "solo"))

    @property
    def channel(self) -> dict:
        return self.coordinator.channel(self.channel_id)

    @property
    def available(self) -> bool:
        # A sleeping TotalMix host stops answering; showing the last known
        # fader position as live would be a lie. The same goes for a channel
        # TotalMix no longer has.
        return (
            self.coordinator.last_update_success
            and self.coordinator.totalmix_online
            and bool(self.channel)
        )

    @property
    def extra_state_attributes(self) -> dict[str, str | int | float]:
        channel = self.channel
        attrs: dict[str, str | int | float] = {
            "channel_id": self.channel_id,
            "channel_key": self.channel_key,
            "bus": str(channel.get("type", "")),
        }
        # No level here. As an attribute it changed the state of every fader,
        # mute, solo and pan once a second, and the recorder kept each one. The
        # Level Meter sensor carries it, and is off by default for that reason.
        return attrs


def totalmix_device_info(coordinator: RmeDiyCoordinator) -> DeviceInfo:
    """Device entry for the mixer, named from whatever TotalMix reported."""
    totalmix = coordinator.totalmix
    model = totalmix.get("device") or totalmix.get("name") or "TotalMix FX"
    return DeviceInfo(
        identifiers={(DOMAIN, "totalmix")},
        name=str(totalmix.get("name") or "RME TotalMix"),
        manufacturer="RME",
        model=str(model),
    )


def adi_device_info(coordinator: RmeDiyCoordinator) -> DeviceInfo:
    """Device entry for the ADI-2, named from what discovery identified."""
    return DeviceInfo(
        identifiers={(DOMAIN, "rme_adi")},
        name="RME ADI-2",
        manufacturer="RME",
        model=str(coordinator.adi.get("name") or "ADI-2"),
    )


def add_channel_entities(hass, entry, coordinator, async_add_entities, factory):
    """Create entities for every TotalMix channel, now and as more appear.

    Channels are discovered, not configured: RMEdiy creates one the first time
    TotalMix mentions it, and a meter counts as a mention. Building the entity
    list once at setup therefore missed everything that turned up afterwards —
    on a UFX+ that meant no output meters at all, which is the pair you would
    most want to watch.

    The listener is cheap: it only looks for keys it has not seen, and it is
    removed when the entry unloads.
    """
    known: set[str] = set()

    def _sync() -> None:
        fresh = []
        for channel in list(coordinator.channels.values()):
            key = channel.get("key")
            if not key or key in known:
                continue
            known.add(key)
            fresh.extend(factory(channel))
        if fresh:
            async_add_entities(fresh)

    _sync()
    entry.async_on_unload(coordinator.async_add_listener(_sync))
