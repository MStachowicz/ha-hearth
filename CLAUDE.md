# Hearth

A Home Assistant custom integration (`custom_components/hearth`), installed from Home Assistant's Marketplace. It serves one plain JavaScript file of dashboard cards (`frontend/hearth.js`, no build step) and keeps the chores and their log in Home Assistant's storage (`.storage/hearth.chores`).

## Working on it

- The cards contain no entity IDs; those are in each dashboard's card config.
- Draft new UI first and get it approved before building it.
- Test before every release (see `dev/README.md`):
  - card changes on the fake page, at phone width, with many generated inputs and not just a few by hand (`node dev/test-search.mjs` for the search, `node dev/test-touch.mjs` for finger drags on the graph sheets);
  - the thermostats' decisions (`heating.py`): `dev/test-heating.py`, then `node test-thermostat.mjs`, a restart and `after-restart`;
  - anything in Python on the test Home Assistant: `node test-hearth.mjs`, a restart and `after-restart`, and `node test-nonadmin.mjs`.
- Never commit `dev/ha-config/` or `dev/cred.json`.

## Releasing

1. Bump the version in all three places: `manifest.json` (`version`), `const.py` (`VERSION`) and `frontend/hearth.js` (`HC_VERSION`).
2. Commit, tag `vX.Y.Z`, push, and make a GitHub release for the tag.
3. The Marketplace then offers the update. Installing it needs a Home Assistant restart, even for card-only changes: the cards' URL (`/hearth/hearth.js?v=<version>`) is set when Home Assistant starts.
