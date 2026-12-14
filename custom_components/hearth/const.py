"""Constants for Hearth."""

DOMAIN = "hearth"
VERSION = "0.22.1"

# The dashboard cards ship inside the integration and load on every dashboard.
FRONTEND_URL = "/hearth/hearth.js"

STORAGE_KEY = "hearth.chores"
STORAGE_VERSION = 1

CONF_PEOPLE = "people"

DEFAULT_GROUP = "Other"
MIN_SCORE = 1
MAX_SCORE = 10

# Search words to start with: searching for the first word also finds chores with the second.
DEFAULT_WORDS = [
    ("dog", "Marcy"),
    ("cat", "Kicia"),
    ("vacuum", "hoovering"),
    ("dishes", "dishwasher"),
    ("rubbish", "bin"),
    ("trash", "bin"),
    ("food", "feeding"),
]

# Thermostats: one subentry each, in Hearth's settings.
SUBENTRY_THERMOSTAT = "thermostat"
CONF_VALVES = "valves"
CONF_SENSORS = "sensors"
CONF_HUMIDITY = "humidity_sensors"
CONF_WINDOWS = "windows"
CONF_OPEN_DELAY = "open_delay"
CONF_CLOSE_DELAY = "close_delay"
CONF_MAX = "max_temp"
CONF_CONTROL = "control"
MIN_TEMP = 5.0
DEFAULT_MAX = 25.0
