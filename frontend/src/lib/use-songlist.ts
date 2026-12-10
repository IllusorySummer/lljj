"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { pinyin } from "pinyin-pro";

import { api } from "@/lib/api";
import type { PublicSettings, Song, SongPage } from "@/lib/types";

interface DataState {
  settings: PublicSettings | null;
  songs: Song[];
  updatedAt: string;
  loading: boolean;
  error: string | null;
}

export function useSonglist(): DataState & { reload: () => void } {
  const [state, setState] = useState<DataState>({
    settings: null,
    songs: [],
    updatedAt: "",
    loading: true,
    error: null,
  });
  const [nonce, setNonce] = useState(0);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const [settings, page] = await Promise.all([
          api<PublicSettings>("/settings"),
          api<SongPage>("/songs"),
        ]);
        if (cancelled) return;
        setState({
          settings,
          songs: page.songs,
          updatedAt: page.updated_at,
          loading: false,
          error: null,
        });
      } catch (error) {
        if (cancelled) return;
        setState((prev) => ({
          ...prev,
          loading: false,
          error: error instanceof Error ? error.message : "歌单加载失败",
        }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [nonce]);

  return { ...state, reload };
}


export type SortOrder = "default" | "az" | "za";

export const SORT_OPTIONS: { value: SortOrder; label: string }[] = [
  { value: "default", label: "默认" },
  { value: "az", label: "A→Z" },
  { value: "za", label: "Z→A" },
];

export interface Filters {
  search: string;
  languages: string[];
  styles: string[];
  singers: string[];
  pays: string[];
  sort: SortOrder;
}

export const EMPTY_FILTERS: Filters = {
  search: "",
  languages: [],
  styles: [],
  singers: [],
  pays: [],
  sort: "default",
};

const HAN = /[一-鿿]/;

function initialsOf(text: string, surname = false): string {
  if (!text || !HAN.test(text)) return "";
  return pinyin(text, {
    pattern: "first",
    toneType: "none",
    type: "array",
    ...(surname ? { surname: "all" as const } : {}),
  })
    .join("")
    .toLowerCase();
}

function fullPinyinOf(text: string): string {
  if (!text || !HAN.test(text)) return "";
  return pinyin(text, { toneType: "none", type: "array" })
    .join("")
    .toLowerCase();
}

interface SearchIndex {
  keys: string[];
  sort: string;
}

function buildIndex(songs: Song[]): Map<string, SearchIndex> {
  const index = new Map<string, SearchIndex>();
  for (const song of songs) {
    const keys = [
      initialsOf(song.name),
      fullPinyinOf(song.name),
      ...splitValues(song.singer).flatMap((part) => [
        initialsOf(part, true),
        fullPinyinOf(part),
      ]),
    ].filter(Boolean);
    index.set(song.id, { keys, sort: fullPinyinOf(song.name) || song.name.toLowerCase() });
  }
  return index;
}

function matchesSearch(song: Song, query: string, keys: string[]): boolean {
  if (!query) return true;

  if (
    song.name.toLocaleLowerCase().includes(query) ||
    song.singer.toLocaleLowerCase().includes(query) ||
    (song.remark ?? "").toLocaleLowerCase().includes(query) ||
    song.language.toLocaleLowerCase().includes(query) ||
    song.style.toLocaleLowerCase().includes(query)
  ) {
    return true;
  }

  const pinyinQuery = query.replace(/[\s'’]+/g, "");
  if (/^[a-z]+$/.test(pinyinQuery)) {
    if (song.first.toLowerCase().startsWith(pinyinQuery)) return true;
    return keys.some((value) => value.includes(pinyinQuery));
  }
  return false;
}

export interface Option {
  value: string;
  count: number;
}

export interface Facets {
  languages: Option[];
  styles: Option[];
  singers: Option[];
  pays: Option[];
}

interface FilterResult<T extends Song = Song> {
  filtered: T[];
  facets: Facets;
}

function payKey(pay: number | null): string {
  if (pay == null) return "";
  return String(Number.isInteger(pay) ? pay : Number(pay.toFixed(2)));
}

export const ALL_PAY = "all";

function matchesPays(song: Song, pays: Set<string>): boolean {
  if (!pays.size) return true;
  const key = payKey(song.pay);
  return pays.has(ALL_PAY) ? Boolean(key) : pays.has(key);
}

function splitValues(value: string): string[] {
  return value
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
}

function styleValues(song: Song): string[] {
  const parts = splitValues(song.style);
  return parts.length ? parts : ["未分类"];
}

function languageValues(song: Song): string[] {
  const parts = splitValues(song.language);
  return parts.length ? parts : ["未分类"];
}

function singerValues(song: Song): string[] {
  return splitValues(song.singer);
}

export function useFilteredSongs<T extends Song>(
  songs: T[],
  filters: Filters,
): FilterResult<T> {
  const index = useMemo(() => buildIndex(songs), [songs]);

  return useMemo(() => {
    const query = filters.search.trim().toLocaleLowerCase();
    const keysFor = (song: Song) => index.get(song.id)?.keys ?? [];

    const languages = new Set(filters.languages);
    const styles = new Set(filters.styles);
    const singers = new Set(filters.singers);
    const pays = new Set(filters.pays);

    const filtered = songs.filter((song) => {
      if (languages.size && !languageValues(song).some((v) => languages.has(v))) return false;
      if (styles.size && !styleValues(song).some((v) => styles.has(v))) return false;
      if (singers.size && !singerValues(song).some((v) => singers.has(v))) return false;
      if (!matchesPays(song, pays)) return false;
      return matchesSearch(song, query, keysFor(song));
    });

    if (filters.sort !== "default") {
      const sign = filters.sort === "az" ? 1 : -1;
      const weight = (song: Song) => index.get(song.id)?.sort ?? song.name.toLowerCase();
      filtered.sort(
        (a, b) => sign * weight(a).localeCompare(weight(b), "zh") || a.seq - b.seq,
      );
    }

    return { filtered, facets: computeFacets(songs, filters, index) };
  }, [songs, filters, index]);
}

function computeFacets(
  songs: Song[],
  filters: Filters,
  index: Map<string, SearchIndex>,
): Facets {
  const languages = new Set(filters.languages);
  const styles = new Set(filters.styles);
  const singers = new Set(filters.singers);
  const pays = new Set(filters.pays);
  const query = filters.search.trim().toLocaleLowerCase();

  const tally = (
    ignore: "language" | "style" | "singer" | "pay",
    pick: (song: Song) => string[],
  ) => {
    const counts = new Map<string, number>();
    let any = 0;
    for (const song of songs) {
      if (ignore !== "language" && languages.size && !languageValues(song).some((v) => languages.has(v)))
        continue;
      if (ignore !== "style" && styles.size && !styleValues(song).some((v) => styles.has(v)))
        continue;
      if (ignore !== "singer" && singers.size && !singerValues(song).some((v) => singers.has(v)))
        continue;
      if (ignore !== "pay" && !matchesPays(song, pays)) continue;
      if (!matchesSearch(song, query, index.get(song.id)?.keys ?? [])) continue;

      const keys = [...new Set(pick(song))].filter(Boolean);
      if (keys.length) any++;
      for (const key of keys) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    const options = [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) =>
        ignore === "pay"
          ? Number(a.value) - Number(b.value)
          : b.count - a.count || a.value.localeCompare(b.value, "zh"),
      );
    return { options, any };
  };

  const payTally = tally("pay", (s) => [payKey(s.pay)]);

  return {
    languages: tally("language", languageValues).options,
    styles: tally("style", styleValues).options,
    singers: tally("singer", singerValues).options,
    pays: [{ value: ALL_PAY, count: payTally.any }, ...payTally.options],
  };
}

export interface SelectedTag {
  group: "singers" | "languages" | "styles" | "pays";
  value: string;
  label: string;
}

export function selectedTags(filters: Filters): SelectedTag[] {
  const out: SelectedTag[] = [];
  for (const v of filters.singers) out.push({ group: "singers", value: v, label: v });
  for (const v of filters.languages) out.push({ group: "languages", value: v, label: v });
  for (const v of filters.styles) out.push({ group: "styles", value: v, label: v });
  for (const v of filters.pays)
    out.push({ group: "pays", value: v, label: v === ALL_PAY ? "全部" : `SC${v}` });
  return out;
}
