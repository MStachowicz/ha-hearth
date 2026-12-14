"""Tests for the thermostat logic (custom_components/hearth/heating.py): hand-picked cases, then thousands
of simulated rooms. Needs only Python; with none installed, use the test Home Assistant's (see README.md).

    python test-heating.py [days]        how many simulated days, 600 unless said
    python test-heating.py 1 <seed>      every message of one of them
"""

import importlib.util
import pathlib
import random
import sys

HERE = pathlib.Path(__file__).resolve().parent
FILE = next(
    p
    for p in (HERE.parent / "custom_components/hearth/heating.py", pathlib.Path("/config/custom_components/hearth/heating.py"))
    if p.exists()
)
spec = importlib.util.spec_from_file_location("heating", FILE)
h = importlib.util.module_from_spec(spec)
sys.modules["heating"] = h
spec.loader.exec_module(h)
V, C, Ch = h.Valve, h.Command, h.Change
fails = passes = 0


def ok(cond, msg):
    global fails, passes
    if cond:
        passes += 1
    else:
        fails += 1
        if fails < 40:
            print("FAIL", msg)


def vt(target, room, valve, heating, step=0.5, low=5, high=25):
    return h.valve_target(target, room, valve, heating, step, low, high)


# --- the target given to a valve ---
ok(vt(19, 18.2, 18.6, True) == 21, "0.8 short: 2.4 above the valve's 18.6")
ok([vt(20, r, 20, True) for r in (18, 19, 19.5, 19.8, 19.9)] == [25, 23, 21.5, 21, 20.5], "eases off as the room gets close")
ok(vt(19, 19.4, 25.2, False) == 22.5, "too warm: 24.8 less 2, rounded down")
ok(vt(19, 19.0, 20.0, False) == 20, "exactly there: just the shift")
ok(vt(22, 12.8, 13.1, True) == 25, "cold room: all the way")
ok(vt(22, 21, 25.2, True) == 25, "never above the limit")
ok(vt(5, 22, 22, False) == 5, "never below the limit")
ok(vt(20, None, 22, True) == 20 and vt(20, 19, None, True) == 20, "a reading missing: the target itself")
ok(h.average([20, None, 21]) == 20.5 and h.average([None]) is None and h.average([]) is None, "average")
ok([h.number(x) for x in ("21.5", "unavailable", None, "nan", "inf", 3)] == [21.5, None, None, None, None, 3.0], "number")
ok(h.needs_heat(False, 19, 18.8) and not h.needs_heat(False, 19, 18.9) and h.needs_heat(True, 19, 18.9), "gap below the target")
ok(not h.needs_heat(True, 19, 19) and not h.needs_heat(False, 19, 19), "stops at the target")

for _ in range(20000):
    t, room, valve = random.randrange(10, 51) / 2, random.uniform(5, 30), random.uniform(5, 35)
    on = h.needs_heat(random.random() < 0.5, t, room)
    s = h.valve_target(t, room, valve, on, 0.5, 5, 25, random.choice([None, random.randrange(10, 51) / 2]))
    ok(5 <= s <= 25 and s * 2 == int(s * 2), f"in range and on the step: {s}")
    if on and s < 25:
        ok(s >= valve - 1e-9, f"heating keeps the valve open: target {t} room {room} valve {valve} -> {s}")
    if not on and room >= t and s > 5:
        ok(s <= valve + 1e-9, f"not heating shuts it: target {t} room {room} valve {valve} -> {s}")

# --- windows ---
w = h.WindowPause(120, 0)
ok(not w.update(True, 0) and not w.update(True, 119) and w.update(True, 120), "pauses after 2 minutes")
ok(not w.update(False, 130), "and goes on as soon as it's shut")
w = h.WindowPause(120, 60)
w.update(True, 0); w.update(False, 60); w.update(True, 70)
ok(not w.update(True, 180) and w.update(True, 190), "shut in between: the wait starts again")
ok(w.update(False, 200) and w.update(False, 259) and not w.update(False, 260), "waits after closing too")
w = h.WindowPause(900, 0, paused=True)
ok(w.update(None, 0) and w.update(None, 60) and w.update(True, 61), "a restart with the window open: still paused, no new wait")
ok(w.update(None, 100) and w.update(None, 700) and not w.update(None, 701), "a sensor that stays away counts as shut")
w = h.WindowPause(120, 0)
ok(not w.update(None, 0) and not w.update(None, 5000), "and never starts a pause")
ok(h.WindowPause(0, 0).update(True, 5), "no delay: at once")

# --- sensors ---
r = h.RoomReading()
ok(r.update([None, None], 0) is None and r.waiting(0) and r.waiting(600) and not r.waiting(601), "waits for sensors at the start")
ok(r.update([20, 22], 700) == 21 and r.update([None, 22], 710) == 22, "average of those that work")
ok(r.update([None, None], 1300) == 22 and r.update([None, None], 1311) is None and not r.waiting(1311), "holds the last reading 10 minutes")
ok(r.update([19], 1400) == 19, "and recovers")

# --- sending, and telling a person from an echo ---
def link(sent=C("heat", 20), at=0):
    k = h.ValveLink()
    k.next(V(True, "heat", 15, 18), sent, at)
    return k

k = h.ValveLink()
ok(k.next(V(False), C("heat", 20), 0) is None, "nothing while out of reach")
ok(k.next(V(True, "heat", 15), C("heat", 20), 1) == C("heat", 20), "then sends")
ok(k.next(V(True, "heat", 15), C("heat", 20), 20) is None and k.next(V(True, "heat", 15), C("heat", 20), 31), "again after 30 s")
ok(k.next(V(True, "heat", 15), C("heat", 20), 80) is None and k.next(V(True, "heat", 15), C("heat", 20), 92), "then after 60 s")
ok(k.next(V(True, "heat", 20), C("heat", 20.5), 100) is None, "following the valve waits")
ok(k.next(V(True, "heat", 20), C("heat", 20.5), 273) == C("heat", 20.5), "3 minutes")
k.urgent = True
ok(k.next(V(True, "heat", 20.5), C("heat", 23), 216) == C("heat", 23) and not k.urgent, "a new room target doesn't wait")
ok(k.next(V(True, "heat", 23), C("off"), 217) == C("off"), "nor does off")

k = link()
ok(k.report(V(True, "heat", 15), V(True, "heat", 20), 1) is None, "echo")
ok(k.report(V(True, "heat", 20), V(True, "heat", 23), 60) == Ch(target=23), "someone turned it")
ok(k.next(V(True, "heat", 23), C("heat", 23.5), 65) is None, "hands off")
ok(k.report(V(True, "heat", 23), V(True, "heat", 24), 66) == Ch(target=24), "still turning")
ok(k.next(V(True, "heat", 24), C("heat", 24.5), 75) is None and k.next(V(True, "heat", 24), C("heat", 24.5), 77), "then sends")

k = link()
k.next(V(True, "heat", 20), C("heat", 21), 200)
ok(k.report(V(True, "heat", 15), V(True, "heat", 20), 201) is None, "a late echo of the one before")
k = link()
k.next(V(True, "heat", 20), C("heat", 18), 200, shut=True)
ok(k.sent == C("heat", 18), "the room is warm enough, but the valve's thermometer is missing: send it")
k = link()
ok(k.report(V(True, "heat", 20, 23), V(True, "heat", 16, 23), 60) == Ch(target=16), "turned down")
ok(k.next(V(True, "heat", 16, 23), C("heat", 16.5), 80, shut=True) is None, "which shuts it, so it's left alone")
ok(k.report(V(True, "heat", 16, 22), V(True, "heat", 21, 22), 900) == Ch(target=21), "turned up again later")
k = link(C("heat", 22))
ok(k.next(V(True, "heat", 22, 22.5), C("heat", 20), 200, shut=True) is None, "already shut: leave it")
ok(k.next(V(True, "heat", 22, 22.4), C("heat", 20), 201, shut=True) == C("heat", 20), "no longer shut: lower it")
k = link(C("heat", 22))
ok(k.next(V(True, "heat", 22, 25), C("heat", 23.5), 200, shut=True) == C("heat", 23.5), "shut but much too low: raise it")
k = link()
k.report(V(True, "heat", 20), V(True, "heat", 23), 60)
k.next(V(True, "heat", 23), C("heat", 25), 71)
ok(k.report(V(True, "heat", 25), V(True, "off"), 75) == Ch(mode="off"), "turned, then switched off a moment later")
k = link()
k.report(V(True, "heat", 20), V(True, "heat", 23), 60)
k.hurry()
ok(k.next(V(True, "heat", 23), C("heat", 19), 62) == C("heat", 19), "turned, then changed in the app: at once")
k = link()
k.next(V(True, "heat", 20), C("off"), 200)
k.next(V(True, "heat", 20), C("heat", 20), 210)
ok(k.report(V(True, "heat", 20), V(True, "off"), 225) is None, "a window shut again while 'off' was on its way")
ok(k.next(V(True, "off"), C("heat", 20), 231) == C("heat", 20), "so it's switched back on")
k = link()
k.next(V(True, "heat", 20), C("heat", 20.5), 200)
k.next(V(True, "heat", 20), C("heat", 20), 205)
ok(k.report(V(True, "heat", 20), V(True, "heat", 20.5), 210) is None, "changed its mind before the valve had answered")
k = link()
ok(k.report(V(True, "heat", 20), V(True, "off"), 60) == Ch(mode="off"), "switched off at the valve")
k = link()
ok(k.report(V(True, "heat", 20), V(False), 60) is None and k.report(V(False), V(True, "heat", 8), 90) is None, "dropping off and back isn't a person")
ok(k.next(V(True, "heat", 8), C("heat", 20), 91) == C("heat", 20), "and it's put right")

# Switched on by Hearth, and the Tado first shows a target from before (14 Dec 2026: 18.5, taken for the dial).
k = h.ValveLink()
k.next(V(True, "heat", 18.5), C("off"), 0)
k.report(V(True, "heat", 18.5), V(True, "off"), 1)
k.next(V(True, "off"), C("heat", 22.5), 1000)
ok(k.report(V(True, "off"), V(True, "heat", 18.5), 1000.02) is None, "an old target on switching on")
ok(k.report(V(True, "heat", 18.5), V(True, "heat", 22.5), 1000.05) is None, "then the right one")
k = h.ValveLink()
k.report(V(True, "heat", 19), V(True, "heat", 18.5), -5)
k.next(V(True, "heat", 18.5), C("off"), 0)
ok(k.report(V(True, "off"), V(True, "heat", 18.5), 500) == Ch(mode="heat"), "switched on by hand, with its old target: just on")
k.next(V(True, "heat", 18.5), C("off"), 600)
ok(k.report(V(True, "off"), V(True, "heat", 21), 700) == Ch(mode="heat", target=21), "switched on by hand to a new target")


# --- whole rooms, simulated ---
def simulate(seed, minutes=24 * 60, say=lambda *a: None):
    """A room, a radiator and a valve with its own thermostat, over a radio that loses and delays messages."""
    rnd = random.Random(seed)
    outside = rnd.uniform(-4, 12)
    room = air = rnd.uniform(12, 20)
    loss, gain, rad = rnd.uniform(0.0008, 0.003), rnd.uniform(0.0012, 0.003), room
    near = rnd.uniform(0.1, 0.35)  # how much of the radiator's warmth the valve feels
    lossy, kind = rnd.choice([0, 0, 0.1, 0.4]), rnd.choice(["steady", "people", "windows", "dropouts"])
    target, mode = 19.0, "heat"
    real = {"mode": "off", "target": 18.5, "avail": True}  # the valve itself
    seen = V(True, "off", None, room)
    wires = []  # (arrives, what)
    k, reading, win = h.ValveLink(), h.RoomReading(), h.WindowPause(120, 0)
    on = False
    sends = taken = wrong = 0
    expect = None
    is_open = False
    late = []
    dt = 10
    for i in range(minutes * 6):
        now = i * dt
        if i % 6 == 0 and kind == "people" and rnd.random() < 0.004 and real["mode"] == "heat" and not expect and real["avail"]:
            new = rnd.randrange(30, 49) / 2
            if abs(new - real["target"]) >= 0.5 and not k._is_echo(new, now) and now - k._mode_at > 60 and not [w for w in wires]:
                real["target"] = new
                expect = (now, new)
        if i % 6 == 0 and kind == "people" and rnd.random() < 0.004 and not expect:
            target, k.urgent = rnd.randrange(34, 45) / 2, True
        if i % 360 == 0 and kind == "people" and rnd.random() < 0.2 and not expect:
            mode, k.urgent = ("off" if mode == "heat" else "heat"), True
        if kind == "windows" and rnd.random() < 0.0008:
            is_open = not is_open
        if kind == "dropouts" and rnd.random() < 0.001:
            real["avail"] = not real["avail"]
        # the radio
        for at, cmd in [w for w in wires if w[0] <= now]:
            if real["avail"] and not (expect and expect[0] >= at - 20):
                stale = real["mode"] == "off" and cmd.mode == "heat"
                real["mode"] = cmd.mode
                if stale and rnd.random() < 0.5:
                    mid = V(True, "heat", real["target"], round(rad * near + air * (1 - near), 1))
                    if k.report(seen, mid, now):
                        wrong += 1
                    seen = mid
                if cmd.target is not None:
                    real["target"] = cmd.target
        wires = [w for w in wires if w[0] > now]
        felt = round(rad * near + air * (1 - near), 1)
        fresh = V(real["avail"], real["mode"], real["target"] if real["mode"] == "heat" else None, felt) if real["avail"] else V(False)
        if fresh != seen:
            sent = k.sent
            ch = k.report(seen, fresh, now)
            if fresh.target != seen.target or fresh.mode != seen.mode:
                say(now, "valve", seen, "->", fresh, "last sent", sent, "read as", ch, "expecting", expect)
            if ch:
                if expect and ch.target == expect[1]:
                    target, expect = ch.target, None
                    taken += 1
                else:
                    wrong += 1
                    target = ch.target or target
                    mode = ch.mode or mode
            seen = fresh
        # the thermostat
        value = reading.update([round(air, 1)], now)
        paused = win.update(is_open, now)
        on = mode == "heat" and not paused and h.needs_heat(on, target, value)
        want = C("off") if mode == "off" or paused else C("heat", h.valve_target(target, value, seen.temperature, on, 0.5, 5, 25, seen.target))
        cmd = k.next(seen, want, now, shut=not on)
        if cmd:
            say(now, "send", cmd, "room", round(air, 2), "target", target, "on", on, "valve", seen)
            sends += 1
            if rnd.random() >= lossy:
                wires.append((now + rnd.choice([0, 10, 20]), cmd))
        # the physics: the valve opens in proportion over 1 degree
        opening = max(0.0, min(1.0, real["target"] - felt)) if real["mode"] == "heat" else 0
        rad += (opening * (60 - rad) * 0.02 - (rad - air) * 0.01) * dt / 10 * 0.5
        air += ((rad - air) * gain - (air - outside) * (loss * (4 if is_open else 1))) * dt / 60
        if i > 6 * 60 * 8:
            late.append((air, target, mode, paused, real["avail"]))
    return dict(kind=kind, wrong=wrong, taken=taken, missed=1 if expect and now - expect[0] > 60 else 0, sends=sends, late=late, outside=outside, lossy=lossy)


if len(sys.argv) > 2:
    simulate(int(sys.argv[2]), say=print)  # every message of one simulated room
    sys.exit()
N = int(sys.argv[1]) if len(sys.argv) > 1 else 600
stats = {}
for seed in range(N):
    s = simulate(seed)
    ok(s["wrong"] == 0, f"seed {seed} ({s['kind']}, loses {s['lossy']}): took its own message for a person {s['wrong']} times")
    ok(not s["missed"], f"seed {seed}: missed someone turning the dial")
    ok(s["sends"] <= 24 * 3600 / h.FOLLOW_EVERY, f"seed {seed} ({s['kind']}): {s['sends']} messages in a day")
    if s["kind"] == "steady":
        err = [a - t for a, t, *_ in s["late"]]
        stats.setdefault("over", []).append(max(err))
        stats.setdefault("under", []).append(min(err))
    stats.setdefault("sends", []).append(s["sends"])
    stats["taken"] = stats.get("taken", 0) + s["taken"]

q = lambda xs, p: sorted(xs)[min(len(xs) - 1, int(len(xs) * p))]
ok(q(stats["sends"], 0.95) < 250, f"messages a day, 95%: {q(stats['sends'], .95)}")
ok(q(stats["over"], 0.95) < 0.5, f"steady rooms overshoot, 95%: {q(stats['over'], .95):.2f}")
print(f"{N} simulated days. Dial turns noticed: {stats['taken']}. Messages a day: median {q(stats['sends'], .5)}, most {max(stats['sends'])}")
print(f"Steady rooms after 8 h: warmest above target median {q(stats['over'], .5):.2f}, 95% {q(stats['over'], .95):.2f}; coldest below median {q(stats['under'], .5):.2f}, 5% {q(stats['under'], .05):.2f}")
print(f"{passes} passed, {fails} failed")
sys.exit(1 if fails else 0)
