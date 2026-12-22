"""Config flow for RMEdiY integration."""

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.const import CONF_API_KEY, CONF_HOST, CONF_PORT

from .const import DEFAULT_API_KEY, DEFAULT_HOST, DEFAULT_PORT, DOMAIN


def _schema(host=DEFAULT_HOST, port=DEFAULT_PORT, api_key=DEFAULT_API_KEY):
    """The one form both the initial setup and reconfigure show."""
    return vol.Schema({
        vol.Required(CONF_HOST, default=host): str,
        vol.Required(CONF_PORT, default=port): int,
        vol.Optional(CONF_API_KEY, default=api_key): str,
    })


class RmeConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        errors = {}
        if user_input is not None:
            await self.async_set_unique_id(f"{user_input[CONF_HOST]}:{user_input[CONF_PORT]}")
            self._abort_if_unique_id_configured()
            return self.async_create_entry(title="RMEdiY", data=user_input)

        return self.async_show_form(
            step_id="user", data_schema=_schema(), errors=errors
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
        if user_input is not None:
            await self.async_set_unique_id(
                f"{user_input[CONF_HOST]}:{user_input[CONF_PORT]}"
            )
            # Only complain if the new address belongs to a *different* entry.
            self._abort_if_unique_id_mismatch(reason="wrong_device")
            return self.async_update_reload_and_abort(entry, data_updates=user_input)

        return self.async_show_form(
            step_id="reconfigure",
            data_schema=_schema(
                entry.data.get(CONF_HOST, DEFAULT_HOST),
                entry.data.get(CONF_PORT, DEFAULT_PORT),
                entry.data.get(CONF_API_KEY, DEFAULT_API_KEY),
            ),
        )
