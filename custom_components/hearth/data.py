"""The chores and the log of who did them, for the Chores card.

Everything lives in one file in Home Assistant's .storage folder, so it is kept
for good and included in backups:

  chores  one record per chore (a chore in sizes is one record per size)
          {key, name, size, group, scores: {person: 1-10}, added_by, added_at}
  log     one record per time a chore was done
          {id, chore, label, group, who, points, time, by}
          plus logged_at, when it was first logged, if its time was changed afterwards
  words   search words: searching for "word" also finds chores with "finds"
          {word, finds}, e.g. dog -> Marcy

A chore's points are the sum of every person's score, once all of them have
scored it. A log entry keeps the points the chore had when it was logged, or
null if it wasn't fully scored yet. When the chore gets its last score, those
entries are given the points it has then, so a later change of score doesn't
change them.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timedelta
import secrets
from typing import Any

from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util, slugify

from .const import DEFAULT_GROUP, DEFAULT_WORDS, STORAGE_KEY, STORAGE_VERSION


def chore_label(chore: dict[str, Any]) -> str:
    """Name with the size in brackets, e.g. "Hoovering (small)"."""
    return f"{chore['name']} ({chore['size']})" if chore.get("size") else chore["name"]


def person_for_user(hass: HomeAssistant, user_id: str | None) -> str | None:
    """The person key (object id of person.x) linked to a Home Assistant user."""
    if not user_id:
        return None
    for state in hass.states.async_all("person"):
        if state.attributes.get("user_id") == user_id:
            return state.object_id
    return None


class ChoresData:
    """The chores, the log, and the people who share them."""

    def __init__(self, hass: HomeAssistant, people: list[str]) -> None:
        self.hass = hass
        self.people = people
        self.chores: dict[str, dict[str, Any]] = {}
        self.log: list[dict[str, Any]] = []
        self.words: list[dict[str, str]] = []
        self._store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self._listeners: list[Callable[[], None]] = []

    async def async_load(self) -> None:
        data = await self._store.async_load() or {}
        self.chores = {c["key"]: c for c in data.get("chores", [])}
        self.log = list(data.get("log", []))
        # Starter search words the first time; after that, whatever was kept (even none).
        if "words" in data:
            self.words = [w for w in data["words"] if w.get("word") and w.get("finds")]
        else:
            self.words = [{"word": w, "finds": f} for w, f in DEFAULT_WORDS]

    async def async_save_now(self) -> None:
        await self._store.async_save(self._to_store())

    def _to_store(self) -> dict[str, Any]:
        return {"chores": list(self.chores.values()), "log": self.log, "words": self.words}

    @callback
    def async_listen(self, listener: Callable[[], None]) -> Callable[[], None]:
        self._listeners.append(listener)

        @callback
        def remove() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return remove

    @callback
    def _changed(self) -> None:
        self._store.async_delay_save(self._to_store, 1)
        for listener in list(self._listeners):
            listener()

    @callback
    def snapshot(self) -> dict[str, Any]:
        return {"people": self.people, "chores": list(self.chores.values()), "log": self.log, "words": self.words}

    # ---- reading -------------------------------------------------------------

    def chore_points(self, chore: dict[str, Any]) -> int | None:
        scores = [chore.get("scores", {}).get(p) for p in self.people]
        if not self.people or not all(isinstance(s, (int, float)) and s > 0 for s in scores):
            return None
        return int(sum(scores))

    def entry_points(self, entry: dict[str, Any]) -> int:
        if entry.get("points") is not None:
            return int(entry["points"])
        chore = self.chores.get(entry.get("chore"))
        return (self.chore_points(chore) if chore else None) or 0

    def points_for(self, person: str, since: datetime | None = None) -> int:
        total = 0
        for entry in self.log:
            if entry.get("who") != person:
                continue
            if since is not None:
                when = dt_util.parse_datetime(entry.get("time", ""))
                if when is None or when < since:
                    continue
            total += self.entry_points(entry)
        return total

    def count_for(self, person: str) -> int:
        return sum(1 for e in self.log if e.get("who") == person)

    # ---- checks --------------------------------------------------------------

    def _chore(self, key: str) -> dict[str, Any]:
        chore = self.chores.get(key)
        if chore is None:
            raise ServiceValidationError(f"There's no chore with the key {key!r}")
        return chore

    def _person(self, person: str | None) -> str:
        if person and person.startswith("person."):
            person = person.split(".", 1)[1]
        if person not in self.people:
            raise ServiceValidationError(
                f"{person!r} isn't one of the people sharing the chores ({', '.join(self.people)})"
            )
        return person

    # ---- changes -------------------------------------------------------------

    @callback
    def add_chore(
        self,
        name: str,
        size: str = "",
        group: str = DEFAULT_GROUP,
        scores: dict[str, int] | None = None,
        key: str | None = None,
        added_by: str | None = None,
        added_at: datetime | None = None,
    ) -> dict[str, Any]:
        name = " ".join(name.split())
        size = " ".join((size or "").split())
        if not name:
            raise ServiceValidationError("A chore needs a name")
        label = chore_label({"name": name, "size": size}).lower()
        if any(chore_label(c).lower() == label for c in self.chores.values()):
            raise ServiceValidationError(f"There's already a chore called {chore_label({'name': name, 'size': size})}")
        if key:
            key = slugify(key).replace("_", "-")
            if key in self.chores:
                raise ServiceValidationError(f"The key {key!r} is already used")
        else:
            base = slugify(f"{name} {size}").replace("_", "-") or "chore"
            key, n = base, 2
            while key in self.chores:
                key, n = f"{base}-{n}", n + 1
        chore = {
            "key": key,
            "name": name,
            "size": size,
            "group": " ".join((group or "").split()) or DEFAULT_GROUP,
            "scores": {self._person(p): int(s) for p, s in (scores or {}).items()},
            "added_by": added_by,
            "added_at": (added_at or dt_util.utcnow()).isoformat(),
        }
        self.chores[key] = chore
        self._changed()
        return chore

    @callback
    def update_chore(self, key: str, name: str | None = None, size: str | None = None, group: str | None = None) -> dict[str, Any]:
        chore = self._chore(key)
        new = {**chore}
        if name is not None:
            new["name"] = " ".join(name.split()) or chore["name"]
        if size is not None:
            new["size"] = " ".join(size.split())
        if group is not None:
            new["group"] = " ".join(group.split()) or DEFAULT_GROUP
        label = chore_label(new).lower()
        if any(k != key and chore_label(c).lower() == label for k, c in self.chores.items()):
            raise ServiceValidationError(f"There's already a chore called {chore_label(new)}")
        self.chores[key] = new
        self._changed()
        return new

    @callback
    def set_score(self, key: str, person: str, score: int | None) -> dict[str, Any]:
        chore = self._chore(key)
        person = self._person(person)
        scores = dict(chore.get("scores", {}))
        if score is None:
            scores.pop(person, None)
        else:
            scores[person] = int(score)
        self.chores[key] = new = {**chore, "scores": scores}
        # Entries logged while it was waiting for scores keep the points it gets now.
        points = self.chore_points(new)
        if points is not None:
            for i, entry in enumerate(self.log):
                if entry.get("chore") == key and entry.get("points") is None:
                    self.log[i] = {**entry, "points": points}
        self._changed()
        return new

    @callback
    def delete_chores(self, keys: list[str]) -> None:
        for key in keys:
            self._chore(key)
        for key in keys:
            self.chores.pop(key, None)
        self._changed()

    @callback
    def log_chore(
        self,
        key: str,
        who: str,
        by: str | None = None,
        when: datetime | None = None,
        entry_id: str | None = None,
    ) -> dict[str, Any]:
        chore = self._chore(key)
        who = self._person(who)
        if entry_id and any(e["id"] == entry_id for e in self.log):
            raise ServiceValidationError(f"There's already an entry with the id {entry_id!r}")
        when = when or dt_util.utcnow()
        if when.tzinfo is None:
            when = when.replace(tzinfo=dt_util.get_default_time_zone())
        if when > dt_util.utcnow() + timedelta(minutes=5):
            raise ServiceValidationError("A chore can't be logged in the future")
        entry = {
            "id": entry_id or secrets.token_hex(5),
            "chore": key,
            "label": chore_label(chore),
            "group": chore["group"],
            "who": who,
            "points": self.chore_points(chore),
            "time": dt_util.as_utc(when).isoformat(),
            "by": by,
        }
        self.log.append(entry)
        self._changed()
        return entry

    @callback
    def set_entry_time(self, entry_id: str, when: datetime) -> dict[str, Any]:
        """Move an entry to the time the chore was really done. Its points stay as they are."""
        if when.tzinfo is None:
            when = when.replace(tzinfo=dt_util.get_default_time_zone())
        if when > dt_util.utcnow() + timedelta(minutes=5):
            raise ServiceValidationError("A chore can't be logged in the future")
        for i, entry in enumerate(self.log):
            if entry["id"] != entry_id:
                continue
            new = {**entry, "time": dt_util.as_utc(when).isoformat()}
            # Keep when it was first logged, so a back-dated entry can say so; moved back, it's plain again.
            first = entry.get("logged_at") or entry["time"]
            first_dt = dt_util.parse_datetime(first)
            if first_dt is not None and abs((first_dt - dt_util.as_utc(when)).total_seconds()) < 60:
                new.pop("logged_at", None)
            else:
                new["logged_at"] = first
            self.log[i] = new
            self._changed()
            return new
        raise ServiceValidationError(f"There's no entry with the id {entry_id!r}")

    @callback
    def remove_entry(self, entry_id: str) -> None:
        for i, entry in enumerate(self.log):
            if entry["id"] == entry_id:
                del self.log[i]
                self._changed()
                return
        raise ServiceValidationError(f"There's no entry with the id {entry_id!r}")

    # ---- search words --------------------------------------------------------

    @staticmethod
    def _one_word(value: str, what: str) -> str:
        value = " ".join((value or "").split())
        if not value:
            raise ServiceValidationError(f"The {what} can't be empty")
        if " " in value:
            raise ServiceValidationError(f"The {what} has to be one word: {value!r}")
        if len(value) > 30:
            raise ServiceValidationError(f"The {what} is too long (30 letters at most)")
        return value

    @callback
    def add_search_word(self, word: str, finds: str) -> dict[str, str]:
        word = self._one_word(word, "search word")
        finds = self._one_word(finds, "word it finds")
        if word.lower() == finds.lower():
            raise ServiceValidationError("A search word can't find itself")
        if any(w["word"].lower() == word.lower() and w["finds"].lower() == finds.lower() for w in self.words):
            raise ServiceValidationError(f"{word} already finds {finds}")
        item = {"word": word, "finds": finds}
        self.words = [*self.words, item]
        self._changed()
        return item

    @callback
    def remove_search_word(self, word: str, finds: str | None = None) -> None:
        word = word.strip().lower()
        keep = [
            w
            for w in self.words
            if not (w["word"].lower() == word and (finds is None or w["finds"].lower() == finds.strip().lower()))
        ]
        if len(keep) == len(self.words):
            raise ServiceValidationError(f"There's no search word {word!r}" + (f" for {finds!r}" if finds else ""))
        self.words = keep
        self._changed()
