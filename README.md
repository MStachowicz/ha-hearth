# Heating Cards

Lovelace cards for a **schedule-first** heating and hot water setup in Home Assistant.

- **`custom:heating-thermostat-card`**: a thermostat dial showing the target, room temperature and humidity. Dragging the dial (or −/+) changes the thermostat. If an override timer is running, the card turns amber and shows a countdown with −30 min, +30 min and *Back to schedule*. Below the dial: what the schedule is doing, and today's schedule as a bar that opens the editor.
- **`custom:heating-schedule-card`**: a timeline editor for a built-in **Schedule** helper whose blocks carry `data: {temperature: …}`. Modes: Every day / Weekdays + weekend / Each day. Drag the white handles to change times in 15-minute steps; tap a period to set its temperature.

The cards don't contain the heating logic. They expect automations that:

1. apply the active schedule block's `temperature` to the thermostat (and turn it off outside blocks), and
2. start the override timer when the thermostat is changed by hand, and go back to the schedule when the timer finishes.

## Install

Add this repository as a custom dashboard (plugin) repository, or copy `dist/ha-heating-cards.js` to `/config/www/` and add it as a JavaScript module resource.

## Thermostat card

```yaml
type: custom:heating-thermostat-card
entity: climate.bedroom_thermostat
schedule: schedule.bedroom_heating
override_timer: timer.bedroom_heating_override
schedule_path: /dashboard-heating/bedroom-schedule   # optional: tapping today's bar opens this
name: Bedroom                                        # optional
min: 10                                              # optional, lowest temperature on the dial (below it is Off)
max: 25                                              # optional
adjust_script: script.heating_override_adjust        # optional, called with {room, minutes: ±30}
room: bedroom                                        # optional, default: taken from the timer's entity id
```

## Schedule card

```yaml
type: custom:heating-schedule-card
schedule: schedule.bedroom_heating
name: Bedroom schedule   # optional
```

For an on/off schedule (no temperatures, e.g. hot water), add `on_off: true`.

## Hot water card

```yaml
type: custom:heating-hot-water-card
entity: binary_sensor.hot_water_power        # on/off entity (a water_heater in "heat" counts as on)
schedule: schedule.hot_water                 # Schedule helper with plain on/off periods
override_timer: timer.hot_water_heating_override
schedule_path: /dashboard-heating/hot-water-schedule   # optional
name: Hot water                              # optional
boost_minutes: 60                            # optional, length of Boost / Turn off
```

Shows whether the hot water is on, what the schedule is doing, and today's periods. **Boost** (outside a period) or **Turn off** (during one) starts the override timer; −30 / +30 and *Back to schedule* work as on the thermostat card. The card only starts the timer: an automation must switch the hot water to the opposite of the schedule while the timer runs.

## House card

```yaml
type: custom:heating-house-card
outside: sensor.outside_temperature   # optional
weather: weather.home                 # optional, for the icon and condition
floors:                               # top floor first, up to two
  - name: Upstairs
    entities: [climate.bedroom_thermostat, sensor.landing_temperature]
  - name: Downstairs
    entities: [climate.living_room_thermostat]
```

A two-storey house drawing with each floor's average temperature (climate entities use `current_temperature`, sensors their state), coloured from blue (cold) through teal and amber to orange (warm), with a flame when any of that floor's thermostats is heating, and the outside temperature beside it.

Reading and saving schedules uses `schedule/list` and `schedule/update`, which need an administrator account. For other users the thermostat card falls back to the schedule entity's attributes.

## Attention badge

A badge (not a card) for a view's badge row:

```yaml
type: custom:attention-badge
kind: repairs        # or: discovered
name: Repairs        # optional
icon: mdi:wrench     # optional
color: amber         # optional: a theme colour name, a var(...) or #hex
```

- `repairs` counts Home Assistant's open repairs (Settings → Repairs). When one of them asks for a restart, it reads "Restart needed".
- `discovered` counts devices Home Assistant has found and is waiting for you to add (Settings → Devices & services).

Tapping opens that page. The badge hides itself when the count is 0. Neither count is an entity, so the badge reads them over the websocket, which needs an administrator account; other users never see it.

## Licence

MIT
