"""Data coordinator for RMEdiY.

RMEdiator pushes everything over one websocket, so this coordinator is push
first: the socket task feeds state in as it changes and polling stays on only
as a slow safety net for when the socket is down.

Meter frames arrive up to twenty times a second. Those are kept in memory at
full rate for anything that asks, but listeners are only notified about them
once a second - Home Assistant should not write a state machine entry per
audio frame.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta
import logging
import time
from collections.abc import Callable
from typing import Any

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import RmeDiyApiClient, RmeDiyApiError
from .parameters import RmeParameter, parse_model

_LOGGER = logging.getLogger(__name__)

# With push working, polling only needs to catch a missed reconnect.
POLL_INTERVAL = timedelta(seconds=60)
METER_NOTIFY_INTERVAL = 1.0
RECONNECT_BACKOFF = (1, 2, 5, 10, 20, 30)


def _send_key(item: dict[str, Any]) -> tuple:
    return (item.get("bus"), item.get("source"), item.get("destination"))


class RmeDiyCoordinator(DataUpdateCoordinator[dict[int, dict[int, int]]]):
    """Holds ADI-2 parameters in ``data`` plus everything else alongside it."""

    def __init__(self, hass: HomeAssistant, api: RmeDiyApiClient) -> None:
        super().__init__(hass, _LOGGER, name="RMEdiY", update_interval=POLL_INTERVAL)
        self.api = api
        self.channels: dict[int, dict[str, Any]] = {}
        self.meters: dict[str, float] = {}
        self.status: dict[str, Any] = {}
        # Keyed, so that a patch costs what changed and not the whole mixer.
        self.sends: dict[tuple, dict[str, Any]] = {}
        self.main_destination: int | None = None
        self.madi: dict[str, Any] = {}
        self.meter_color: dict[str, Any] = {}
        self.controls: dict[str, dict[str, Any]] = {}
        self.parameters: list[RmeParameter] = []
        self.sections: dict[int, dict[str, Any]] = {}
        self.connected = False
        self._socket_task: asyncio.Task | None = None
        self._last_meter_notify = 0.0
        self._meter_listeners: set[Callable[[], None]] = set()

    # Setup ------------------------------------------------------------

    async def async_load_model(self) -> None:
        """Fetch the parameter model the entities are built from.

        Done once at setup: the model describes the hardware, not its state,
        so it only changes when the server is upgraded or the device swapped.
        """
        payload = await self.api.async_adi_model()
        self.parameters, self.sections = parse_model(payload)
        _LOGGER.debug("Loaded %d ADI-2 parameters", len(self.parameters))

    # Polling ----------------------------------------------------------

    async def _async_update_data(self) -> dict[int, dict[int, int]]:
        try:
            parameters = await self.api.async_parameters()
            self.status = await self.api.async_status()
            self.meter_color = await self.api.async_meter_color()
            if not self.connected:
                # Only worth fetching over HTTP while the socket is down.
                self.channels = {
                    int(channel["id"]): channel
                    for channel in await self.api.async_totalmix_channels()
                }
                self.meters = await self.api.async_totalmix_meters()
                await self._refresh_sends()
            return parameters
        except RmeDiyApiError as err:
            raise UpdateFailed(str(err)) from err

    async def _refresh_sends(self) -> None:
        payload = await self.api.async_sends()
        self.sends = {_send_key(send): send for send in payload.get("sends") or []}
        destination = payload.get("main_destination")
        self.main_destination = None if destination is None else int(destination)

    async def async_refresh_madi(self) -> dict[str, Any]:
        self.madi = await self.api.async_madi()
        return self.madi

    async def async_scan_madi(self) -> dict[str, Any]:
        """Scan for converters. It asks every device id, so it takes half a minute."""
        self.madi = await self.api.async_scan_madi()
        return self.madi

    # Websocket --------------------------------------------------------

    def start_listening(self) -> None:
        """Start the background socket task."""
        if self._socket_task is None or self._socket_task.done():
            self._socket_task = self.hass.async_create_background_task(
                self._listen(), name="rmediy-websocket"
            )

    async def async_shutdown(self) -> None:
        if self._socket_task is not None:
            self._socket_task.cancel()
            self._socket_task = None
        await super().async_shutdown()

    async def _listen(self) -> None:
        attempt = 0
        while True:
            try:
                async for frame in self.api.async_listen():
                    if not self.connected:
                        self.connected = True
                        attempt = 0
                        _LOGGER.debug("RMEdiY websocket connected")
                    self._handle_frame(frame)
            except asyncio.CancelledError:
                raise
            except RmeDiyApiError as err:
                _LOGGER.debug("RMEdiY websocket dropped: %s", err)
            except Exception:  # noqa: BLE001 - the task must never die silently
                _LOGGER.exception("Unexpected error on the RMEdiY websocket")

            if self.connected:
                self.connected = False
                # Say so now and not at the next poll, up to a minute later.
                await self.async_request_refresh()
            delay = RECONNECT_BACKOFF[min(attempt, len(RECONNECT_BACKOFF) - 1)]
            attempt += 1
            await asyncio.sleep(delay)

    def _handle_frame(self, frame: dict[str, Any]) -> None:
        kind = frame.get("type")
        payload = frame.get("data")

        if kind == "status" and isinstance(payload, dict):
            self.status = payload
            if (destination := self.totalmix.get("main_destination")) is not None:
                self.main_destination = int(destination)
            self.async_update_listeners()
        elif kind == "channels" and isinstance(payload, list):
            # The frame is the whole list, so a channel that is not in it is gone.
            self.channels = {int(channel["id"]): channel for channel in payload}
            self.async_update_listeners()
        elif kind == "sends" and isinstance(payload, list):
            self.sends = {_send_key(send): send for send in payload}
        elif kind == "controls" and isinstance(payload, list):
            # The mirrored OSC address space backs the services rather than
            # entities; keeping it current costs nothing.
            self.controls = {control["address"]: control for control in payload}
        elif kind == "sends_patch" and isinstance(payload, list):
            self.sends.update((_send_key(send), send) for send in payload)
        elif kind == "controls_patch" and isinstance(payload, list):
            self.controls.update((control["address"], control) for control in payload)
        elif kind == "adi" and isinstance(payload, dict):
            self.async_set_updated_data({
                int(address): {int(index): int(value) for index, value in values.items()}
                for address, values in payload.items()
                if isinstance(values, dict)
            })
        elif kind == "meters" and isinstance(payload, dict):
            self.meters = {key: float(value) for key, value in payload.items()}
            now = time.monotonic()
            if now - self._last_meter_notify >= METER_NOTIFY_INTERVAL:
                self._last_meter_notify = now
                for update in list(self._meter_listeners):
                    update()

    @callback
    def async_add_meter_listener(self, update: Callable[[], None]) -> Callable[[], None]:
        """Call ``update`` as levels arrive. Only the meter sensors want that."""
        self._meter_listeners.add(update)
        return lambda: self._meter_listeners.discard(update)

    # Accessors --------------------------------------------------------

    def raw_value(self, address: int, index: int) -> int | None:
        """Return a raw ADI-2 parameter value from the last update."""
        return self.data.get(address, {}).get(index) if self.data else None

    def value_of(self, parameter: RmeParameter) -> float | None:
        """Return a parameter in display units."""
        return parameter.display(self.raw_value(parameter.address, parameter.index))

    def channel(self, channel_id: int) -> dict[str, Any]:
        return self.channels.get(channel_id, {})

    def meter(self, key: str) -> float | None:
        """Return a channel's level in dBFS.

        Global OSC reports one value per channel; the classic layout reports a
        stereo pair, so both are checked and the louder half wins.
        """
        if key in self.meters:
            return self.meters[key]
        sides = [self.meters[side] for side in (f"{key}L", f"{key}R") if side in self.meters]
        return max(sides) if sides else None

    @property
    def totalmix(self) -> dict[str, Any]:
        value = self.status.get("totalmix")
        return value if isinstance(value, dict) else {}

    @property
    def watches(self) -> list[dict[str, Any]]:
        """The level watches. A server older than 0.7 has none."""
        value = self.status.get("watches")
        return value if isinstance(value, list) else []

    @property
    def totalmix_online(self) -> bool:
        return bool(self.totalmix.get("online"))

    @property
    def adi(self) -> dict[str, Any]:
        value = self.status.get("adi")
        return value if isinstance(value, dict) else {}

    @property
    def adi_available(self) -> bool:
        """Whether there is an ADI-2 at all, answering or not."""
        return bool(self.adi.get("name"))

    @property
    def adi_online(self) -> bool:
        """Whether it answers now. Its name and last values stay when it stops."""
        # A server older than this file does not say whether the unit still answers.
        return bool(self.adi.get("online", self.adi.get("status_loaded")))

    @property
    def meter_sync(self) -> dict[str, Any]:
        value = self.status.get("meter_sync") or self.meter_color.get("sync")
        return value if isinstance(value, dict) else {}

    @property
    def meter_color_options(self) -> list[str]:
        options = self.meter_color.get("options")
        return [str(option) for option in options] if isinstance(options, list) else []

    # Writes -----------------------------------------------------------

    async def async_set_parameter(self, address: int, index: int, value: float) -> None:
        """Set an ADI-2 parameter in display units."""
        await self.api.async_set_parameter(address, index, value)
        if not self.connected:
            await self.async_request_refresh()

    async def async_totalmix_channels(self) -> list[dict[str, Any]]:
        """Return TotalMix channels, fetching them if the cache is empty."""
        if not self.channels:
            for channel in await self.api.async_totalmix_channels():
                self.channels[int(channel["id"])] = channel
        return [self.channels[key] for key in sorted(self.channels)]

    async def async_set_totalmix_channel(self, channel_id: int, action: str, value: float | bool) -> None:
        await self.api.async_set_totalmix_channel(channel_id, action, value)
        # Reflect the write immediately: in Global OSC a mute change is not
        # echoed back to the client that made it, so waiting for feedback
        # would leave the entity stale.
        channel = self.channels.get(channel_id)
        if channel is not None:
            channel[action] = value

    async def async_set_totalmix_master(self, value: float) -> None:
        await self.api.async_set_totalmix_master(value)
        totalmix = self.status.get("totalmix")
        if isinstance(totalmix, dict):
            totalmix["master"] = value

    async def async_set_meter_color(self, index: int) -> None:
        await self.api.async_set_meter_color(index)
        await self.async_request_refresh()

    async def async_set_meter_sync(self, enabled: bool) -> None:
        result = await self.api.async_set_meter_sync(enabled)
        if isinstance(result.get("sync"), dict):
            self.status["meter_sync"] = result["sync"]
        self.async_update_listeners()
