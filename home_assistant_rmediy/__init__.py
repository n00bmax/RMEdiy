"""RMEdiY Home Assistant integration."""

import logging

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_API_KEY, CONF_HOST, CONF_PORT
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryNotReady
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import RmeDiyApiClient, RmeDiyApiError
from .const import DOMAIN, PLATFORMS
from .coordinator import RmeDiyCoordinator
from .services import async_register_services, async_unregister_services

_LOGGER = logging.getLogger(__name__)


async def async_setup(hass: HomeAssistant, config: dict):
    _LOGGER.debug("RMEdiY integration setup")
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry):
    hass.data.setdefault(DOMAIN, {})
    api = RmeDiyApiClient(
        async_get_clientsession(hass),
        entry.data[CONF_HOST],
        entry.data[CONF_PORT],
        entry.data.get(CONF_API_KEY),
    )
    coordinator = RmeDiyCoordinator(hass, api)
    # The parameter model describes the hardware and is what the entities are
    # built from, so it has to be in hand before the platforms are set up.
    # RMEdiy often runs on a PC that sleeps, so "not there yet" is normal: ask
    # Home Assistant to try again later and not to give up.
    try:
        await coordinator.async_load_model()
        await coordinator.async_config_entry_first_refresh()
        await coordinator.async_refresh_madi()
    except RmeDiyApiError as err:
        raise ConfigEntryNotReady(str(err)) from err
    # Everything after the first poll arrives over the websocket.
    coordinator.start_listening()

    hass.data[DOMAIN][entry.entry_id] = coordinator
    await async_register_services(hass)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry):
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unload_ok:
        coordinator = hass.data[DOMAIN].pop(entry.entry_id, None)
        if coordinator is not None:
            await coordinator.async_shutdown()
        await async_unregister_services(hass)
    return unload_ok
