import type { SongAdmin } from "@/lib/types";
import { splitTags } from "@/lib/types";

const SIMILAR_LIMIT = 6;

function isSimilarName(name: string, other: string): boolean {
  const left = name.trim().toLowerCase();
  const right = other.trim().toLowerCase();
  return Boolean(left) && left === right;
}

export function similarSongs(name: string, songs: SongAdmin[]): SongAdmin[] {
  const hits: SongAdmin[] = [];
  for (const item of songs) {
    if (isSimilarName(name, item.name)) hits.push(item);
    if (hits.length >= SIMILAR_LIMIT) break;
  }
  return hits;
}

export function similarLabel(song: SongAdmin): string {
  const singer = splitTags(song.singer).join("/");
  return singer ? `${song.name} - ${singer}` : song.name;
}
