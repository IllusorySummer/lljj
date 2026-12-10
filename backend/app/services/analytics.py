from __future__ import annotations

import json
import logging
from collections import Counter
from datetime import date, datetime, timedelta
from typing import Any, Iterable

from app.models.analytics import (
    EVENT_COPY,
    EVENT_VIEW,
    PAGE_INTRO,
    PAGE_SONGLIST,
    TOP_LIMIT,
    AnalyticsStats,
    EventIn,
    PageStats,
    Range,
    TopSong,
)
from app.models.song import Song
from app.services.songs import _all
from app.storage import paths
from app.storage.jsonstore import append_jsonl
from app.util import now, now_iso, parse_iso

logger = logging.getLogger(__name__)

_PAGES = (PAGE_SONGLIST, PAGE_INTRO)

_WINDOW_DAYS: dict[str, int] = {"today": 1, "7d": 7, "30d": 30}


def _local_now() -> datetime:
    return datetime.now().astimezone()

def _start_of_local_day(day: date) -> datetime:
    return datetime.combine(day, datetime.min.time(), tzinfo=_local_now().tzinfo)

def window(range: Range) -> tuple[datetime, datetime]:
    moment = _local_now()
    if range == "all":
        return _start_of_local_day(date(1970, 1, 1)), moment
    days = _WINDOW_DAYS[range]
    return _start_of_local_day(moment.date() - timedelta(days=days - 1)), moment

def _month_files(start: datetime, end: datetime) -> list[Any]:
    directory = paths.analytics_dir()
    if not directory.is_dir():
        return []
    months: set[str] = set()
    cursor = start.replace(day=1)
    last = end.replace(day=1)
    while cursor <= last:
        months.add(cursor.strftime("%Y-%m"))
        cursor = (cursor.replace(day=28) + timedelta(days=4)).replace(day=1)
    return sorted(p for p in directory.glob("events-*.jsonl") if p.stem[7:] in months)

def record(payload: EventIn, *, ip: str, user_agent: str = "") -> None:
    event: dict[str, Any] = {
        "at": now_iso(),
        "kind": payload.kind,
        "ip": ip,
    }
    if payload.kind == EVENT_VIEW:
        event["page"] = payload.page
    else:
        event["source"] = payload.source or "manual"
        event["song_id"] = payload.song_id or ""
        event["song_name"] = payload.song_name or ""
    if user_agent:
        event["ua"] = user_agent[:180]

    append_jsonl(paths.analytics_dir() / f"events-{now().strftime('%Y-%m')}.jsonl", event)

def read_events(start: datetime, end: datetime) -> list[dict]:
    events: list[dict] = []
    start_utc = start.astimezone(start.tzinfo)
    end_utc = end.astimezone(end.tzinfo)

    for path in _month_files(start, end):
        try:
            with open(path, encoding="utf-8") as handle:
                for line in handle:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        event = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    stamp = event.get("at")
                    if not isinstance(stamp, str):
                        continue
                    try:
                        moment = parse_iso(stamp)
                    except (ValueError, TypeError):
                        continue
                    if start_utc <= moment <= end_utc:
                        events.append(event)
        except OSError as exc:
            logger.warning("读取统计文件 %s 失败：%s", path.name, exc)
    return events

def _songs_by_id() -> dict[str, dict]:
    return {song.get("id", ""): song for song in _all()}

def _top(events: Iterable[dict], limit: int = TOP_LIMIT) -> tuple[list[TopSong], int]:
    counts: dict[str, Counter[str]] = {}
    names: dict[str, str] = {}
    total = 0

    for event in events:
        if event.get("kind") != EVENT_COPY:
            continue
        song_id = event.get("song_id") or ""
        if not song_id:
            continue
        source = event.get("source") or "manual"
        counts.setdefault(song_id, Counter())[source] += 1
        names.setdefault(song_id, event.get("song_name") or "")
        total += 1

    ranked = sorted(
        counts.items(),
        key=lambda item: (-sum(item[1].values()), names.get(item[0], "")),
    )[:limit]

    catalog = _songs_by_id()
    out: list[TopSong] = []
    for song_id, counter in ranked:
        record = catalog.get(song_id)
        if record is not None:
            view = Song.model_validate(record)
            out.append(
                TopSong(
                    song_id=song_id,
                    name=view.name,
                    singer=view.singer,
                    visible=view.visible,
                    manual=counter.get("manual", 0),
                    random=counter.get("random", 0),
                    total=sum(counter.values()),
                )
            )
        else:
            out.append(
                TopSong(
                    song_id=song_id,
                    name=names.get(song_id) or "（已删除）",
                    singer="",
                    visible=False,
                    manual=counter.get("manual", 0),
                    random=counter.get("random", 0),
                    total=sum(counter.values()),
                )
            )
    return out, total

def stats(range: Range) -> AnalyticsStats:
    start, end = window(range)
    events = read_events(start, end)

    views: dict[str, Counter[str]] = {page: Counter() for page in _PAGES}
    for event in events:
        if event.get("kind") != EVENT_VIEW:
            continue
        page = event.get("page")
        if page not in views:
            continue
        views[page][event.get("ip") or "unknown"] += 1

    top, copy_total = _top(events)

    return AnalyticsStats(
        range=range,
        since=start.isoformat(),
        until=end.isoformat(),
        pages=[
            PageStats(page=page, pv=sum(views[page].values()), uv=len(views[page]))
            for page in _PAGES
        ],
        top=top,
        copy_total=copy_total,
    )
