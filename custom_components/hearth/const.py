"""Constants for Hearth."""

DOMAIN = "hearth"
VERSION = "0.19.1"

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
