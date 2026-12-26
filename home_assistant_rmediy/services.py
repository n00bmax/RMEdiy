"""Services for the things that should not be entities.

An entity per OSC address would mean thousands of them, and a submix matrix on
a UFX+ is tens of thousands of cells. Those belong in scripts and automations,
addressed by name at call time, which is what services are for.
"""

from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv

from .api import RmeDiyApiError
from .const import DOMAIN

SERVICE_SEND_OSC = "send_osc"
SERVICE_SET_CONTROL = "set_control"
SERVICE_SET_SEND = "set_send"
SERVICE_SET_PARAMETER = "set_parameter"
SERVICE_SCAN_MADI = "scan_madi"
SERVICE_SAMPLE_METER_COLOR = "sample_meter_color"

SEND_OSC_SCHEMA = vol.Schema({
    vol.Required("address"): cv.string,
    vol.Optional("args", default=list): vol.All(cv.ensure_list, [vol.Any(float, int, str, bool)]),
})

SET_CONTROL_SCHEMA = vol.Schema({
    vol.Required("address"): cv.string,
    vol.Required("value"): vol.Any(float, int, str, bool),
})

SET_SEND_SCHEMA = vol.Schema({
    vol.Required("bus"): vol.In(["in", "pb"]),
    vol.Required("source"): vol.Coerce(int),
    vol.Required("destination"): vol.Coerce(int),
    vol.Required("level"): vol.All(vol.Coerce(float), vol.Range(min=-300, max=6)),
})

SET_PARAMETER_SCHEMA = vol.Schema({
    vol.Required("address"): vol.Coerce(int),
    vol.Required("index"): vol.Coerce(int),
    vol.Required("value"): vol.Coerce(float),
})


def _coordinators(hass: HomeAssistant) -> list[Any]:
    return list(hass.data.get(DOMAIN, {}).values())


async def async_register_services(hass: HomeAssistant) -> None:
    """Register the shared services once, however many entries exist."""
    if hass.services.has_service(DOMAIN, SERVICE_SEND_OSC):
        return

    def _for_each(handler):
        # Home Assistant only awaits a real coroutine function. A lambda that
        # returns a coroutine is run and its result dropped, so nothing happens.
        async def run(call: ServiceCall) -> None:
            failed = []
            for coordinator in _coordinators(hass):
                try:
                    await handler(coordinator, call)
                except RmeDiyApiError as err:
                    failed.append(str(err))
            if failed:
                raise HomeAssistantError("; ".join(failed))

        return run

    async def send_osc(coordinator, call: ServiceCall) -> None:
        await coordinator.api.async_send_osc(call.data["address"], call.data.get("args") or [])

    async def set_control(coordinator, call: ServiceCall) -> None:
        await coordinator.api.async_set_control(call.data["address"], call.data["value"])

    async def set_send(coordinator, call: ServiceCall) -> None:
        await coordinator.api.async_set_mix_send(
            call.data["bus"], call.data["source"], call.data["destination"], call.data["level"]
        )

    async def set_parameter(coordinator, call: ServiceCall) -> None:
        await coordinator.async_set_parameter(
            call.data["address"], call.data["index"], call.data["value"]
        )

    async def scan_madi(coordinator, call: ServiceCall) -> None:
        await coordinator.async_refresh_madi()
        coordinator.async_update_listeners()

    async def sample_meter_color(coordinator, call: ServiceCall) -> None:
        result = await coordinator.api.async_sample_meter_color()
        if isinstance(result.get("sync"), dict):
            coordinator.status["meter_sync"] = result["sync"]
        coordinator.async_update_listeners()

    registrations = (
        (SERVICE_SEND_OSC, send_osc, SEND_OSC_SCHEMA),
        (SERVICE_SET_CONTROL, set_control, SET_CONTROL_SCHEMA),
        (SERVICE_SET_SEND, set_send, SET_SEND_SCHEMA),
        (SERVICE_SET_PARAMETER, set_parameter, SET_PARAMETER_SCHEMA),
        (SERVICE_SCAN_MADI, scan_madi, None),
        (SERVICE_SAMPLE_METER_COLOR, sample_meter_color, None),
    )
    for name, handler, schema in registrations:
        hass.services.async_register(DOMAIN, name, _for_each(handler), schema=schema)


async def async_unregister_services(hass: HomeAssistant) -> None:
    """Drop the services when the last entry goes away."""
    if _coordinators(hass):
        return
    for name in (
        SERVICE_SEND_OSC,
        SERVICE_SET_CONTROL,
        SERVICE_SET_SEND,
        SERVICE_SET_PARAMETER,
        SERVICE_SCAN_MADI,
        SERVICE_SAMPLE_METER_COLOR,
    ):
        hass.services.async_remove(DOMAIN, name)
