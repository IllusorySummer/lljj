"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FloppyDisk, LogOut, RefreshDouble } from "iconoir-react";
import { toast } from "sonner";

import { Card, PageHeader } from "@/components/admin/shell";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { ROLE_LABELS, type MeResponse } from "@/lib/types";

export default function AccountPage() {
  const router = useRouter();
  const { user, capabilities, refresh, logout } = useAuth();
  const [nickname, setNickname] = useState(user?.nickname ?? "");
  const [busy, setBusy] = useState(false);

  const [syncedFrom, setSyncedFrom] = useState(user?.nickname ?? null);
  if (user && user.nickname !== syncedFrom) {
    setSyncedFrom(user.nickname);
    setNickname(user.nickname);
  }

  if (!user || !capabilities) return null;

  const canRename = capabilities.can_rename_self;
  const dirty = nickname.trim() !== user.nickname && nickname.trim().length > 0;

  const save = async () => {
    if (busy || !dirty) return;
    setBusy(true);
    try {
      const result = await api<MeResponse>("/auth/me", {
        method: "PATCH",
        body: { nickname: nickname.trim() },
      });
      await refresh();
      setNickname(result.user.nickname);
      toast.success("昵称已更新");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="我的账号" />

      <div className="max-w-xl">
        <Card>
          <h2 className="mb-4 font-semibold">昵称</h2>

          {canRename ? (
            <div className="flex gap-2">
              <input
                value={nickname}
                onChange={(event) => setNickname(event.target.value)}
                className="t-input flex-1 rounded-xl border border-border bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15"
              />
              <button
                type="button"
                onClick={save}
                disabled={busy || !dirty}
                className="flex items-center gap-1.5 rounded-xl bg-brand-strong px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90 disabled:opacity-40"
              >
                {busy ? (
                  <RefreshDouble className="size-3.5 animate-spin" />
                ) : (
                  <FloppyDisk className="size-3.5" />
                )}
                保存
              </button>
            </div>
          ) : (
            <p className="rounded-xl bg-tint-slate/70 px-3 py-2.5 text-sm font-medium">
              {user.nickname}
            </p>
          )}

          <div className="mt-5 flex items-center gap-3 border-t border-border/70 pt-4">
            <span className="flex size-10 items-center justify-center rounded-full bg-gradient-to-br from-brand-strong to-brand text-base font-semibold text-white">
              {user.nickname.slice(0, 1)}
            </span>
            <div>
              <p className="flex items-center gap-1.5 font-medium">
                {user.nickname}
              </p>
              <p className="text-xs text-muted-foreground">
                {ROLE_LABELS[user.role]}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={async () => {
              await logout();
              router.replace("/login/");
            }}
            className="mt-4 flex w-full items-center justify-center gap-1.5 rounded-xl border border-border px-4 py-2 text-sm text-muted-foreground transition-colors hover:bg-tint-rose hover:text-red-800"
          >
            <LogOut className="size-4" />
            退出登录
          </button>
        </Card>
      </div>
    </>
  );
}
