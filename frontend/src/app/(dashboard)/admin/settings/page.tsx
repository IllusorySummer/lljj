"use client";

import { useCallback, useEffect, useState } from "react";
import { FloppyDisk, RefreshDouble } from "iconoir-react";
import { Tabs } from "@base-ui/react/tabs";
import { toast } from "sonner";

import { Card, ErrorBox, Loading, PageHeader } from "@/components/admin/shell";
import { ActivityDialog } from "@/components/public/activity-dialog";
import { DateField } from "@/components/admin/date-field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, assetUrl } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fixedLayoutPreview, SCENE_BACKGROUND } from "@/lib/scene";
import type {
  ActivityConfig,
  CalendarSyncStatus,
  IntroContent,
  SiteSettings,
  SiteSettingsUpdate,
} from "@/lib/types";

type SyncForm = Pick<
  CalendarSyncStatus,
  | "schedule_enabled"
  | "replay_enabled"
  | "schedule"
  | "cookies"
  | "series_id"
  | "schedule_ai_base_url"
  | "schedule_ai_api_key"
  | "schedule_ai_model"
  | "replay_ai_base_url"
  | "replay_ai_api_key"
  | "replay_ai_model"
  | "schedule_prompt"
  | "replay_prompt"
>;

type UploadKind = "avatar" | "hover_avatar" | "favicon" | "background" | "idcard";

interface BilibiliProfileImport {
  name: string;
  avatar: string;
  room_id: string;
  uid: string;
  title: string;
}

function syncFormOf(value: CalendarSyncStatus): SyncForm {
  return {
    schedule_enabled: value.schedule_enabled,
    replay_enabled: value.replay_enabled,
    schedule: value.schedule,
    cookies: value.cookies,
    series_id: value.series_id,
    schedule_ai_base_url: value.schedule_ai_base_url,
    schedule_ai_api_key: value.schedule_ai_api_key,
    schedule_ai_model: value.schedule_ai_model,
    replay_ai_base_url: value.replay_ai_base_url,
    replay_ai_api_key: value.replay_ai_api_key,
    replay_ai_model: value.replay_ai_model,
    schedule_prompt: value.schedule_prompt,
    replay_prompt: value.replay_prompt,
  };
}

export default function AdminSettingsPage() {
  const { can } = useAuth();
  const editable = can("settings:write");
  const profileEditable = can("profile:write");
  const introEditable = can("intro:write");
  const calendarReadable = can("settings:read");
  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [draft, setDraft] = useState<SiteSettingsUpdate>({});
  const [intro, setIntro] = useState<IntroContent | null>(null);
  const [introEnabled, setIntroEnabled] = useState(true);
  const [debutDate, setDebutDate] = useState("");
  const [syncConfig, setSyncConfig] = useState<SyncForm | null>(null);
  const [savedSyncConfig, setSavedSyncConfig] = useState<SyncForm | null>(null);
  const [activity, setActivity] = useState<ActivityConfig | null>(null);
  const [activityFetching, setActivityFetching] = useState(false);
  const [activityPreviewOpen, setActivityPreviewOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<UploadKind | null>(null);
  const [testingAI, setTestingAI] = useState<"schedule" | "replay" | "cookies" | null>(null);
  const [profileImportOpen, setProfileImportOpen] = useState(false);
  const [profileImportLink, setProfileImportLink] = useState("");
  const [profileImport, setProfileImport] = useState<BilibiliProfileImport | null>(null);
  const [profileImportLoading, setProfileImportLoading] = useState(false);

  const load = useCallback(async () => {
    try {
      const current = await api<SiteSettings>("/admin/settings");
      setSettings(current);
      setIntro(current.intro);
      setIntroEnabled(current.intro_enabled);
      setDebutDate(current.debut_date);
      setActivity(current.activity);
      setDraft({});
      if (calendarReadable) {
        const sync = await api<CalendarSyncStatus>("/admin/calendar/sync");
        setSyncConfig(syncFormOf(sync));
        setSavedSyncConfig(syncFormOf(sync));
      } else {
        setSyncConfig(null);
        setSavedSyncConfig(null);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败");
    }
  }, [calendarReadable]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (saving || !settings || !intro || !activity) return;
    setSaving(true);
    let updated = settings;
    try {
      if (Object.keys(draft).length && (profileEditable || editable)) {
        updated = await api<SiteSettings>("/admin/settings", {
          method: "PATCH",
          body: draft,
        });
      }
      if (introDirty && introEditable) {
        const updatedIntro = await api<IntroContent>("/admin/settings/intro", {
          method: "PATCH",
          body: { ...intro, enabled: introEnabled, debut_date: debutDate },
        });
        updated = {
          ...updated,
          intro: updatedIntro,
          intro_enabled: introEnabled,
          debut_date: debutDate,
        };
      }
      if (activityDirty && editable) {
        const updatedActivity = await api<ActivityConfig>("/admin/settings/activity", {
          method: "PUT",
          body: {
            enabled: activity.enabled,
            button_text: activity.button_text,
            show_delay_seconds: activity.show_delay_seconds,
            restore_filter_on_open: activity.restore_filter_on_open,
            link: activity.link,
          },
        });
        updated = { ...updated, activity: updatedActivity };
      }
      if (syncDirty && syncConfig && editable) {
        await api<CalendarSyncStatus>("/admin/calendar/sync", {
          method: "PUT",
          body: syncConfig,
        });
      }
      window.dispatchEvent(new CustomEvent("songlist:settings-updated", { detail: { title: updated.title } }));
      setSettings(updated);
      setIntro(updated.intro);
      setIntroEnabled(updated.intro_enabled);
      setDebutDate(updated.debut_date);
      setActivity(updated.activity);
      setDraft({});
      setSavedSyncConfig(syncConfig);
      toast.success("配置已保存");
    } catch (err) {
      await load();
      toast.error(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const uploadImage = (kind: UploadKind) => {
    if (uploading) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/webp";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setUploading(kind);
      try {
        const body = new FormData();
        body.append("file", file);
        const endpoint =
          kind === "background"
            ? "/admin/settings/background"
            : kind === "idcard"
              ? "/admin/settings/intro/idcard"
              : `/admin/settings/profile/${kind === "hover_avatar" ? "hover-avatar" : kind}`;
        const result = await api<{ filename: string }>(endpoint, {
          method: "POST",
          body,
        });
        if (kind === "idcard") {
          setIntro((prev) => (prev ? { ...prev, idcard_image: result.filename } : prev));
        } else if (kind === "background") {
          setDraft((prev) => ({ ...prev, background_image: result.filename }));
        } else if (kind === "favicon") {
          setDraft((prev) => ({ ...prev, favicon_image: result.filename }));
        } else {
          patchProfile({ [kind]: result.filename });
        }
        toast.success("图片已上传，点击右上角保存后生效");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "上传失败");
      } finally {
        setUploading(null);
      }
    };
    input.click();
  };

  if (error) return <ErrorBox message={error} />;
  if (!settings || !intro || !activity) return <Loading />;

  const title = draft.title ?? settings.title;
  const profile = draft.profile ?? settings.profile;
  const songlist = draft.songlist ?? settings.songlist;
  const calendar = draft.calendar ?? settings.calendar;
  const backgroundImage = draft.background_image ?? settings.background_image;
  const siteDirty = Object.keys(draft).length > 0;
  const introDirty =
    intro.title !== settings.intro.title ||
    intro.body !== settings.intro.body ||
    intro.idcard_image !== settings.intro.idcard_image ||
    introEnabled !== settings.intro_enabled ||
    debutDate !== settings.debut_date;
  const syncDirty =
    JSON.stringify(syncConfig) !== JSON.stringify(savedSyncConfig);
  const activityDirty =
    activity.enabled !== settings.activity.enabled ||
    activity.button_text !== settings.activity.button_text ||
    activity.show_delay_seconds !== settings.activity.show_delay_seconds ||
    activity.restore_filter_on_open !== settings.activity.restore_filter_on_open ||
    activity.link !== settings.activity.link;
  const dirty = siteDirty || introDirty || syncDirty || activityDirty;
  const activityPreviewReady = activity.content !== null && activity.link === settings.activity.link;

  const patchProfile = (patch: Partial<typeof profile>) =>
    setDraft((prev) => ({ ...prev, profile: { ...profile, ...patch } }));
  const patchSonglist = (patch: Partial<typeof songlist>) =>
    setDraft((prev) => ({ ...prev, songlist: { ...songlist, ...patch } }));
  const patchCalendar = (patch: Partial<typeof calendar>) =>
    setDraft((prev) => ({ ...prev, calendar: { ...calendar, ...patch } }));
  const patchSync = (patch: Partial<SyncForm>) =>
    setSyncConfig((prev) => (prev ? { ...prev, ...patch } : prev));

  const parseProfileImport = async () => {
    if (!profileImportLink.trim() || profileImportLoading) return;
    setProfileImportLoading(true);
    setProfileImport(null);
    try {
      const result = await api<BilibiliProfileImport>("/admin/settings/profile/import-bilibili", {
        method: "POST",
        body: { link: profileImportLink },
      });
      setProfileImport(result);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "解析 B 站资料失败");
    } finally {
      setProfileImportLoading(false);
    }
  };

  const applyProfileImport = () => {
    if (!profileImport) return;
    patchProfile({
      avatar: profileImport.avatar,
      name: profileImport.name,
      room_id: profileImport.room_id,
      uid: profileImport.uid,
    });
    setDraft((previous) => ({ ...previous, title: profileImport.title }));
    setProfileImportOpen(false);
    toast.success("资料已填入配置草稿，点击保存后生效");
  };

  const testAI = async (pipeline: "schedule" | "replay") => {
    if (!syncConfig || testingAI) return;
    setTestingAI(pipeline);
    try {
      const result = await api<{ ok: boolean; message: string }>(
        `/admin/calendar/sync/test-ai/${pipeline}`,
        {
          method: "POST",
          body: {
            [`${pipeline}_ai_base_url`]: syncConfig[`${pipeline}_ai_base_url`],
            [`${pipeline}_ai_api_key`]: syncConfig[`${pipeline}_ai_api_key`],
            [`${pipeline}_ai_model`]: syncConfig[`${pipeline}_ai_model`],
          },
        },
      );
      if (result.ok) toast.success(result.message);
      else toast.error(result.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "AI 测试失败");
    } finally {
      setTestingAI(null);
    }
  };

  const testCookies = async () => {
    if (!syncConfig || testingAI) return;
    setTestingAI("cookies");
    try {
      const result = await api<{ ok: boolean; message: string }>(
        "/admin/calendar/sync/test-cookies",
        { method: "POST", body: { cookies: syncConfig.cookies } },
      );
      if (result.ok) toast.success(result.message);
      else toast.error(result.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Cookies 测试失败");
    } finally {
      setTestingAI(null);
    }
  };

  const refreshActivity = async () => {
    if (!activity || !editable || activityFetching || !activity.link.trim()) return;
    setActivityFetching(true);
    try {
      const result = await api<ActivityConfig>("/admin/settings/activity", {
        method: "PUT",
        body: {
          enabled: activity.enabled,
          button_text: activity.button_text,
          show_delay_seconds: activity.show_delay_seconds,
          restore_filter_on_open: activity.restore_filter_on_open,
          link: activity.link,
          refresh: true,
        },
      });
      setActivity(result);
      setSettings((previous) => (previous ? { ...previous, activity: result } : previous));
      toast.success("动态已读取并保存到本地");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "读取动态失败");
    } finally {
      setActivityFetching(false);
    }
  };

  return (
    <>
      <PageHeader
        title="站点配置"
        description={profileEditable || introEditable ? undefined : "只读：当前账号没有可修改的站点配置。"}
        actions={
          editable || profileEditable || introEditable ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-activity-preview-button
                disabled={!activityPreviewReady || activityFetching}
                title={activityPreviewReady ? "使用当前配置草稿预览" : "请先读取并保存当前链接的动态内容"}
                onClick={() => setActivityPreviewOpen(true)}
                className="rounded-xl border border-border px-3.5 py-2 text-sm transition-colors hover:bg-muted disabled:opacity-40"
              >
                预览
              </button>
              <button
                type="button"
                onClick={save}
                disabled={saving || !dirty || uploading !== null || activityFetching}
                className="flex items-center gap-1.5 rounded-xl bg-brand-strong px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90 disabled:opacity-40"
              >
                {saving ? <RefreshDouble className="size-4 animate-spin" /> : <FloppyDisk className="size-4" />}
                保存{dirty ? "（有未保存的修改）" : ""}
              </button>
            </div>
          ) : null
        }
      />

      <div className="flex flex-col gap-5">
        <Card>
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="font-semibold">基本信息</h2>
            {profileEditable ? (
              <button
                type="button"
                onClick={() => {
                  setProfileImportLink("");
                  setProfileImport(null);
                  setProfileImportOpen(true);
                }}
                className="shrink-0 rounded-xl border border-border px-3 py-2 text-sm transition-colors hover:bg-muted"
              >
                从B站链接导入
              </button>
            ) : null}
          </div>
          <div className="mb-4 grid gap-3 lg:grid-cols-3">
            <AvatarField
              label="主播头像"
              description="公开页的主头像"
              src={profile.avatar ? assetUrl(profile.avatar) : ""}
              emptyText="未设置"
              busy={uploading === "avatar"}
              disabled={!profileEditable || uploading !== null}
              onUpload={() => uploadImage("avatar")}
              onClear={() => patchProfile({ avatar: "" })}
              clearable={false}
            />
            <AvatarField
              label="主播头像（鼠标悬浮）"
              description="留空时悬浮不改变主头像"
              src={profile.hover_avatar ? assetUrl(profile.hover_avatar) : ""}
              emptyText="未配置"
              busy={uploading === "hover_avatar"}
              disabled={!profileEditable || uploading !== null}
              onUpload={() => uploadImage("hover_avatar")}
              onClear={() => patchProfile({ hover_avatar: "" })}
              clearable
            />
            <AvatarField
              label="网站图标（Favicon）"
              description="留空时使用主播头像；如果主播头像也未设置，则使用默认图标。"
              src={
                draft.favicon_image !== undefined
                  ? draft.favicon_image
                    ? assetUrl(draft.favicon_image)
                    : profile.avatar
                      ? assetUrl(profile.avatar)
                      : ""
                  : settings.favicon_image
                    ? assetUrl(settings.favicon_image)
                    : profile.avatar
                      ? assetUrl(profile.avatar)
                      : ""
              }
              emptyText="使用默认"
              busy={uploading === "favicon"}
              disabled={!profileEditable || uploading !== null}
              onUpload={() => uploadImage("favicon")}
              onClear={() => setDraft((previous) => ({ ...previous, favicon_image: "" }))}
              clearable={Boolean(draft.favicon_image || settings.favicon_image)}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="站点标题">
              <input
                disabled={!profileEditable}
                value={title}
                onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
                className={inputClass}
              />
            </Field>
            <Field label="主播名称">
              <input
                disabled={!profileEditable}
                value={profile.name}
                onChange={(e) => patchProfile({ name: e.target.value })}
                className={inputClass}
              />
            </Field>
            <Field label="直播间房间号">
              <input
                disabled={!profileEditable}
                value={profile.room_id}
                onChange={(e) => patchProfile({ room_id: e.target.value })}
                className={inputClass}
              />
            </Field>
            <Field label="主播UID">
              <input
                disabled={!profileEditable}
                value={profile.uid}
                onChange={(e) => patchProfile({ uid: e.target.value })}
                className={inputClass}
              />
            </Field>
            <Field label="歌曲复制指令" hint="$ 为歌名占位符">
              <input
                disabled={!profileEditable}
                value={songlist.command}
                onChange={(e) => patchSonglist({ command: e.target.value })}
                className={inputClass}
                placeholder="点歌 $"
              />
            </Field>
          </div>
          <div className="pt-1">
            <Toggle
              label="是否展示Github挂件"
              checked={draft.github_enabled ?? settings.github_enabled}
              disabled={!profileEditable}
              onChange={(checked) => setDraft((previous) => ({ ...previous, github_enabled: checked }))}
            />
          </div>
        </Card>

        <Card>
          <SectionHead title="背景配置" />
          <div className="flex flex-col gap-3">
            <BackgroundPreview
              src={backgroundImage ? assetUrl(backgroundImage) : assetUrl(SCENE_BACKGROUND.base)}
              introEnabled={introEnabled}
            />
            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              <p>开启介绍页：推荐 5120 × 1390 像素</p>
              <p>关闭介绍页：推荐 3200 × 868 像素</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!editable || uploading !== null}
                onClick={() => uploadImage("background")}
                className="flex items-center gap-1.5 rounded-xl border border-border px-3.5 py-2 text-sm transition-colors hover:bg-muted disabled:opacity-40"
              >
                {uploading === "background" ? <RefreshDouble className="size-4 animate-spin" /> : null}
                {uploading === "background" ? "上传中…" : "更改背景图"}
              </button>
              {backgroundImage ? (
                <button
                  type="button"
                  disabled={!editable || uploading !== null}
                  onClick={() => setDraft((prev) => ({ ...prev, background_image: "" }))}
                  className="rounded-xl border border-border px-3.5 py-2 text-sm transition-colors hover:bg-muted disabled:opacity-40"
                >
                  恢复默认背景
                </button>
              ) : null}
            </div>
          </div>
        </Card>

        <Card>
          <SectionHead title="介绍页配置" />
          <div className="flex flex-col gap-3">
            <Toggle
              label="是否开启介绍页"
              checked={introEnabled}
              disabled={!introEditable}
              onChange={setIntroEnabled}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="介绍标题">
                <input
                  disabled={!introEditable}
                  value={intro.title}
                  onChange={(e) => setIntro({ ...intro, title: e.target.value })}
                  className={inputClass}
                />
              </Field>
              <Field label="出道日期" hint="留空则不显示出道天数">
                <div className="flex gap-2">
                  <DateField
                    value={debutDate}
                    onChange={setDebutDate}
                    disabled={!introEditable}
                    className="flex-1"
                  />
                  {introEditable && debutDate ? (
                    <button
                      type="button"
                      onClick={() => setDebutDate("")}
                      className="shrink-0 rounded-xl border border-border px-3 text-xs transition-colors hover:bg-muted"
                    >
                      清除
                    </button>
                  ) : null}
                </div>
              </Field>
            </div>
            <div className="grid gap-3 lg:grid-cols-3" data-idcard-field>
              <AvatarField
                label="标题右侧名片图片"
                description="留空则不展示，点击可查看大图"
                src={intro.idcard_image ? assetUrl(intro.idcard_image) : ""}
                emptyText="未设置"
                busy={uploading === "idcard"}
                disabled={!introEditable || uploading !== null}
                onUpload={() => uploadImage("idcard")}
                onClear={() => setIntro({ ...intro, idcard_image: "" })}
                clearable
              />
            </div>
            <Field label="介绍正文" hint="每行一段">
              <textarea
                disabled={!introEditable}
                rows={5}
                value={intro.body}
                onChange={(e) => setIntro({ ...intro, body: e.target.value })}
                className={`${inputClass} resize-y leading-relaxed`}
              />
            </Field>
            {!introEditable ? (
              <p className="text-xs text-muted-foreground">只有 Admin 及以上可以修改介绍页配置</p>
            ) : null}
          </div>
        </Card>

        <Card>
          <SectionHead title="活动配置" />
          <div className="flex flex-col gap-3" data-activity-config>
            <Toggle
              label="是否展示活动按钮"
              checked={activity.enabled}
              disabled={!editable || activityFetching}
              onChange={(checked) => setActivity({ ...activity, enabled: checked })}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="活动按钮文案">
                <input
                  disabled={!editable || activityFetching}
                  value={activity.button_text}
                  maxLength={30}
                  onChange={(event) => setActivity({ ...activity, button_text: event.target.value })}
                  className={inputClass}
                />
              </Field>
              <Field label="B站动态链接">
                <input
                  type="url"
                  disabled={!editable || activityFetching}
                  value={activity.link}
                  placeholder="https://www.bilibili.com/opus/..."
                  autoComplete="url"
                  spellCheck={false}
                  onChange={(event) => setActivity({ ...activity, link: event.target.value })}
                  className={inputClass}
                />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="活动按钮显示时间（秒）" hint="0 表示直接显示活动按钮">
                <input
                  type="number"
                  min={0}
                  max={3600}
                  step={1}
                  disabled={!editable || activityFetching}
                  value={activity.show_delay_seconds}
                  onChange={(event) => {
                    const value = event.target.valueAsNumber;
                    setActivity({ ...activity, show_delay_seconds: Number.isFinite(value) ? value : 0 });
                  }}
                  className={inputClass}
                />
              </Field>
            </div>
            <div className="pt-1" data-restore-filter-row>
              <Toggle
                label="打开对话框后恢复为筛选按钮"
                checked={activity.restore_filter_on_open}
                disabled={!editable || activityFetching}
                onChange={(checked) => setActivity({ ...activity, restore_filter_on_open: checked })}
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={!editable || activityFetching || !activity.link.trim()}
                onClick={() => void refreshActivity()}
                className="flex items-center gap-1.5 rounded-xl border border-border px-3.5 py-2 text-sm transition-colors hover:bg-muted disabled:opacity-40"
              >
                {activityFetching ? <RefreshDouble className="size-4 animate-spin" /> : null}
                {activityFetching ? "读取中…" : "读取并保存动态"}
              </button>
            </div>
          </div>
        </Card>

        <Card>
          <SectionHead title="日历页配置" />
          <Tabs.Root defaultValue="general" className="flex flex-col gap-5">
            <Tabs.List className="inline-flex w-full flex-wrap gap-1 rounded-xl bg-tint-slate/70 p-1 sm:w-fit">
              <Tabs.Tab value="general" className={tabClass}>日历页通用</Tabs.Tab>
              <Tabs.Tab value="schedule" className={tabClass}>日历自动更新</Tabs.Tab>
              <Tabs.Tab value="replay" className={tabClass}>回放自动更新</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="general" className="flex flex-col gap-3 outline-none">
              <div>
                <Toggle
                  label="是否开启日历页"
                  checked={calendar.public_enabled}
                  disabled={!editable}
                  onChange={(checked) => patchCalendar({ public_enabled: checked })}
                />
              </div>
              <Field label="日历名称">
                <input
                  disabled={!editable}
                  value={calendar.name}
                  onChange={(e) => patchCalendar({ name: e.target.value })}
                  className={inputClass}
                />
              </Field>
            </Tabs.Panel>
            {syncConfig ? (
              <>
                <Tabs.Panel value="schedule" className="flex flex-col gap-4 outline-none">
                  <Toggle
                    label="开启日历自动更新"
                    checked={syncConfig.schedule_enabled}
                    disabled={!editable}
                    onChange={(checked) => patchSync({ schedule_enabled: checked })}
                  />
                  <Field label="自动更新时间">
                    <select
                      disabled={!editable}
                      value={syncConfig.schedule}
                      onChange={(e) => patchSync({ schedule: e.target.value as SyncForm["schedule"] })}
                      className={inputClass}
                    >
                      <option value="00:00">每天00:00</option>
                      <option value="12:00">每天12:00</option>
                      <option value="both">每天00:00和12:00</option>
                    </select>
                  </Field>
                  <Field label="BiliBili Cookies">
                    <textarea
                      disabled={!editable}
                      value={syncConfig.cookies}
                      onChange={(e) => patchSync({ cookies: e.target.value })}
                      rows={3}
                      spellCheck={false}
                      className={`${inputClass} resize-y font-mono leading-relaxed [-webkit-text-security:disc]`}
                    />
                    <button
                      type="button"
                      disabled={!editable || testingAI !== null}
                      onClick={() => void testCookies()}
                      className="mt-1 w-fit rounded-xl border border-border px-3 py-1.5 text-sm transition-colors hover:bg-muted disabled:opacity-50"
                    >
                      {testingAI === "cookies" ? "测试中…" : "测试Cookies"}
                    </button>
                  </Field>
                  <AiConfigFields
                    baseUrl={syncConfig.schedule_ai_base_url}
                    apiKey={syncConfig.schedule_ai_api_key}
                    model={syncConfig.schedule_ai_model}
                    prompt={syncConfig.schedule_prompt}
                    disabled={!editable}
                    onChange={(patch) => patchSync(patch)}
                    fields={{ baseUrl: "schedule_ai_base_url", apiKey: "schedule_ai_api_key", model: "schedule_ai_model", prompt: "schedule_prompt" }}
                  />
                  <div className="flex justify-start">
                    <button
                      type="button"
                      disabled={!editable || testingAI !== null}
                      onClick={() => void testAI("schedule")}
                      className="flex items-center gap-1.5 rounded-xl border border-border px-3.5 py-2 text-sm transition-colors hover:bg-muted disabled:opacity-50"
                    >
                      {testingAI === "schedule" ? <RefreshDouble className="size-4 animate-spin" /> : null}
                      {testingAI === "schedule" ? "测试中…" : "测试AI"}
                    </button>
                  </div>
                </Tabs.Panel>
                <Tabs.Panel value="replay" className="flex flex-col gap-4 outline-none">
                  <Toggle
                    label="开启回放自动更新"
                    checked={syncConfig.replay_enabled}
                    disabled={!editable}
                    onChange={(checked) => patchSync({ replay_enabled: checked })}
                  />
                  <Field label="回放合集编号">
                    <input
                      disabled={!editable}
                      value={syncConfig.series_id}
                      onChange={(e) => patchSync({ series_id: e.target.value })}
                      className={inputClass}
                    />
                  </Field>
                  <AiConfigFields
                    baseUrl={syncConfig.replay_ai_base_url}
                    apiKey={syncConfig.replay_ai_api_key}
                    model={syncConfig.replay_ai_model}
                    prompt={syncConfig.replay_prompt}
                    disabled={!editable}
                    onChange={(patch) => patchSync(patch)}
                    fields={{ baseUrl: "replay_ai_base_url", apiKey: "replay_ai_api_key", model: "replay_ai_model", prompt: "replay_prompt" }}
                  />
                  <div className="flex justify-start">
                    <button
                      type="button"
                      disabled={!editable || testingAI !== null}
                      onClick={() => void testAI("replay")}
                      className="flex items-center gap-1.5 rounded-xl border border-border px-3.5 py-2 text-sm transition-colors hover:bg-muted disabled:opacity-50"
                    >
                      {testingAI === "replay" ? <RefreshDouble className="size-4 animate-spin" /> : null}
                      {testingAI === "replay" ? "测试中…" : "测试AI"}
                    </button>
                  </div>
                </Tabs.Panel>
              </>
            ) : (
              <Tabs.Panel value="schedule" className="outline-none">
                <p className="text-sm text-muted-foreground">当前角色没有查看日历同步配置的权限</p>
              </Tabs.Panel>
            )}
            {!syncConfig ? (
              <Tabs.Panel value="replay" className="outline-none">
                <p className="text-sm text-muted-foreground">当前角色没有查看日历同步配置的权限</p>
              </Tabs.Panel>
            ) : null}
          </Tabs.Root>
        </Card>
      </div>

      <Dialog open={profileImportOpen} onOpenChange={setProfileImportOpen}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-none overflow-y-auto sm:w-[65vw] sm:max-w-none max-h-[85vh]">
          <DialogHeader>
            <DialogTitle>从B站链接导入</DialogTitle>
            <DialogDescription>支持 B 站个人主页或直播间链接。</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <Field label="B站链接">
              <input
                type="url"
                value={profileImportLink}
                onChange={(event) => {
                  setProfileImportLink(event.target.value);
                  setProfileImport(null);
                }}
                placeholder="https://space.bilibili.com/UID"
                className={inputClass}
                autoComplete="url"
              />
            </Field>
            {profileImport ? (
              <div className="rounded-xl border border-border bg-tint-slate/40 p-4">
                <p className="mb-3 text-sm font-medium">预览</p>
                <div className="flex items-center gap-3">
                  <img
                    src={assetUrl(profileImport.avatar)}
                    alt="主播头像预览"
                    className="size-14 rounded-full border border-border object-cover"
                  />
                  <div className="min-w-0 text-sm">
                    <p className="truncate font-medium">{profileImport.name}</p>
                    <p className="text-muted-foreground">站点标题：{profileImport.title}</p>
                  </div>
                </div>
                <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                  <dt className="text-muted-foreground">房间号</dt>
                  <dd>{profileImport.room_id || "未关联直播间"}</dd>
                  <dt className="text-muted-foreground">UID</dt>
                  <dd>{profileImport.uid}</dd>
                </dl>
              </div>
            ) : null}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={profileImportLoading}
                onClick={() => setProfileImportOpen(false)}
                className="rounded-xl border border-border px-3.5 py-2 text-sm transition-colors hover:bg-muted disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={profileImportLoading || (!profileImport && !profileImportLink.trim())}
                onClick={() => void (profileImport ? applyProfileImport() : parseProfileImport())}
                className="flex items-center gap-1.5 rounded-xl bg-brand-strong px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90 disabled:opacity-50"
              >
                {profileImportLoading ? <RefreshDouble className="size-4 animate-spin" /> : null}
                {profileImportLoading ? "解析中…" : profileImport ? "应用" : "解析"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <ActivityDialog activity={activity} open={activityPreviewOpen} onOpenChange={setActivityPreviewOpen} />
    </>
  );
}

const inputClass =
  "t-input w-full rounded-xl border border-border bg-white px-3 py-2 text-sm outline-none transition-colors focus:border-brand focus:ring-4 focus:ring-brand/15 disabled:cursor-not-allowed disabled:bg-tint-slate/50 disabled:text-muted-foreground";

const tabClass =
  "rounded-lg px-3 py-2 text-sm text-muted-foreground outline-none transition-colors hover:bg-white/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand data-[active]:bg-white data-[active]:font-medium data-[active]:text-foreground data-[active]:shadow-sm";

function SectionHead({ title }: { title: string }) {
  return <h2 className="mb-4 font-semibold">{title}</h2>;
}

function AiConfigFields({
  baseUrl,
  apiKey,
  model,
  prompt,
  disabled,
  onChange,
  fields,
}: {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  disabled: boolean;
  onChange: (patch: Partial<SyncForm>) => void;
  fields: {
    baseUrl: "schedule_ai_base_url" | "replay_ai_base_url";
    apiKey: "schedule_ai_api_key" | "replay_ai_api_key";
    model: "schedule_ai_model" | "replay_ai_model";
    prompt: "schedule_prompt" | "replay_prompt";
  };
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="AI Base URL">
          <input
            type="url"
            disabled={disabled}
            value={baseUrl}
            onChange={(e) => onChange({ [fields.baseUrl]: e.target.value })}
            className={inputClass}
            autoComplete="url"
          />
          <span className="text-xs text-muted-foreground">示例：https://api.example.com/v1</span>
        </Field>
        <Field label="AI 模型">
          <input
            disabled={disabled}
            value={model}
            onChange={(e) => onChange({ [fields.model]: e.target.value })}
            className={inputClass}
            placeholder="模型 ID"
            autoComplete="off"
          />
        </Field>
      </div>
      <Field label="AI API Key">
        <input
          type="password"
          disabled={disabled}
          value={apiKey}
          onChange={(e) => onChange({ [fields.apiKey]: e.target.value })}
          className={inputClass}
          autoComplete="off"
        />
      </Field>
      <Field label="AI 提示词" hint="$name 会替换为当前主播名称，修改后保存生效">
        <textarea
          disabled={disabled}
          rows={10}
          value={prompt}
          onChange={(e) => onChange({ [fields.prompt]: e.target.value })}
          className={`${inputClass} resize-y font-mono text-xs leading-relaxed`}
          spellCheck={false}
        />
      </Field>
    </div>
  );
}

function BackgroundPreview({
  src,
  introEnabled,
}: {
  src: string;
  introEnabled: boolean;
}) {
  const preview = fixedLayoutPreview(introEnabled);

  return (
    <div
      className="relative w-full overflow-hidden rounded-xl border border-border bg-tint-slate"
      style={{ aspectRatio: "3200 / 868" }}
      data-intro-enabled={introEnabled}
      data-layout-ready="true"
    >
      <img src={src} alt="当前背景预览" className="h-full w-full object-cover" />
      <div
        className="absolute rounded-lg border-2 border-white/90 bg-white/10 shadow-[0_0_0_1px_rgba(15,23,42,0.25)]"
        style={{
          left: `${preview.songlist.left}%`,
          top: `${preview.songlist.top}%`,
          width: `${preview.songlist.width}%`,
          height: `${preview.songlist.height}%`,
        }}
        data-preview-region="songlist"
      >
        <span className="absolute top-2 left-2 rounded-md bg-black/50 px-2 py-0.5 text-xs text-white">
          歌单页
        </span>
      </div>
      {preview.intro ? (
        <div
          className="absolute rounded-lg border-2 border-white/90 bg-white/10 shadow-[0_0_0_1px_rgba(15,23,42,0.25)]"
          style={{
            left: `${preview.intro.left}%`,
            top: `${preview.intro.top}%`,
            width: `${preview.intro.width}%`,
            height: `${preview.intro.height}%`,
          }}
          data-preview-region="intro"
        >
          <span className="absolute top-2 left-2 rounded-md bg-black/50 px-2 py-0.5 text-xs text-white">
            介绍页
          </span>
        </div>
      ) : null}
    </div>
  );
}

function AvatarField({
  label,
  description,
  src,
  emptyText,
  busy,
  disabled,
  onUpload,
  onClear,
  clearable,
}: {
  label: string;
  description: string;
  src: string;
  emptyText: string;
  busy: boolean;
  disabled: boolean;
  onUpload: () => void;
  onClear: () => void;
  clearable: boolean;
}) {
  return (
    <div className="rounded-xl border border-border p-3" data-avatar-label={label}>
      <div className="flex items-center gap-3">
        {src ? (
          <img
            src={src}
            alt={label}
            className="size-14 shrink-0 rounded-full border border-border object-cover"
          />
        ) : (
          <div className="flex size-14 shrink-0 items-center justify-center rounded-full bg-tint-slate text-xs text-muted-foreground">
            {emptyText}
          </div>
        )}
        <div className="min-w-0">
          <p className="text-sm font-medium">{label}</p>
          <p className="mt-1 text-xs text-muted-foreground">{description}</p>
        </div>
      </div>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={onUpload}
          className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs transition-colors hover:bg-muted disabled:opacity-40"
        >
          {busy ? <RefreshDouble className="size-3.5 animate-spin" /> : null}
          {busy ? "上传中…" : "上传图片"}
        </button>
        {src && clearable ? (
          <button
            type="button"
            disabled={disabled}
            onClick={onClear}
            className="rounded-lg border border-border px-2.5 py-1.5 text-xs transition-colors hover:bg-muted disabled:opacity-40"
          >
            清除
          </button>
        ) : null}
      </div>
    </div>
  );
}

function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-10 items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 accent-[var(--brand-strong)]"
      />
      {label}
    </label>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">
        {label}
        {hint ? <span className="ml-1.5 font-normal text-muted-foreground/70">{hint}</span> : null}
      </span>
      {children}
    </label>
  );
}
