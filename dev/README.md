# Testing Hearth

Two ways to try a change before it's released, so a real Home Assistant only ever gets tested code. Both need [Node.js](https://nodejs.org) 22 or newer; the test Home Assistant also needs Docker.

## The fake page (cards only, instant)

A page that imitates Home Assistant in the browser, with sample chores kept in memory. It loads `custom_components/hearth/frontend/hearth.js` straight from this repo, never cached, so a change shows on reload.

```sh
node dev/fake-ha/serve.js        # then open http://127.0.0.1:8765/
```

Main / All / History switch pages, and Switch user changes between Michal and Darya. Actions the card calls are printed in the browser console. Add `?set=house` for the house's 30 real chores instead of the short sample.

## The search (no browser)

```sh
node dev/test-search.mjs
```

Checks what typical searches find (search words, spelling slips, ranking), then tries a few thousand generated searches and checks the highlighting never breaks the chore's name.

## The test Home Assistant (everything, including the Python part)

A throwaway Home Assistant in Docker on http://localhost:8124, with Hearth mounted read-only from this repo. Its data stays in `dev/ha-config/` and its login in `dev/cred.json`; neither goes into git.

```sh
cd dev
docker compose up -d             # start it (the first start takes a minute or two)
node test-hearth.mjs             # sets it up the first time, then tests the chores actions and sensors
docker compose restart           # after any change to the Python code, and to check the data is kept
node test-hearth.mjs after-restart
node test-nonadmin.mjs           # a normal (non-admin) user can read, log and score
node seed.mjs                    # sample chores and entries, and a "Hearth test" dashboard
docker compose stop              # when done
```

On a brand-new copy, `test-hearth.mjs` does the onboarding itself: it makes the user `testadmin` with a random password and keeps it in `dev/cred.json`. To start again from nothing, stop it and delete `dev/ha-config/` and `dev/cred.json` (keep `configuration.yaml`).

To look at the dashboard, sign in at http://localhost:8124 as `testadmin` with the password in `dev/cred.json`.
