"""Constants for the RMEdiY integration."""

from homeassistant.const import CONF_API_KEY, CONF_HOST, CONF_PORT, Platform

DOMAIN = "rmediy"
DEFAULT_HOST = "localhost"
DEFAULT_PORT = 3333
DEFAULT_API_KEY = ""
PLATFORMS = [
    Platform.BINARY_SENSOR,
    Platform.SWITCH,
    Platform.SELECT,
    Platform.NUMBER,
    Platform.SENSOR,
]
