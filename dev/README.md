# Testing Hearth

Two ways to try a change before it's released, so a real Home Assistant only ever gets tested code. Both need [Node.js](https://nodejs.org) 22 or newer; the test Home Assistant also needs Docker.

## The fake page (cards only, instant)

A page that imitates Home Assistant in the browser, with sample chores kept in memory. It loads `custom_components/hearth/frontend/hearth.js` straight from this repo, never cached, so a change shows on reload.

```sh
node dev/fake-ha/serve.js        # then open http://127.0.0.1:8765/
```

Main / All / History switch pages, and Switch user changes between Michal and Darya. Actions the card calls are printed in the browser console. Add `?set=house` for the house's 30 real chores instead of the short sample.

## Finger drags on the graph sheets

```sh
node dev/fake-ha/serve.js        # in another window
node dev/test-touch.mjs          # optionally a count of random drags per graph (default 40)
```

Drives Edge (or Chrome, with `BROWSER_CHANNEL=chrome`) at phone size with real touch input, through `playwright-core` (install it anywhere and point `PLAYWRIGHT_CORE` at its folder if it isn't installed here). On the fake floor plan page it opens a room's sheet and its "Last 10 days" sheet and drags a finger around each graph in many random paths: the page behind must never scroll, the browser must never take the drag over, and the cursor must stay until the finger lifts. It also checks that a sheet taller than the screen still scrolls itself.

## The search (no browser)

```sh
node dev/test-search.mjs
```

Checks what typical searches find (search words, spelling slips, ranking), then tries a few thousand generated searches and checks the highlighting never breaks the chore's name.

## The thermostats' decisions (no Home Assistant)

```sh
python dev/test-heating.py
```

Checks `heating.py` on its own: hand-picked cases, then hundreds of simulated rooms over a day each, with lost and late messages, people turning the dial, open windows and valves dropping out. Without Python installed, use the test Home Assistant's: `docker cp dev/test-heating.py hearth-test-ha:/tmp/` and `docker exec hearth-test-ha python /tmp/test-heating.py`.

## The test Home Assistant (everything, including the Python part)

A throwaway Home Assistant in Docker on http://localhost:8124, with Hearth mounted read-only from this repo. Its data stays in `dev/ha-config/` and its login in `dev/cred.json`; neither goes into git.

```sh
cd dev
docker compose up -d             # start it (the first start takes a minute or two)
node test-hearth.mjs             # sets it up the first time, then tests the chores actions and sensors
docker compose restart           # after any change to the Python code, and to check the data is kept
node test-hearth.mjs after-restart
node test-nonadmin.mjs           # a normal (non-admin) user can read, log and score
node test-thermostat.mjs         # the thermostats, with fake valves (about 4 minutes; needs the lines below)
docker compose restart
node test-thermostat.mjs after-restart
node test-swap.mjs               # handing a thermostat's name to another one, keeping its history
node seed.mjs                    # sample chores and entries, and a "Hearth test" dashboard
docker compose stop              # when done
```

The thermostat tests need this in `dev/ha-config/configuration.yaml`, and an `automations.yaml` next to it containing `[]`:

```yaml
climate:
  - platform: fake_valves
timer:
  fake_room_heating_override:
    duration: "02:00:00"
automation: !include automations.yaml
```

On a brand-new copy, `test-hearth.mjs` does the onboarding itself: it makes the user `testadmin` with a random password and keeps it in `dev/cred.json`. To start again from nothing, stop it and delete `dev/ha-config/` and `dev/cred.json` (keep `configuration.yaml`).

To look at the dashboard, sign in at http://localhost:8124 as `testadmin` with the password in `dev/cred.json`.
