"""How a Hearth thermostat decides what to do. No Home Assistant in here, so it can be tested on its own.

A room has a target, some temperature sensors and one or more valves. Each valve keeps a room warm
by itself, from its own thermometer, which sits by the radiator and reads several degrees above the
room. So a valve isn't given the room's target but one worked out from its own reading: above it by more
the colder the room is, and below it once the room is warm enough.

Times are seconds on any clock that only goes forward.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
import math

HEAT = "heat"
OFF = "off"

# The room counts as needing heat from this far below its target, until it reaches the target.
START_BELOW = 0.2
# While it needs heat, a room's valve is set this many degrees above its own reading for each degree the room
# is short: wide open when the room is well short, easing off as it gets close.
HEAT_GAIN = 3.0
# Above its target, a room's valve is turned down by this many degrees for each degree too warm...
CLOSE_GAIN = 8.0
# ...but by no more than this: it's enough to shut the valve, and if Home Assistant then stops,
# the valve is left holding the room near its target rather than far below it.
CLOSE_MAX = 2.0

# A valve's target may be this much past the nearest step before it's worth sending another.
SLACK = 0.2

# Following the valve's own thermometer, send at most one new target in this time, to spare batteries.
FOLLOW_EVERY = 180
# How long a valve may take to show what it was sent, before it's sent again: longer each time.
RETRY_AFTER = (30, 60, 120, 300, 600)
# A target replaced this recently may still be on its way back from the valve, and isn't someone's change.
ECHO_FOR = 60
# After being switched on or off, a valve may first report an old target.
SETTLE = 30
# After someone turns the dial, leave the valve alone for this long, so it doesn't fight their hand.
HANDS_OFF = 10
# With no working sensor, go by the last reading for this long. Then a room goes by its valve alone, and a
# window counts as shut: better to heat than to leave the room cold.
HOLD_READING = 600


@dataclass(frozen=True)
class Valve:
    """What a valve last reported."""

    available: bool = False
    mode: str | None = None
    target: float | None = None
    temperature: float | None = None


@dataclass(frozen=True)
class Command:
    """What a valve should be set to."""

    mode: str
    target: float | None = None

    def __str__(self) -> str:
        return self.mode if self.target is None else f"{self.mode} {self.target:g}"


@dataclass(frozen=True)
class Change:
    """What someone changed at the valve itself. None means that part didn't change."""

    mode: str | None = None
    target: float | None = None


def number(value: object) -> float | None:
    """A finite number, or None."""
    try:
        n = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return n if math.isfinite(n) else None


def average(values: Iterable[float | None]) -> float | None:
    """The mean of the readings there are."""
    there = [v for v in values if v is not None]
    return sum(there) / len(there) if there else None


def needs_heat(before: bool, target: float, room: float) -> bool:
    """Whether the room should be heating. In the small gap below the target, carry on as before."""
    below = round(target - room, 3)
    return below > 0 if before else below >= START_BELOW


def valve_target(
    target: float,
    room: float | None,
    valve: float | None,
    heating: bool,
    step: float,
    low: float,
    high: float,
    now_at: float | None = None,
) -> float:
    """The target to give a valve so that the room reaches the room's target.

    now_at is what the valve is set to now. It's kept if it's about right, so a reading that hovers
    between two steps doesn't send it back and forth.
    """
    if room is None or valve is None:
        wanted = target
        steps = round(wanted / step)
    else:
        wanted = target + (valve - room)
        if heating and room < target:
            wanted = valve + (target - room) * HEAT_GAIN
        if room > target:
            wanted -= min((room - target) * CLOSE_GAIN, CLOSE_MAX)
        if now_at is not None and low <= now_at <= high:
            ahead = now_at - wanted if heating else wanted - now_at
            works = now_at > valve if heating else now_at <= valve
            if works and -SLACK <= ahead <= step + SLACK:
                return now_at
        # Round the way that helps: up while heating, so the valve stays open; down otherwise.
        tidy = round(wanted / step, 6)
        steps = math.ceil(tidy) if heating else math.floor(tidy)
    return min(max(round(steps * step, 2), low), high)


@dataclass
class WindowPause:
    """Pauses the heating once a window has been open for a while."""

    open_delay: float = 0
    close_delay: float = 0
    paused: bool = False
    _since: float | None = None
    _lost: float | None = None

    def update(self, is_open: bool | None, now: float) -> bool:
        """Take the latest reading (None: the sensors can't say); True while the heating should be paused."""
        if is_open is None:
            if self._lost is None:
                self._lost = now
            if now - self._lost <= HOLD_READING:
                return self.paused
            is_open = False
        else:
            self._lost = None
        if is_open == self.paused:
            self._since = None
            return self.paused
        if self._since is None:
            self._since = now
        if now - self._since >= (self.open_delay if is_open else self.close_delay):
            self.paused = is_open
            self._since = None
        return self.paused


@dataclass
class RoomReading:
    """The room's temperature, from all its sensors that work."""

    value: float | None = None
    _at: float | None = None

    def update(self, readings: Iterable[float | None], now: float) -> float | None:
        fresh = average(readings)
        if fresh is not None:
            self.value, self._at = fresh, now
        elif self._at is None:
            self._at = now  # nothing yet: give the sensors the same time to appear
        elif now - self._at > HOLD_READING:
            self.value = None
        return self.value

    def waiting(self, now: float) -> bool:
        """No reading yet, but it's too early to give up on the sensors."""
        return self.value is None and (self._at is None or now - self._at <= HOLD_READING)


@dataclass
class ValveLink:
    """Keeps one valve at what it should be, and notices when someone changes it by hand."""

    step: float = 0.5
    sent: Command | None = None
    heat_target: float | None = None  # the target it last showed while on
    urgent: bool = False  # the room's target changed: send the next command without waiting
    _sent_at: float = -math.inf
    _mode_at: float = -math.inf
    _tries: int = 0
    _hands_off_until: float = -math.inf
    _recent: list[tuple[float, float]] = field(default_factory=list)  # (target, when it was replaced)

    def hurry(self) -> None:
        """Someone or something asked for a change elsewhere: send it at once."""
        self.urgent = True
        self._hands_off_until = -math.inf

    def _same(self, a: float | None, b: float | None) -> bool:
        return a is not None and b is not None and abs(a - b) < self.step / 2

    def shows(self, valve: Valve, command: Command) -> bool:
        """Whether the valve already is as commanded."""
        if valve.mode != command.mode:
            return False
        return command.target is None or self._same(valve.target, command.target)

    def report(self, old: Valve, new: Valve, now: float) -> Change | None:
        """The valve reported something. Returns what a person changed, if they did."""
        change = self._judge(old, new, now)
        if new.available and new.mode == HEAT and new.target is not None:
            self.heat_target = new.target
        if change:
            # What it was sent no longer holds. Wait for their hand to leave the dial, then send afresh.
            self._replaced(now)
            self.sent = None
            self._hands_off_until = now + HANDS_OFF
        return change

    def _judge(self, old: Valve, new: Valve, now: float) -> Change | None:
        # Coming back after being out of reach says nothing about who changed what.
        if not old.available or not new.available:
            return None
        turning = now < self._hands_off_until
        if self.sent is None and not turning:
            return None
        if new.mode != old.mode:
            if new.mode not in (HEAT, OFF):
                return None
            if self.sent and new.mode == self.sent.mode:
                return None
            if self.sent and now - self._mode_at < SETTLE:
                return None  # an earlier switch still arriving
            if new.mode == OFF:
                return Change(mode=OFF)
            # Switched on at the valve. An unchanged target is just what it remembered from before.
            fresh = new.target is not None and not self._same(new.target, self.heat_target)
            return Change(mode=HEAT, target=new.target if fresh else None)
        if new.mode != HEAT or new.target is None or self._same(new.target, old.target):
            return None
        if self._is_echo(new.target, now) or now - self._mode_at < SETTLE:
            return None
        return Change(target=new.target)

    def _is_echo(self, target: float, now: float) -> bool:
        if self.sent and self._same(target, self.sent.target):
            return True
        return any(self._same(target, t) and now - at <= ECHO_FOR for t, at in self._recent)

    def _replaced(self, now: float) -> None:
        self._recent = [(t, at) for t, at in self._recent if now - at <= ECHO_FOR]
        if self.sent and self.sent.target is not None:
            self._recent.append((self.sent.target, now))

    def _settle_for(self, command: Command, now: float) -> None:
        """The valve is fine as it is: any change from here is someone's."""
        if self.sent != command:
            self._replaced(now)  # what was sent may still arrive
            if self.sent and self.sent.mode != command.mode:
                self._mode_at = now
            self.sent = command
        self._tries = 0

    def _shut_enough(self, valve: Valve, wanted: Command) -> bool:
        """Whether the valve is shut anyway, at a target not far below the right one."""
        if None in (valve.target, valve.temperature, wanted.target) or valve.mode != HEAT:
            return False
        return valve.target <= valve.temperature - self.step and wanted.target - valve.target <= 2 * self.step

    def next(self, valve: Valve, wanted: Command, now: float, shut: bool = False) -> Command | None:
        """What to send now, if anything. shut: the room is warm enough, so all it needs is a shut valve."""
        if not valve.available or now < self._hands_off_until:
            return None
        if self.shows(valve, wanted):
            self._settle_for(wanted, now)
            self.urgent = False
            return None
        if shut and not self.urgent and self._shut_enough(valve, wanted):
            self._settle_for(Command(HEAT, valve.target), now)
            return None
        if self.sent == wanted:
            wait = RETRY_AFTER[min(self._tries, len(RETRY_AFTER) - 1)]
            if now - self._sent_at < wait:
                return None
            self._tries += 1
        else:
            following = self.sent is not None and self.sent.mode == wanted.mode and not self.urgent
            if following and now - self._sent_at < FOLLOW_EVERY:
                return None
            self._tries = 0
        if valve.mode != wanted.mode or (self.sent and self.sent.mode != wanted.mode):
            self._mode_at = now
        if self.sent != wanted:
            self._replaced(now)
        self.sent = wanted
        self.urgent = False
        self._sent_at = now
        return wanted
