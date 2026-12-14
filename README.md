# Hearth

A Home Assistant integration for running a home: dashboard cards for heating and hot water, security, quick actions and chores, plus room thermostats and the chores log behind them. It started as Heating Cards.

Installing it loads every card on every dashboard by itself, so there's no dashboard resource to add, and it keeps the chores in Home Assistant's own storage (`.storage/hearth.chores`), which is included in backups.

## Install

Settings → Marketplace → Add from link → `https://github.com/MStachowicz/ha-hearth`, then restart Home Assistant and add **Hearth** under Settings → Devices & services. It asks who shares the chores (people from Settings → People); change them later from its Configure button. Updates show on Home Assistant's Updates list, and need a restart.

If you used Heating Cards from a dashboard resource (e.g. jsDelivr), remove that resource once Hearth is installed. The card types are unchanged, so dashboards keep working.

## Heating

- **`custom:heating-thermostat-card`**: a thermostat dial showing the target, room temperature and humidity. Dragging the dial (or −/+) changes the thermostat. If an override timer is running, the card turns amber and shows a countdown with −30 min, +30 min and *Back to schedule*. Below the dial: what the schedule is doing, and today's schedule as a bar that opens the editor.
- **`custom:heating-schedule-card`**: a timeline editor for a built-in **Schedule** helper whose blocks carry `data: {temperature: …}`. Modes: Every day / Weekdays + weekend / Each day. Drag the white handles to change times in 15-minute steps; tap a period to set its temperature.

The heating cards don't contain the heating logic. They expect automations that:

1. apply the active schedule block's `temperature` to the thermostat (and turn it off outside blocks), and
2. start the override timer when the thermostat is changed by hand, and go back to the schedule when the timer finishes.

## Room thermostats

A thermostat for a room whose radiator valves (or wall thermostat) are already in Home Assistant, driven by the room's own temperature sensors instead of the valve's, which sits by the radiator and reads too warm. Add one under Settings → Devices & services → Hearth → **Add thermostat**. It becomes an ordinary `climate` entity: Heat or Off, and a target.

- **Sensors:** one or several, averaged. If one stops working the others are used; with none left it keeps the last reading for 10 minutes, then goes by the valve itself. With no sensors chosen it always does.
- **Easing off:** a valve is opened wide while the room is well short of its target, and less and less as it gets close.
- **Windows:** the heating pauses once a window has been open for the time you set, and starts again once it's shut. The room keeps its target meanwhile.
- **Turning the dial** on the valve changes the room's target, and switching the valve off or on does the same to the room. The change has no parent context, so automations can tell it from one made by another automation.
- **If the valve is out of reach**, the thermostat is unavailable too. Once it's back, the valve is set to what it should be.
- **Control the heating** off: it only watches. Its `valve_settings` attribute shows what it would set, which is a way to try it next to whatever controls the valve now.

Attributes: `window_open`, `heating_blocked_by`, `controlling`, `valve_settings`, `valves_offline`, `sensors_offline`.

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

During an override the card also shows **Until hh:mm** (with "tomorrow" or the day when it isn't today). It restarts the override timer so the override lasts until the schedule's next change, for example to the end of the current period. Once the override already reaches that time, the button turns amber and does nothing.

### Open windows

If the thermostat pauses while a window is open (Hearth's own room thermostats do, and so does Better Thermostat), list the windows so the card can say which one:

```yaml
windows:                                   # contact sensors: entity ids, or {entity, name}
  - entity: binary_sensor.bedroom_window_left
    name: Left window
  - entity: binary_sensor.bedroom_window_right
    name: Right window
window_delay: 2                            # optional: minutes the thermostat waits before pausing
```

- **Window just opened** (the thermostat is heating, a window is open, and the pause hasn't started yet): a blue *Window* chip, and a line saying which window is open and, with `window_delay`, a countdown to the pause.
- **Paused** (the thermostat reports `window_open` or `heating_blocked_by: window`): a blue border, a pale blue ring with "Paused" over the dimmed target, a blue *Window* pill, and a blue box with how long it's been paused, each window (the open ones lit), and the temperature it goes back to once they're closed. The Today bar shows the pause as blue stripes. During an override the card stays blue, with the *Manual* chip and the amber override box still shown.
- The compact tile gets the blue border and ring and a *Window* pill, or "Pauses in m:ss" while the countdown runs.
- The day graph shades the times any of the windows was open, and the summary adds "Window open".

A window open while the thermostat is off changes nothing on the card.

### Day graph

Tapping the temperature and humidity in the dial (shown in a light pill) opens a graph of the room's day, in the style of Tado's:

- the temperature as a solid line with the area under it filled, and the humidity as a dashed line, each with its own scale (whole numbers on the top and bottom lines);
- the area under the temperature shaded while the room was heating, darker the more the valve was open;
- optionally the outside temperature and a weather icon above each time mark;
- drag (or hover) across it to read the time, temperature, humidity and heating at that moment; otherwise it shows the day's heating time, low and high;
- arrows step back through the previous days (as far as the recorder keeps history, 10 days by default). Today runs from midnight to now.

```yaml
graph:                                              # optional; all keys are optional
  temperature: sensor.bedroom_temperature           # default: the thermostat's current_temperature
  humidity: sensor.bedroom_humidity                 # default: its current_humidity; null to leave it out
  heating: climate.bedroom_trv                      # what says when it heated: a climate entity's
                                                    # hvac_action "heating", or a binary_sensor; default: the thermostat
  demand: sensor.bedroom_heating_demand             # valve opening in %, for the shading (e.g. Tado's heating demand)
  outside: sensor.outside_temperature
  weather: weather.home
```

The card uses both sources for *when* the room heated:

- `heating` gives exact times. Over HomeKit, though, Tado reports small top-ups (valve only a few percent open) as idle.
- `demand` comes from Tado's cloud. Home Assistant reads it every 30 minutes or so, so it catches those top-ups, but only to about 30 minutes. A reading above 0 counts as heating until the next reading, unless `heating` saw the heat end first.

A heat that only `demand` saw is drawn with soft edges, because its exact start and end aren't known. The readout says "approx. time" over it, and the day's total says "about". Where `demand` still says 0 at the start of a heat, the next reading above 0 sets the shade. `graph: false` turns the graph off.

### Compact tile

Add `compact: true` for a small tile (half a section wide) to put on an overview page:

- a mini dial with the room temperature in the middle and the target under it;
- round − / + buttons on the two ends of the ring, which work like the full card's −/+ (a change off schedule starts the override and the tile shows *Manual* with an amber border);
- the ring fills from cap to cap, so the lowest temperature colours only the − cap and the highest fills the + cap;
- tapping the *Manual* chip ends the override (back to the schedule); an invisible area around the chip makes it easy to hit;
- tapping the room's name (shown with a ›) opens `schedule_path`, and tapping anywhere else opens the day graph. With `graph: false` the whole tile opens `schedule_path`, as before.

The hot water card takes `compact: true` too: an icon, one button (Boost / Turn off, or ending a running override) and a status line; its *Manual* chip also ends the override.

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
offline_label: Offline                       # optional, chip text while the entity is unavailable
```

If the on/off entity is unavailable, the card still shows the schedule, today's bar and Boost / Turn off (which only start the timer), with "Unknown" in place of On/Off.

Shows whether the hot water is on, what the schedule is doing, and today's periods. **Boost** (outside a period) or **Turn off** (during one) starts the override timer; −30 / +30 and *Back to schedule* work as on the thermostat card. The card only starts the timer: an automation must switch the hot water to the opposite of the schedule while the timer runs.

## Heating modes (Home / Away / Holiday)

Optional. Give each room (and the hot water) one schedule per mode, and keep the mode in an `input_select` whose options are `Home`, `Away` and `Holiday`. Add these to the thermostat, hot water and schedule cards:

```yaml
mode_entity: input_select.heating_mode
schedule: schedule.bedroom_heating                 # the Home schedule
schedules:
  Away: schedule.bedroom_heating_away
  Holiday: schedule.bedroom_heating_holiday
```

- The thermostat and hot water cards use the current mode's schedule for the status line and today's bar, which is labelled "Home schedule", "Away schedule" or "Holiday schedule".
- The schedule card shows Home / Away / Holiday tabs. It opens on the mode in use (marked with a dot) and a banner says which schedule you're editing.

The mode card shows the current mode and changes it:

```yaml
type: custom:heating-mode-card
entity: input_select.heating_mode
holiday_until: input_datetime.heating_holiday_until   # date and time helper: Holiday asks when you'll be back
presence: zone.home                                   # optional: "Nobody's home" note while it's Home
```

As with the rest of the cards, the logic lives in automations: following the current mode's schedule, ending overrides when the mode changes, switching Home / Away from presence, and ending Holiday at the return time.

Reading and saving schedules uses `schedule/list` and `schedule/update`, which need an administrator account. For other users the thermostat card falls back to the schedule entity's attributes.

## Floor plan card

Each floor drawn from above, side by side, with every room's temperature and dew point (or humidity) written in it, each window and outside door as part of the wall (it lights up while its contact sensor says it's open), a yellow dot for a light that's on and a flame for a room that's heating. The outside conditions are at the top and each floor's average under its plan. Tapping a room opens a sheet with its last 24 hours of temperature and dew point (drag across to read them), its thermostat (− / +, the 2-hour override and Back to schedule, as on the thermostat card), its lights (they switch), its windows and doors, and anything else you list.

The card knows nothing about your house: the shapes come from the config, in any units you like (for example the pixels of a floor plan picture, traced over it). A small two-room example:

```yaml
type: custom:floor-plan-card
outside: sensor.outside_temperature      # optional; otherwise the weather entity's temperature
outside_humidity: sensor.outside_humidity # optional; otherwise the weather entity's humidity
weather: weather.home                    # optional, for the icon and condition
mode_entity: input_select.heating_mode   # optional, passed to the thermostats (Home / Away / Holiday)
color_by: none                           # none, temperature or damp (dew point above the rest of the house)
second_line: dew_point                   # dew_point, humidity or none
show_names: false
thermostats:                             # thermostat card settings, named so rooms can share one
  lounge:
    entity: climate.lounge_thermostat
    schedule: schedule.lounge_heating
    override_timer: timer.lounge_heating_override
    heating: climate.lounge_valve        # optional: where the graph and flame read hvac_action (default: entity)
    demand: sensor.lounge_heating_demand # optional, as for the day graph
    windows: [binary_sensor.lounge_window]  # optional, as on the thermostat card
    window_delay: 2
floors:
  - name: Ground floor
    view_box: [0, 0, 420, 320]           # x, y, width, height of the area to show
    outline: 10,10 410,10 410,310 10,310 # the outside walls
    stairs: [[340, 400, 150, 300]]       # optional: x1, x2, y1, y2 (treads across)
    hatched: []                          # optional: x, y, width, height (e.g. a porch roof)
    rooms:
      - name: Lounge
        shape: 10,10 260,10 260,310 10,310
        temperature: sensor.lounge_temperature
        humidity: sensor.lounge_humidity
        thermostat: lounge
        lights: [light.lounge_main_light]
        entities: [media_player.lounge_tv]
        openings:
          - { at: [60, 310, 200, 310], name: Window, entity: binary_sensor.lounge_window }
          - { at: [10, 100, 10, 200], name: Side window }    # no sensor: always shown closed
      - name: Hall
        shape: 260,10 410,10 410,310 260,310
        lights: [light.hall_light]
        openings:
          - { at: [300, 310, 370, 310], name: Front door, door: true, entity: binary_sensor.front_door }
```

Rooms take, besides those above:

- `label`: a shorter name for the plan (with `show_names`); `show_name: false` leaves a room unnamed.
- `text_at` (x, y): where its text is centred (default: the middle of its shape); `size` (the temperature's size, in plan units; about a tenth of a 400-wide plan by default); `name_size`. Text that would come close to a wall is shrunk to fit; `text_box` ([x1, y1, x2, y2]) is the area it must fit in, for an L-shaped room.
- `lamp_at`, `flame_at` (x, y): where the light dot and flame go (default: the top corners).
- `average: false`: leave it out of the floor's average and the house's dew point (e.g. a bathroom).
- `compare_dew_point: true`: its sheet says how its dew point compares with the other rooms'.
- `thermostat_note`: a line under the thermostat in its sheet (e.g. "Also heats the kitchen").
- `openings`: `at` is a line on the outline (x1, y1, x2, y2); `door: true` draws it as a door, `fixed: true` as a window that doesn't open.
- `lights` and `entities` are entity ids, or `{entity, name}` (`entities` also take a `note`). Tapping a name opens Home Assistant's more-info.

Sizes (walls, text, icons) scale with the plan's width, so a plan drawn about 400 units wide looks the same as one drawn 4000 wide.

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

## Openings badge

A badge for open windows, or doors, that hides itself when none are open. With one open it shows that one's name; with more, how many. Tapping it opens a list grouped by room, with how long each has been open (in the warning colour after an hour) and the rest folded under "N closed".

```yaml
type: custom:openings-badge
name: Windows                 # also used for the list's title: "1 window open", "2 windows open"
kind: window                  # or: door (icons)
color: '#5bbcf0'              # optional: a theme colour name, a var(...) or #hex
items:
  - entity: binary_sensor.bedroom_window_left
    room: Bedroom
    name: Left window
    label: Bedroom left window    # optional: the badge text when only this one is open (default "room name")
    thermostat: climate.bedroom   # optional: adds "Heating paused" / "Heating pauses in m:ss" to its room
    delay: 2                      # optional: minutes the thermostat waits before pausing
    heating_name: Downstairs      # optional: "Downstairs heating paused" when the thermostat isn't the room's own
```

## Hold button

A tile you press and hold to run something you don't want to happen by accident, such as unlocking a door. While you hold it, the border and "Keep holding…" turn the tile's colour and a ring draws itself round the icon, taking the whole hold. The moment the ring closes, the action runs and, in the same instant, the icon's circle turns solid green with a tick and the tile gives a small pop; it doesn't wait for Home Assistant's reply. If the reply says the action failed, it turns red with the reason. After a few seconds it empties again. Letting go early drains it back and shows the hint, and moving your finger more than a little stops it. In the Home Assistant app the phone gives a light tap when the hold starts and a success (or failure) buzz at the end.

The tile keeps the touch to itself (otherwise iOS cancels a finger held still), so a swipe that starts on it doesn't scroll the page.

```yaml
type: custom:hold-button-card
entity: button.front_door_unlock      # a button, script, scene or lock
name: Front door
icon: mdi:door
hold: 1.5                             # optional: seconds to hold (default 1.5)
fill: ring                            # optional: ring (round the icon, default) or sweep (the tile fills from the left)
curve: [0.97, 0, 0.03, 1]             # optional: the fill's easing, as cubic-bezier control points, or
                                      #   linear, smooth, quick-start or build-up (default: smooth, twice as strong)
effect: 1                             # optional: scales the ring thickness, fill colour and pop (1 = normal)
color: amber                          # optional: a theme colour name, a var(...) or #hex
hint: Hold to unlock                  # optional: shown after a tap that was too short
done: Unlocked                        # optional: "Unlocked just now" after it ran
show_last: false                      # optional: true shows who ran it last ("Michal unlocked 08:41") instead of the hint
verb: unlocked                        # optional: for that line
last: event.front_door_access         # optional: for that line, an event entity with an `actor` attribute (e.g. UniFi Access)
action: lock.unlock                   # optional: the default is button.press, script.turn_on, scene.turn_on or lock.unlock
data: {}                              # optional: extra data for the action
```

At rest the status line shows the hint. With `show_last: true` it shows the most recent of the `last` event (who opened it, from the door system) and the entity's own last press (with the person who pressed it in Home Assistant).

## Chores card

Log who's done which chore. Hearth stores the chores and the log. Every chore has a difficulty score from 1 to 10 from each person, and logging it gives that person the scores added together as points. Nothing is scheduled or assigned: it only records who did what.

```yaml
type: custom:chores-card
page: main                            # main, all or history (one card per page, e.g. a view and two subviews)
people:
  - person: person.michal
    color: '#6fa8ff'                  # optional
    notify: notify.mobile_app_iphone  # optional: told when the other person adds or scores a chore
  - person: person.darya
    color: '#f2a65a'
    notify: notify.mobile_app_darya_s_phone
all_path: /home-dashboard/chores-all          # optional: default is the current path's sibling chores-all
history_path: /home-dashboard/chores-history  # optional: likewise chores-history
groups: [Kitchen, Cleaning, Laundry, Pets, Errands]  # optional: the order of groups
```

- **main:** each person's all-time points and the split, points per week for 8 weeks, a "Log a chore" grid of the chosen person's most-logged chores (with Undo) and a search box over all the chores, the latest entries and who does what in each group over the last 7 days.
- **all:** every chore by group, with a log button per size. Tapping a name shows the scores, lets you change yours, or deletes the chore. Chores waiting for your score are listed at the top, and the search words at the bottom.
- **history:** every entry, by day, with totals by month, a search box and a filter per person. Tapping an entry lets you remove it.

A new chore is scored by whoever adds it; it gets points once everyone has scored it, and each score stays hidden from the others until then. It can be logged before that: those entries get their points once it's scored. Changing a score later doesn't change points already logged.

The search finds every word typed in a chore's name, size or group, at the start of a word first. It forgives a slip (one letter out in a word of 4 letters or more, two in 7 or more, as long as the first letter is right), and uses the **search words**: a list, shared by everyone, where searching for one word also finds chores with another ("dog" finds "Marcy"). Edit it from Search words at the bottom of the all page. It starts with dog → Marcy, cat → Kicia, vacuum → hoovering, dishes → dishwasher, rubbish → bin, trash → bin and food → feeding.

Hearth's people (its Configure button) should be the same as the card's: it adds up the points from their scores.

### Chores actions

Any signed-in user can use these. Where `person` is left out, it's whoever is calling (their login's person).

| Action | Fields |
|---|---|
| `hearth.log_chore` | `chore` (key), `person`, `time` (default now), `id` (for undo; made up if left out). Returns the entry. |
| `hearth.remove_entry` | `id` |
| `hearth.add_chore` | `name`, `size`, `group`, `scores` (e.g. `{michal: 6}`), `key` (made from name and size if left out), `added_by`, `added_at` |
| `hearth.update_chore` | `chore`, `name`, `size`, `group` |
| `hearth.set_score` | `chore`, `person`, `score` (1 to 10) |
| `hearth.delete_chore` | `chore` (one key or a list). Entries already logged stay in the log. |
| `hearth.add_search_word` | `word`, `finds` (one word each, e.g. dog and Marcy) |
| `hearth.remove_search_word` | `word`, `finds` (leave out to remove every one for that word) |

For example, from an NFC tag or an automation:

```yaml
action: hearth.log_chore
data:
  chore: kicia-litter-box
  person: darya
```

Sensors, for each person: **`sensor.chores_<person>_points`** (all-time points, with long-term statistics) and **`sensor.chores_<person>_points_last_7_days`**.

The websocket command `{"type": "hearth/chores/subscribe"}` sends everything straight away and again after every change: `people`, `chores` (`key`, `name`, `size`, `group`, `scores`, `added_by`, `added_at`) and `log` (`id`, `chore`, `label`, `group`, `who`, `points`, `time`, `by`). A log entry keeps the points the chore had when it was logged, or `null` if it wasn't scored by everyone yet (then its current points count).

## Licence

MIT
