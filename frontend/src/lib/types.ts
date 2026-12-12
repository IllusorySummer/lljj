export type Role = "system_admin" | "admin" | "manager";

export interface RemarkIcon {
  kind: "bilibili";
  url: string;
}

export interface Song {
  id: string;
  seq: number;
  name: string;
  singer: string;
  language: string;
  style: string;
  pay: number | null;
  guard: number;
  remark: string | null;
  remark_icon: RemarkIcon | null;
  first: string;
  pinned: boolean;
  is_new: boolean;
}

export interface SongAdmin extends Song {
  visible: boolean;
  origin: "upstream" | "manual";
  upstream_id: number | null;
  pinned_at: string | null;
  new_at: string | null;
  rev: number;
  created_at: string;
  updated_at: string;
}

export interface SongPage {
  total: number;
  revision: number;
  updated_at: string;
  songs: Song[];
}

export interface SongAdminPage {
  total: number;
  revision: number;
  updated_at: string;
  new_days: number;
  songs: SongAdmin[];
}

export interface StreamerProfile {
  name: string;
  avatar: string;
  hover_avatar: string;
  room_id: string;
  uid: string;
}

export interface IntroContent {
  title: string;
  body: string;
  idcard_image: string;
}

export interface ActivityImage {
  filename: string;
  thumb_filename: string;
  width: number;
  height: number;
}

export interface ActivityContent {
  opus_id: string;
  title: string;
  body: string;
  images: ActivityImage[];
  fetched_at: string;
}

export interface ActivityConfig {
  enabled: boolean;
  button_text: string;
  show_delay_seconds: number;
  restore_filter_on_open: boolean;
  link: string;
  content: ActivityContent | null;
}

export interface SonglistConfig {
  command: string;
  new_days: number;
}

export interface CalendarConfig {
  public_enabled: boolean;
  name: string;
  duration_minutes: number;
}

export interface BackendConfig {
  session_ttl_days: number;
  remember_ttl_days: number;
  max_sessions_per_user: number;
  keep_backups: number;
}

export interface UpstreamConfig {
  host: string;
  uid: string;
  link: string;
}

export interface OtherImportConfig {
  url: string;
  ai_base_url: string;
  ai_api_key: string;
  ai_model: string;
  prompt: string;
}

export interface LastSync {
  at: string;
  ok: boolean;
  upstream_count: number;
  local_count: number;
  added: number;
  linked: number;
  message: string;
}

export interface SiteSettings {
  title: string;
  profile: StreamerProfile;
  favicon_image: string;
  background_image: string;
  songlist: SonglistConfig;
  calendar: CalendarConfig;
  intro: IntroContent;
  intro_enabled: boolean;
  github_enabled: boolean;
  activity: ActivityConfig;
  eggs: EggPoint[];
  debut_date: string;
  backend: BackendConfig;
  upstream: UpstreamConfig;
  last_sync: LastSync | null;
  updated_at: string;
  updated_by: string | null;
}

export interface SiteSettingsUpdate {
  title?: string;
  profile?: StreamerProfile;
  favicon_image?: string;
  background_image?: string;
  songlist?: SonglistConfig;
  calendar?: CalendarConfig;
  backend?: BackendConfig;
  upstream?: UpstreamConfig;
  debut_date?: string;
  github_enabled?: boolean;
}

export type EggKind = "note" | "bilibili";

export interface EggPoint {
  id: string;
  x: number;
  y: number;
  kind: EggKind;
  text: string;
  image: string;
  url: string;
  cover: string;
  avatar: string;
  title: string;
  date: string;
  duration: number;
  size: number;
}

export interface EggResolve {
  bvid: string;
  url: string;
  title: string;
  date: string;
  duration: number;
  cover: string;
  avatar: string;
  owner: string;
  cached: boolean;
  warnings: string[];
}

export interface PublicSettings {
  title: string;
  revision: number;
  profile: StreamerProfile;
  background_image: string;
  songlist: SonglistConfig;
  calendar: CalendarConfig;
  intro: IntroContent;
  intro_enabled: boolean;
  github_enabled: boolean;
  activity: ActivityConfig;
  eggs: EggPoint[];
  debut_date: string;
}

export type CalendarCat = "sing" | "chat" | "game" | "other";

export interface CalendarSession {
  date: string;
  time: string;
  cat: CalendarCat;
  special: boolean;
  bvid?: string;
  title?: string;
}

export interface CalendarData {
  updated_at: string | null;
  sessions: CalendarSession[];
}

export interface CalendarSessionAdmin {
  id: string;
  date: string;
  time: string;
  cat: CalendarCat;
  special: boolean;
  bvid: string | null;
  title: string | null;
}

export interface CalendarAdminPage {
  total: number;
  updated_at: string | null;
  sessions: CalendarSessionAdmin[];
}

export interface CalendarSyncLogItem {
  action: "added" | "corrected" | "removed";
  date: string;
  time: string;
  cat: CalendarCat;
  special: boolean;
  title: string | null;
  fields?: string[];
}

export interface CalendarSyncLog {
  at: string;
  trigger: "auto" | "manual";
  pipeline?: "schedule" | "replay" | "both";
  ok: boolean;
  added: number;
  corrected: number;
  skipped: number;
  removed?: number;
  error: string | null;
  items?: CalendarSyncLogItem[];
}

export interface CalendarSyncStatus {
  schedule_enabled: boolean;
  replay_enabled: boolean;
  series_id: string;
  cookies: string;
  schedule_ai_base_url: string;
  schedule_ai_api_key: string;
  schedule_ai_model: string;
  replay_ai_base_url: string;
  replay_ai_api_key: string;
  replay_ai_model: string;
  schedule_prompt: string;
  replay_prompt: string;
  mid: string;
  schedule: "00:00" | "12:00" | "both";
  schedule_label: string;
  schedule_last_run: CalendarSyncLog | null;
  replay_last_run: CalendarSyncLog | null;
}

export interface User {
  id: string;
  nickname: string;
  role: Role;
  is_builtin: boolean;
  active: boolean;
  note: string;
  created_at: string;
  created_by: string | null;
  key?: string;
}

export interface Capabilities {
  role: Role;
  role_label: string;
  is_builtin: boolean;
  permissions: string[];
  manageable_roles: Role[];
  can_rename_self: boolean;
}

export interface LoginResponse {
  token: string;
  expires_at: string;
  remember_ttl_days: number;
  user: User;
  capabilities: Capabilities;
}

export interface MeResponse {
  user: User;
  capabilities: Capabilities;
}

export interface SetupStatus {
  bootstrapped: boolean;
  site_title: string;
  streamer_name: string;
}

export interface UpstreamSongCandidate {
  upstream_id: number;
  name: string;
  singer: string;
  language: string;
  style: string;
  pay: number | null;
  guard: number;
  remark: string | null;
  video: string | null;
  first: string;
  duplicate_in_batch: boolean;
}

export interface LinkHeal {
  local_id: string;
  name: string;
  singer: string;
  old_upstream_id: number | null;
  new_upstream_id: number;
}

export interface RemovedUpstream {
  local_id: string;
  name: string;
  singer: string;
  upstream_id: number;
}

export interface FieldDiff {
  field: string;
  baseline: unknown;
  local: unknown;
  upstream: unknown;
  local_changed: boolean;
  upstream_changed: boolean;
}

export interface MergeableUpstream {
  local_id: string;
  upstream_id: number;
  name: string;
  singer: string;
  fields: FieldDiff[];
}

export interface ConflictedUpstream {
  local_id: string;
  upstream_id: number;
  name: string;
  singer: string;
  fields: FieldDiff[];
}

export type SyncItemKind = "removed" | "new" | "mergeable" | "conflict";

export const FIELD_LABELS: Record<string, string> = {
  name: "歌名",
  singer: "歌手",
  language: "语言",
  style: "曲风",
  pay: "付费",
  guard: "专属",
  remark: "备注",
  video: "视频",
  first: "首字母",
};

export const RESOLVE_UPSTREAM = "upstream";

export interface SyncPreview {
  snapshot_id: string;
  fetched_at: string;
  upstream_count: number;
  local_count: number;
  new: UpstreamSongCandidate[];
  link_heal: LinkHeal[];
  removed_upstream: RemovedUpstream[];
  mergeable: MergeableUpstream[];
  conflict: ConflictedUpstream[];
  warnings: string[];
}

export interface SyncApplyResult {
  added: number;
  merged: number;
  resolved: number;
  deleted: number;
  linked: number;
  skipped: number;
  total: number;
  revision: number;
  message: string;
}

export interface PreviewJob {
  job_id: string;
  kind: "starbot" | "other";
  status: "running" | "done" | "error";
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  result: SyncPreview | null;
  error: string | null;
}

export interface PreviewJobResponse {
  job: PreviewJob | null;
}

export interface SongStats {
  total: number;
  visible: number;
  hidden: number;
  recent_45d: number;
  paid: number;
  languages: { value: string; count: number }[];
  styles: { value: string; count: number }[];
}

export const ROLE_LABELS: Record<Role, string> = {
  system_admin: "System Admin",
  admin: "Admin",
  manager: "Manager",
};

export const GUARD_LABELS: Record<number, string> = {
  1: "舰长专属",
  2: "提督专属",
  3: "总督专属",
};

export type AnalyticsRange = "all" | "today" | "7d" | "30d";

export interface PageStats {
  page: "songlist" | "intro";
  pv: number;
  uv: number;
}

export interface TopSong {
  song_id: string;
  name: string;
  singer: string;
  visible: boolean;
  manual: number;
  random: number;
  total: number;
}

export interface AnalyticsStats {
  range: AnalyticsRange;
  since: string;
  until: string;
  pages: PageStats[];
  top: TopSong[];
  copy_total: number;
}

export const RANGE_LABELS: Record<AnalyticsRange, string> = {
  all: "累计",
  today: "今天",
  "7d": "七天内",
  "30d": "三十天内",
};

export const PAGE_LABELS: Record<string, string> = {
  songlist: "歌单页",
  intro: "介绍页",
};

export interface LiveStatus {
  live: boolean;
  room_id: string;
  title: string;
  checked_at: string;
  ok: boolean;
}

export const SC_COLORS: Record<number, string> = {
  30: "#2A60B2",
  50: "#427D9E",
  100: "#E2B52B",
};

export const PAY_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "无" },
  { value: "30", label: "30SC" },
  { value: "50", label: "50SC" },
  { value: "100", label: "100SC" },
];

export function splitTags(value: string): string[] {
  return value
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
}

export function requestText(songName: string, template = "点歌 $"): string {
  return template.includes("$")
    ? template.replaceAll("$", songName)
    : `${template} ${songName}`;
}
