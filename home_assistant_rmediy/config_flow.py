"""Config flow for RMEdiY integration."""

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.const import CONF_API_KEY, CONF_HOST, CONF_PORT
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import RmeDiyApiClient, RmeDiyApiError
from .const import DEFAULT_API_KEY, DEFAULT_HOST, DEFAULT_PORT, DOMAIN


def _schema(host=DEFAULT_HOST, port=DEFAULT_PORT, api_key=DEFAULT_API_KEY):
    """The one form both the initial setup and reconfigure show."""
    return vol.Schema({
        vol.Required(CONF_HOST, default=host): str,
        vol.Required(CONF_PORT, default=port): int,
        vol.Optional(CONF_API_KEY, default=api_key): str,
    })


def _entered(data):
    """What the form should show: the values given, or the defaults."""
    data = data or {}
    return (
        data.get(CONF_HOST, DEFAULT_HOST),
        data.get(CONF_PORT, DEFAULT_PORT),
        data.get(CONF_API_KEY, DEFAULT_API_KEY),
    )


class RmeConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def _check(self, user_input) -> dict[str, str]:
        """Try the address and key, so a typo is caught on the form."""
        api = RmeDiyApiClient(
            async_get_clientsession(self.hass),
            user_input[CONF_HOST],
            user_input[CONF_PORT],
            user_input.get(CONF_API_KEY),
        )
        try:
            me = await api.async_identity()
        except RmeDiyApiError:
            return {"base": "cannot_connect"}
        return {} if me.get("can_write") else {"base": "invalid_auth"}

    async def async_step_user(self, user_input=None):
        errors = {}
        if user_input is not None:
            await self.async_set_unique_id(f"{user_input[CONF_HOST]}:{user_input[CONF_PORT]}")
            self._abort_if_unique_id_configured()
            errors = await self._check(user_input)
            if not errors:
                return self.async_create_entry(title="RMEdiY", data=user_input)

        return self.async_show_form(
            step_id="user", data_schema=_schema(*_entered(user_input)), errors=errors
        )

    async def async_step_reconfigure(self, user_input=None):
        """Change the host, port or API key of an entry that already exists.

        Without this there was no way to set the API key after setup: the key
        is optional and defaults to empty, the entry exposes no options flow,
        and config-entry ``data`` is not editable from the UI. So an entry
        created while the server ran with ``auth.mode: open`` had no key, and
        the only way to give it one was to delete the integration and add it
        again. Turning authentication on would have broken every write with
        no in-place fix.
        """
        entry = self._get_reconfigure_entry()
        errors = {}
        if user_input is not None:
            unique_id = f"{user_input[CONF_HOST]}:{user_input[CONF_PORT]}"
            # The id is the address, so a new address is a new id. Only refuse
            # one that another entry already has.
            if any(
                other.unique_id == unique_id and other.entry_id != entry.entry_id
                for other in self._async_current_entries()
            ):
                return self.async_abort(reason="wrong_device")
            errors = await self._check(user_input)
            if not errors:
                return self.async_update_reload_and_abort(
                    entry, unique_id=unique_id, data_updates=user_input
                )

        return self.async_show_form(
            step_id="reconfigure",
            data_schema=_schema(*_entered(user_input or entry.data)),
            errors=errors,
        )
