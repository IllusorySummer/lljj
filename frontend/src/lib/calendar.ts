import type { CalendarCat, CalendarSession } from "@/lib/types";

export const CAL_CAT_LABEL: Record<CalendarCat, string> = {
  sing: "歌杂",
  chat: "聊天",
  game: "游戏",
  other: "其它",
};

export const CAL_SPECIAL_LABEL = "特别活动";

export const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

export interface CalCell {
  date: string;
  day: number;
  outside?: boolean;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function todayString(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function shiftDate(value: string, delta: number): string {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day + delta);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function liveSessionDate(now = new Date()): string {
  const day = new Date(now);
  if (day.getHours() < 6) day.setDate(day.getDate() - 1);
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

export function monthCells(year: number, month: number): (CalCell | null)[] {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrev = new Date(year, month, 0).getDate();

  const cells: (CalCell | null)[] = [];
  for (let i = offset; i > 0; i--) {
    const prev = new Date(year, month - 1, daysInPrev - i + 1);
    const date = `${prev.getFullYear()}-${pad(prev.getMonth() + 1)}-${pad(prev.getDate())}`;
    cells.push({ date, day: prev.getDate(), outside: true });
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const date = `${year}-${pad(month + 1)}-${pad(day)}`;
    cells.push({ date, day });
  }
  return cells;
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const next = new Date(year, month + delta, 1);
  return { year: next.getFullYear(), month: next.getMonth() };
}

export function groupSessions(sessions: CalendarSession[]): Map<string, CalendarSession[]> {
  const map = new Map<string, CalendarSession[]>();
  for (const session of sessions) {
    const list = map.get(session.date);
    if (list) {
      list.push(session);
    } else {
      map.set(session.date, [session]);
    }
  }
  return map;
}
