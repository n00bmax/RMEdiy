"""HTTP and websocket client for a local RMEdiY/RMEdiator server."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

from aiohttp import ClientError, ClientSession, WSMsgType
from homeassistant.exceptions import HomeAssistantError


class RmeDiyApiError(HomeAssistantError):
    """Raised when the RMEdiY API cannot complete a request.

    A HomeAssistantError, so a refused write is shown to the person who made it
    and not logged as a crash.
    """


class RmeDiyApiClient:
    """Async client for the RMEdiator REST API and its live websocket.

    The API key (``device.server.api_key`` in RMEdiy's config.yaml) is sent on
    every request - reads, writes and the websocket upgrade alike. Reads are
    open on a default RMEdiy, but ``auth.require_auth_for_reads`` closes them,
    and a client that only authenticates its writes breaks completely the
    moment that is turned on.
    """

    def __init__(self, session: ClientSession, host: str, port: int, api_key: str | None = None) -> None:
        self._session = session
        self._host = host
        self._port = port
        self._base_url = f"http://{host}:{port}"
        self._headers = {"X-RMEdiy-Key": api_key} if api_key else {}

    @property
    def base_url(self) -> str:
        return self._base_url

    @property
    def ws_url(self) -> str:
        return f"ws://{self._host}:{self._port}/ws?delta=1"

    async def _get(self, path: str, what: str) -> Any:
        # The key goes on reads too. It used not to, because RMEdiy served
        # every GET to anyone and only writes were gated - so the omission was
        # invisible for as long as that stayed true. With
        # require_auth_for_reads on, every read 401s and the integration fails
        # setup outright, which presents as "cannot connect" rather than as an
        # authentication problem.
        try:
            async with self._session.get(
                f"{self._base_url}{path}", headers=self._headers
            ) as response:
                response.raise_for_status()
                return await response.json(content_type=None)
        except (ClientError, TimeoutError, ValueError) as err:
            raise RmeDiyApiError(f"failed to fetch {what}: {err}") from err

    async def _post(self, path: str, payload: dict[str, Any], what: str) -> None:
        try:
            async with self._session.post(
                f"{self._base_url}{path}", json=payload, headers=self._headers
            ) as response:
                response.raise_for_status()
        except (ClientError, TimeoutError) as err:
            raise RmeDiyApiError(f"failed to {what}: {err}") from err

    # Reads ------------------------------------------------------------

    async def async_status(self) -> dict[str, Any]:
        """Return the combined ADI-2, TotalMix and server status."""
        data = await self._get("/api/status", "status")
        return data if isinstance(data, dict) else {}

    async def async_identity(self) -> dict[str, Any]:
        """Return who this client is to the server, and whether it may write."""
        data = await self._get("/api/auth/me", "identity")
        return data if isinstance(data, dict) else {}

    async def async_adi_model(self) -> dict[str, Any]:
        """Return the authoritative parameter model: units, scale, EQ bands."""
        data = await self._get("/api/adi/model", "ADI-2 model")
        return data if isinstance(data, dict) else {}

    async def async_meter_color(self) -> dict[str, Any]:
        """Return the ADI-2 meter colour and the screen-sync state."""
        data = await self._get("/api/adi/metercolor", "meter colour")
        return data if isinstance(data, dict) else {}

    async def async_sends(self) -> dict[str, Any]:
        """Return the TotalMix routing matrix."""
        data = await self._get("/api/totalmix/sends", "TotalMix sends")
        return data if isinstance(data, dict) else {}

    async def async_controls(self, prefix: str = "") -> list[dict[str, Any]]:
        """Return every mirrored OSC address."""
        path = "/api/totalmix/controls"
        if prefix:
            path += f"?prefix={prefix}"
        data = await self._get(path, "TotalMix controls")
        return list(data) if isinstance(data, list) else []

    async def async_madi(self) -> dict[str, Any]:
        """Return the last scan for MADI/MIDI remote devices."""
        data = await self._get("/api/midi/madi", "MADI scan")
        return data if isinstance(data, dict) else {}

    async def async_scan_madi(self) -> dict[str, Any]:
        """Scan for MADI/MIDI remote devices and return what answered."""
        return await self._post_json("/api/midi/madi/scan", {}, "scan for MADI devices")

    async def async_parameters(self) -> dict[int, dict[int, int]]:
        """Return current ADI-2 parameter values grouped by address."""
        data = await self._get("/api/adi/status", "ADI-2 parameters")
        if not isinstance(data, dict):
            return {}
        return {
            int(address): {int(index): int(value) for index, value in values.items()}
            for address, values in data.items()
            if isinstance(values, dict)
        }

    async def async_totalmix_channels(self) -> list[dict[str, Any]]:
        """Return TotalMix channel state."""
        data = await self._get("/api/totalmix/channels", "TotalMix channels")
        return list(data) if isinstance(data, list) else []

    async def async_totalmix_meters(self) -> dict[str, float]:
        """Return the most recent level meter values, keyed "bus/index"."""
        data = await self._get("/api/totalmix/meters", "TotalMix meters")
        if not isinstance(data, dict):
            return {}
        return {key: float(value) for key, value in data.items()}

    # Writes -----------------------------------------------------------

    async def async_set_parameter(self, address: int, index: int, value: float) -> None:
        """Set one ADI-2 parameter in display units (dB, Hz, option index).

        The server applies the scale, so callers never deal with raw wire
        values and cannot get the factor-of-ten encodings wrong.
        """
        await self._post(
            "/api/adi/value",
            {"address": address, "index": index, "value": value},
            "set parameter",
        )

    async def async_set_meter_color(self, index: int) -> None:
        """Set the ADI-2 meter colour by index."""
        try:
            async with self._session.get(
                f"{self._base_url}/metercolor/{index}", headers=self._headers
            ) as response:
                response.raise_for_status()
        except (ClientError, TimeoutError) as err:
            raise RmeDiyApiError(f"failed to set meter colour: {err}") from err

    async def async_set_meter_sync(self, enabled: bool) -> dict[str, Any]:
        """Turn the screen-colour sync loop on or off."""
        return await self._post_json(
            "/api/adi/metercolor/sync", {"enabled": enabled}, "set meter sync"
        )

    async def async_sample_meter_color(self) -> dict[str, Any]:
        """Sample the screen once without changing the device."""
        return await self._post_json(
            "/api/adi/metercolor/sync", {"sample": True}, "sample meter colour"
        )

    async def async_set_mix_send(self, bus: str, source: int, destination: int, value: float) -> None:
        """Set one submix send in dB."""
        await self._post(
            f"/api/totalmix/mix/{bus}/{source}/{destination}",
            {"value": value},
            "set TotalMix send",
        )

    async def async_set_control(self, address: str, value: Any) -> None:
        """Write any mirrored OSC address."""
        await self._post(
            "/api/totalmix/control", {"address": address, "value": value}, "set OSC control"
        )

    async def async_set_totalmix_channel(self, channel_id: int, action: str, value: float | bool) -> None:
        """Set a TotalMix channel level, pan, mute or solo."""
        await self._post(
            f"/api/totalmix/channel/{channel_id}/{action}",
            {"value": value},
            f"set TotalMix {action}",
        )

    async def async_set_totalmix_master(self, value: float) -> None:
        """Set the TotalMix main output level in dB."""
        await self._post("/api/totalmix/master/level", {"value": value}, "set TotalMix master")

    async def async_send_osc(self, address: str, args: list[Any]) -> None:
        """Send a raw OSC message through RMEdiy."""
        await self._post("/api/totalmix/osc", {"address": address, "args": args}, "send OSC")

    async def _post_json(self, path: str, payload: dict[str, Any], what: str) -> dict[str, Any]:
        """POST and return the decoded body, for endpoints that report state."""
        try:
            async with self._session.post(
                f"{self._base_url}{path}", json=payload, headers=self._headers
            ) as response:
                response.raise_for_status()
                data = await response.json(content_type=None)
        except (ClientError, TimeoutError, ValueError) as err:
            raise RmeDiyApiError(f"failed to {what}: {err}") from err
        return data if isinstance(data, dict) else {}

    # Live stream ------------------------------------------------------

    async def async_listen(self) -> AsyncIterator[dict[str, Any]]:
        """Yield frames from the RMEdiator websocket until it closes.

        Frames are ``{"type": "status"|"channels"|"adi"|"meters", "data": ...}``.
        The caller is responsible for reconnecting; raising here is how a
        dropped connection is reported.

        The API key goes on the upgrade request as well as on the REST calls.
        It used not to, which was invisible for as long as RMEdiy served its
        websocket to anyone; the moment ``require_auth_for_reads`` is turned
        on, an unauthenticated upgrade is refused and the integration silently
        loses live push, falling back to the one-minute poll. That reads as
        "Home Assistant is laggy", not as an authentication failure.
        """
        try:
            async with self._session.ws_connect(
                self.ws_url, heartbeat=30, headers=self._headers
            ) as socket:
                async for message in socket:
                    if message.type is WSMsgType.TEXT:
                        frame = message.json()
                        if isinstance(frame, dict) and "type" in frame:
                            yield frame
                    elif message.type in (WSMsgType.CLOSED, WSMsgType.ERROR):
                        break
        except (ClientError, TimeoutError, ValueError) as err:
            raise RmeDiyApiError(f"websocket failed: {err}") from err
