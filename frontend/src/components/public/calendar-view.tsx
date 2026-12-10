"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, NavArrowLeft, NavArrowRight, StarSolid } from "iconoir-react";
import { toast } from "sonner";

import { api, copyText } from "@/lib/api";
import {
  CAL_CAT_LABEL,
  CAL_SPECIAL_LABEL,
  groupSessions,
  liveSessionDate,
  monthCells,
  shiftDate,
  shiftMonth,
  todayString,
  WEEKDAYS,
} from "@/lib/calendar";
import type { CalendarCat, CalendarData, CalendarSession, LiveStatus } from "@/lib/types";

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const FALLBACK_MIN = { year: 2025, month: 6 };
const NARROW_QUERY = "(max-width: 899px)";

function subscribeNarrow(onChange: () => void) {
  const mql = window.matchMedia(NARROW_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function useNarrow(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false,
  );
}

function replayUrl(bvid: string): string {
  return `https://www.bilibili.com/video/${bvid}`;
}

function BiliIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="1.1em"
      height="1.1em"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M7.5 3.5 10 6.5M16.5 3.5 14 6.5" />
      <rect x="3" y="6.5" width="18" height="13" rx="3.5" />
      <path d="M8.5 11.5v3M15.5 11.5v3" />
    </svg>
  );
}

function sessionLabel(session: CalendarSession): string {
  const base = CAL_CAT_LABEL[session.cat];
  return session.special ? `${base}/${CAL_SPECIAL_LABEL}` : base;
}

function sessionTitle(session: CalendarSession): string {
  return `${sessionLabel(session)} ${session.time}`;
}

function monthKey(year: number, month: number): number {
  return year * 12 + month;
}

type StatsScope = { total: number; counts: Record<CalendarCat | "special", number> };

function StatsLine({ label, scope }: { label: string; scope: StatsScope }) {
  const items: { key: CalendarCat | "special"; text: string; count: number }[] = (
    Object.keys(CAL_CAT_LABEL) as CalendarCat[]
  )
    .filter((cat) => scope.counts[cat] > 0)
    .map((cat) => ({ key: cat, text: CAL_CAT_LABEL[cat], count: scope.counts[cat] }));
  if (scope.counts.special > 0) {
    items.push({ key: "special", text: CAL_SPECIAL_LABEL, count: scope.counts.special });
  }
  return (
    <div className="cal-stats-line">
      <span>
        {label} 共 {scope.total} 场
      </span>
      {items.map((item) => (
        <span key={item.key} className="cal-stats-item">
          <span className="cal-stats-dot" data-cat={item.key} aria-hidden="true" />
          {item.text} {item.count}场 {Math.round((item.count / scope.total) * 100)}%
        </span>
      ))}
    </div>
  );
}

export function CalendarView({ live, name }: { live?: LiveStatus; name: string }) {
  const [data, setData] = useState<CalendarData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState(0);
  const narrow = useNarrow();
  const [detail, setDetail] = useState<{ date: string; session: CalendarSession } | null>(null);
  const [todayKey, setTodayKey] = useState(todayString);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = todayString();
      setTodayKey((current) => (current === next ? current : next));
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const tomorrowKey = useMemo(() => shiftDate(todayKey, 1), [todayKey]);

  useEffect(() => {
    if (!detail) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDetail(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [detail]);

  useEffect(() => {
    let cancelled = false;
    api<CalendarData>("/calendar")
      .then((doc) => {
        if (!cancelled) setData(doc);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "日历加载失败");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".cal-picker-wrap")) return;
      setPickerOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPickerOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [pickerOpen]);

  const sessions = useMemo(() => data?.sessions ?? [], [data]);
  const byDate = useMemo(() => groupSessions(sessions), [sessions]);

  const bodyRef = useRef<HTMLDivElement>(null);
  const weekRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);

  const syncWeekdays = useCallback(() => {
    const week = weekRef.current;
    const body = bodyRef.current;
    if (!week || !body) return;
    if (week.scrollLeft !== body.scrollLeft) week.scrollLeft = body.scrollLeft;
  }, []);

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const check = () => {
      el.removeAttribute("data-overflow");
      const next = el.scrollHeight > el.clientHeight + 1;
      if (next) el.setAttribute("data-overflow", "true");
      setOverflow(next);
      syncWeekdays();
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [cursor, data, live, syncWeekdays]);

  const bounds = useMemo(() => {
    const first = sessions[0]?.date;
    const min = first
      ? { year: Number(first.slice(0, 4)), month: Number(first.slice(5, 7)) - 1 }
      : FALLBACK_MIN;
    const max = { year: Number(todayKey.slice(0, 4)), month: Number(todayKey.slice(5, 7)) - 1 };
    return { min: monthKey(min.year, min.month), max: monthKey(max.year, max.month) };
  }, [sessions, todayKey]);

  const cursorKey = monthKey(cursor.year, cursor.month);
  const clamp = (year: number, month: number) => {
    const key = monthKey(year, month);
    if (key < bounds.min) return { year: Math.floor(bounds.min / 12), month: bounds.min % 12 };
    if (key > bounds.max) return { year: Math.floor(bounds.max / 12), month: bounds.max % 12 };
    return { year, month };
  };
  const move = (delta: number) => {
    setCursor((c) => {
      const next = shiftMonth(c.year, c.month, delta);
      return clamp(next.year, next.month);
    });
  };

  const cells = useMemo(() => monthCells(cursor.year, cursor.month), [cursor]);

  const liveDate = liveSessionDate();
  const roomUrl =
    live?.live && live.room_id ? `https://live.bilibili.com/${live.room_id}` : null;
  const liveUrl = roomUrl && (byDate.get(liveDate) ?? []).length > 0 ? roomUrl : null;
  const surpriseUrl = roomUrl && (byDate.get(liveDate) ?? []).length === 0 ? roomUrl : null;

  const stats = useMemo(() => {
    const collect = (predicate: (session: CalendarSession) => boolean) => {
      const scoped = sessions.filter(predicate);
      const counts: Record<CalendarCat | "special", number> = {
        sing: 0,
        chat: 0,
        game: 0,
        other: 0,
        special: 0,
      };
      for (const session of scoped) {
        if (session.special) {
          counts.special += 1;
        } else {
          counts[session.cat] += 1;
        }
      }
      return { total: scoped.length, counts };
    };
    return {
      year: collect((s) => Number(s.date.slice(0, 4)) === cursor.year),
      month: collect(
        (s) => Number(s.date.slice(0, 4)) === cursor.year && Number(s.date.slice(5, 7)) - 1 === cursor.month,
      ),
    };
  }, [sessions, cursor]);

  const tagLabel = (session: CalendarSession) =>
    narrow && session.special ? CAL_CAT_LABEL[session.cat] : sessionLabel(session);

  return (
    <>
      <div className="glass app-card main-card calendar-card">
      <div className="cal-head">
        <h2 className="cal-title">{name}</h2>
        <div className="cal-picker-wrap">
          <div className="cal-nav">
            <button
              type="button"
              className="cal-nav-btn cal-subscribe-btn"
              onClick={async () => {
                const url = `${window.location.origin}/api/calendar.ics`;
                const ok = await copyText(url);
                toast[ok ? "success" : "error"](
                  ok ? `已复制订阅地址，请到日历软件导入：${url}` : "复制失败，请手动复制地址",
                );
              }}
            >
              <Link className="cal-nav-icon" aria-hidden="true" />
              订阅
            </button>
            <button
              type="button"
              className="cal-nav-btn"
              aria-label="上一月"
              disabled={cursorKey <= bounds.min}
              onClick={() => move(-1)}
            >
              <NavArrowLeft className="cal-nav-icon" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="cal-nav-btn cal-month-btn"
              aria-expanded={pickerOpen}
              onClick={() => {
                setPickerYear(cursor.year);
                setPickerOpen((open) => !open);
              }}
            >
              {cursor.year}/{String(cursor.month + 1).padStart(2, "0")}
            </button>
            <button
              type="button"
              className="cal-nav-btn"
              aria-label="下一月"
              disabled={cursorKey >= bounds.max}
              onClick={() => move(1)}
            >
              <NavArrowRight className="cal-nav-icon" aria-hidden="true" />
            </button>
          </div>

          <div className="cal-picker t-panel-slide" data-open={pickerOpen} aria-hidden={!pickerOpen}>
            <div className="cal-picker-year">
              <button
                type="button"
                className="cal-nav-btn"
                aria-label="上一年"
                disabled={monthKey(pickerYear - 1, 11) < bounds.min}
                onClick={() => setPickerYear((y) => y - 1)}
              >
                <NavArrowLeft className="cal-nav-icon" aria-hidden="true" />
              </button>
              <span className="cal-picker-year-text">{pickerYear}年</span>
              <button
                type="button"
                className="cal-nav-btn"
                aria-label="下一年"
                disabled={monthKey(pickerYear + 1, 0) > bounds.max}
                onClick={() => setPickerYear((y) => y + 1)}
              >
                <NavArrowRight className="cal-nav-icon" aria-hidden="true" />
              </button>
            </div>
            <div className="cal-picker-grid">
              {MONTHS.map((month) => {
                const key = monthKey(pickerYear, month - 1);
                const outOfRange = key < bounds.min || key > bounds.max;
                return (
                  <button
                    key={month}
                    type="button"
                    className="cal-picker-month"
                    data-active={pickerYear === cursor.year && month - 1 === cursor.month}
                    disabled={outOfRange}
                    onClick={() => {
                      setCursor({ year: pickerYear, month: month - 1 });
                      setPickerOpen(false);
                    }}
                  >
                    {month}月
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="cal-scroll">
      <div className="cal-weekdays" ref={weekRef} aria-hidden="true">
        {WEEKDAYS.map((name) => (
          <div key={name} className="cal-weekday">
            {name}
          </div>
        ))}
      </div>

      <div
        ref={bodyRef}
        className="cal-body"
        data-overflow={overflow ? "true" : undefined}
        onScroll={syncWeekdays}
      >
        {error ? (
          <div className="mist-empty">日历加载失败：{error}</div>
        ) : !data ? (
          <div className="mist-empty">正在加载日历…</div>
        ) : (
          <>
            <div className="cal-grid">
              {cells.map((cell, index) =>
                cell === null ? (
                  <div key={`blank-${index}`} className="cal-blank" aria-hidden="true" />
                ) : (
                  <div
                    key={cell.date}
                    className="cal-cell"
                    data-has={(byDate.get(cell.date) ?? []).length > 0 ? "true" : undefined}
                    data-live={cell.date === liveDate && surpriseUrl ? "true" : undefined}
                  >
                    <span className="cal-day">{cell.day}</span>
                    {(byDate.get(cell.date) ?? []).some((session) => session.special) ? (
                      <StarSolid className="cal-cell-star" aria-label={CAL_SPECIAL_LABEL} />
                    ) : null}
                    <div className="cal-tags">
                      {cell.date === todayKey || cell.date === tomorrowKey ? (
                        <span
                          className="cal-tag cal-date-tag"
                          data-kind={cell.date === todayKey ? "today" : "tomorrow"}
                        >
                          {cell.date === todayKey ? "今天" : "明天"}
                        </span>
                      ) : null}
                      {(byDate.get(cell.date) ?? []).map((session, si) => (
                        <div key={si} className="cal-session">
                          {narrow && (session.title || session.bvid) ? (
                            <button
                              type="button"
                              className="cal-tag cal-tag-btn"
                              data-cat={session.cat}
                              data-special={session.special ? "true" : undefined}
                              onClick={() => setDetail({ date: cell.date, session })}
                            >
                              <span className="cal-tag-row">
                                <span className="cal-cat">{tagLabel(session)}</span>
                                <span className="cal-time">{session.time}</span>
                              </span>
                            </button>
                          ) : (
                            <span
                              className="cal-tag"
                              data-cat={session.cat}
                              data-special={session.special ? "true" : undefined}
                              title={sessionTitle(session)}
                            >
                              <span className="cal-tag-row">
                                <span className="cal-cat">{tagLabel(session)}</span>
                                <span className="cal-time">{session.time}</span>
                              </span>
                              {session.bvid && session.title ? (
                                <span className="cal-stream-title" title={session.title}>
                                  {session.title}
                                </span>
                              ) : null}
                              {session.bvid ? (
                                <a
                                  className="cal-bili-row"
                                  href={replayUrl(session.bvid)}
                                  target="_blank"
                                  rel="noreferrer noopener"
                                  title={`${sessionTitle(session)} · 在 bilibili 打开回放`}
                                >
                                  <BiliIcon className="cal-bili-icon" />
                                  <span className="cal-bili-text">直播回放</span>
                                </a>
                              ) : null}
                            </span>
                          )}
                        </div>
                      ))}
                      {cell.date === liveDate && (liveUrl || surpriseUrl) ? (
                        <a
                          className="cal-tag cal-live"
                          href={liveUrl ?? surpriseUrl ?? ""}
                          target="_blank"
                          rel="noreferrer noopener"
                        >
                          {narrow ? "LIVE" : liveUrl ? "正在直播 LIVE" : "突击直播中 LIVE"}
                        </a>
                      ) : null}
                    </div>
                  </div>
                ),
              )}
            </div>

            <div className="cal-stats">
              <StatsLine label={`${cursor.year}年`} scope={stats.year} />
              <StatsLine label={`${cursor.year}年${cursor.month + 1}月`} scope={stats.month} />
            </div>
          </>
        )}
      </div>
      </div>

      {detail ? (
        <div className="cal-detail-backdrop" onClick={() => setDetail(null)}>
          <div
            className="cal-detail"
            role="dialog"
            aria-modal="true"
            aria-label={sessionTitle(detail.session)}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="cal-detail-head">
              <span
                className="cal-detail-cat"
                data-cat={detail.session.cat}
                data-special={detail.session.special ? "true" : undefined}
              >
                {sessionLabel(detail.session)} · {detail.session.time}
              </span>
              <span className="cal-detail-date">{detail.date}</span>
            </div>
            {detail.session.title ? (
              <p className="cal-detail-title">{detail.session.title}</p>
            ) : null}
            {detail.session.bvid ? (
              <a
                className="cal-detail-replay"
                href={replayUrl(detail.session.bvid)}
                target="_blank"
                rel="noreferrer noopener"
              >
                <BiliIcon className="cal-bili-icon" />
                直播回放
              </a>
            ) : null}
            <button
              type="button"
              className="cal-detail-close"
              onClick={() => setDetail(null)}
            >
              关闭
            </button>
          </div>
        </div>
      ) : null}
    </div>
    </>
  );
}
