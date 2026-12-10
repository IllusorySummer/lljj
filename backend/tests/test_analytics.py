from __future__ import annotations

import asyncio
import json
from datetime import timedelta
from collections.abc import Iterator

import pytest

from app.models.analytics import EventIn, TOP_LIMIT
from app.services import analytics
from app.storage import paths
from app.util import now, now_iso

NOW = now()


@pytest.fixture(autouse=True)
def clean() -> Iterator[None]:
    directory = paths.analytics_dir()
    if directory.is_dir():
        for path in directory.glob("events-*.jsonl"):
            path.unlink()
    yield


def log(event: dict) -> None:
    path = paths.analytics_dir() / f"events-{NOW.strftime('%Y-%m')}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8", newline="\n") as handle:
        handle.write(json.dumps(event, ensure_ascii=False) + "\n")

def at(days_ago: int = 0, hours_ago: int = 0) -> str:
    return (NOW - timedelta(days=days_ago, hours=hours_ago)).replace(microsecond=0).isoformat()

def view(page: str, ip: str, days_ago: int = 0) -> dict:
    return {"at": at(days_ago), "kind": "view", "page": page, "ip": ip}

def copy(song_id: str, name: str, source: str, ip: str, days_ago: int = 0) -> dict:
    return {
        "at": at(days_ago),
        "kind": "copy",
        "source": source,
        "song_id": song_id,
        "song_name": name,
        "ip": ip,
    }


def test_records_an_event_with_ip_and_timestamp() -> None:
    analytics.record(EventIn(kind="view", page="songlist"), ip="203.0.113.7", user_agent="UA/1")

    events = analytics.read_events(*analytics.window("all"))
    assert len(events) == 1
    assert events[0]["ip"] == "203.0.113.7"
    assert events[0]["page"] == "songlist"
    assert events[0]["kind"] == "view"

def test_records_a_copy_with_source_and_song() -> None:
    analytics.record(
        EventIn(kind="copy", source="random", song_id="s_1", song_name="稻香"),
        ip="203.0.113.7",
    )

    event = analytics.read_events(*analytics.window("all"))[0]
    assert event["kind"] == "copy"
    assert event["source"] == "random"
    assert event["song_id"] == "s_1"
    assert event["song_name"] == "稻香"

def test_pv_counts_every_view_and_uv_counts_distinct_ips() -> None:
    log(view("songlist", "203.0.113.1"))
    log(view("songlist", "203.0.113.1"))
    log(view("songlist", "203.0.113.2"))

    stats = analytics.stats("all")
    songlist = next(p for p in stats.pages if p.page == "songlist")
    assert songlist.pv == 3, "同一个 IP 看两次算两次 PV"
    assert songlist.uv == 2, "UV 按 IP 去重"

def test_pages_are_counted_separately() -> None:
    log(view("songlist", "203.0.113.1"))
    log(view("intro", "203.0.113.1"))
    log(view("intro", "203.0.113.2"))

    stats = analytics.stats("all")
    by_page = {p.page: p for p in stats.pages}
    assert (by_page["songlist"].pv, by_page["songlist"].uv) == (1, 1)
    assert (by_page["intro"].pv, by_page["intro"].uv) == (2, 2)

def test_today_excludes_yesterday() -> None:
    log(view("songlist", "203.0.113.1"))
    log(view("songlist", "203.0.113.2", days_ago=1))
    log(view("songlist", "203.0.113.3", days_ago=10))

    today = next(p for p in analytics.stats("today").pages if p.page == "songlist")
    week = next(p for p in analytics.stats("7d").pages if p.page == "songlist")
    month = next(p for p in analytics.stats("30d").pages if p.page == "songlist")
    everything = next(p for p in analytics.stats("all").pages if p.page == "songlist")

    assert today.pv == 1
    assert week.pv == 2
    assert month.pv == 3
    assert everything.pv == 3

def test_thirty_day_window_drops_older_events() -> None:
    log(view("songlist", "203.0.113.1"))
    log(view("songlist", "203.0.113.2", days_ago=40))

    month = next(p for p in analytics.stats("30d").pages if p.page == "songlist")
    assert month.pv == 1

def test_top_songs_split_manual_and_random() -> None:
    log(copy("s_a", "稻香", "manual", "203.0.113.1"))
    log(copy("s_a", "稻香", "manual", "203.0.113.2"))
    log(copy("s_a", "稻香", "random", "203.0.113.3"))
    log(copy("s_b", "晴天", "random", "203.0.113.1"))

    stats = analytics.stats("all")
    assert [s.song_id for s in stats.top] == ["s_a", "s_b"]
    first = stats.top[0]
    assert (first.manual, first.random, first.total) == (2, 1, 3)
    assert stats.top[1].total == 1
    assert stats.copy_total == 4

def test_top_songs_respect_the_range() -> None:
    log(copy("s_a", "稻香", "manual", "203.0.113.1"))
    log(copy("s_b", "晴天", "manual", "203.0.113.1", days_ago=1))

    today = analytics.stats("today")
    assert [s.song_id for s in today.top] == ["s_a"]
    assert today.copy_total == 1
    assert len(analytics.stats("7d").top) == 2

def test_top_is_capped_and_ordered_by_total() -> None:
    for index in range(TOP_LIMIT + 5):
        for _ in range(index % 3 + 1):
            log(copy(f"s_{index:03d}", f"歌{index}", "manual", "203.0.113.1"))

    stats = analytics.stats("all")
    assert len(stats.top) == TOP_LIMIT
    totals = [s.total for s in stats.top]
    assert totals == sorted(totals, reverse=True)

def test_copy_events_do_not_affect_pv() -> None:
    log(copy("s_a", "稻香", "manual", "203.0.113.1"))

    songlist = next(p for p in analytics.stats("all").pages if p.page == "songlist")
    assert songlist.pv == 0, "复制不是浏览"
    assert songlist.uv == 0

def test_events_without_song_id_are_ignored_in_the_ranking() -> None:
    log({"at": at(), "kind": "copy", "source": "manual", "ip": "203.0.113.1"})

    stats = analytics.stats("all")
    assert stats.top == []
    assert stats.copy_total == 0

def test_corrupt_lines_do_not_break_the_read() -> None:
    path = paths.analytics_dir() / f"events-{NOW.strftime('%Y-%m')}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        '{"at": "不是时间", "kind": "view", "page": "songlist", "ip": "x"}\n'
        "这不是 JSON\n"
        + json.dumps(view("songlist", "203.0.113.9"), ensure_ascii=False)
        + "\n",
        encoding="utf-8",
    )

    songlist = next(p for p in analytics.stats("all").pages if p.page == "songlist")
    assert songlist.pv == 1, "坏行要跳过，好行照常统计"

def test_missing_directory_reads_as_empty() -> None:
    stats = analytics.stats("all")

    assert stats.copy_total == 0
    assert all(page.pv == 0 for page in stats.pages)

def test_window_reports_its_bounds() -> None:
    from app.util import parse_iso

    stats = analytics.stats("7d")

    assert stats.range == "7d"
    since = parse_iso(stats.since)
    until = parse_iso(stats.until)
    assert since < until, "边界要能按时间点比较，不能靠字符串"
    assert until <= now()
    assert since.utcoffset() == until.utcoffset(), "两个边界要用同一个时区表述"

def post(body: bytes) -> int:
    from starlette.requests import Request

    from app.routers.analytics import record_event

    async def receive() -> dict:
        return {"type": "http.request", "body": body, "more_body": False}

    scope = {"type": "http", "method": "POST", "headers": [], "client": ("203.0.113.7", 1234)}
    response = asyncio.run(record_event(Request(scope, receive)))
    return response.status_code

def test_endpoint_accepts_a_plain_text_beacon() -> None:
    body = json.dumps(copy("s_1", "稻香", "manual", "203.0.113.7")).encode()

    assert post(body) == 204
    events = analytics.read_events(*analytics.window("all"))
    assert len(events) == 1
    assert events[0]["song_name"] == "稻香"
    assert events[0]["ip"] == "203.0.113.7"

def test_endpoint_rejects_a_non_json_body() -> None:
    from app.errors import Invalid

    with pytest.raises(Invalid):
        post("这不是 JSON".encode())

def test_endpoint_rejects_an_oversized_body() -> None:
    from app.errors import Invalid

    with pytest.raises(Invalid):
        post(b'{"kind":"view","page":"songlist","song_name":"' + b"x" * 8192 + b'"}')
