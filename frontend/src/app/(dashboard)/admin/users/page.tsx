"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle, Copy, Eye, Key, Plus, RefreshDouble, SwitchOff, Trash } from "iconoir-react";
import { toast } from "sonner";

import { ErrorBox, Loading, PageHeader } from "@/components/admin/shell";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, copyText } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { ROLE_LABELS, type Role, type User } from "@/lib/types";
import { cn } from "@/lib/utils";

interface UsersResponse {
  users: User[];
  manageable_roles: Role[];
}

export default function AdminUsersPage() {
  const { user: me, canManageRole } = useAuth();
  const [data, setData] = useState<UsersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [revealed, setRevealed] = useState<User | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<UsersResponse>("/admin/users"));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (id: string, fn: () => Promise<unknown>, success: string) => {
    setBusy(id);
    try {
      await fn();
      toast.success(success);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy(null);
    }
  };

  if (error) return <ErrorBox message={error} />;
  if (!data) return <Loading />;

  const creatable = data.manageable_roles;

  return (
    <>
      <PageHeader
        title="账号管理"
        actions={
          creatable.length ? (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="flex items-center gap-1.5 rounded-xl bg-brand-strong px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90"
            >
              <Plus className="size-4" />
              创建账号
            </button>
          ) : null
        }
      />

      <div className="overflow-hidden rounded-2xl border border-border/70 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b bg-tint-slate/60 font-semibold text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 text-left">昵称</th>
                <th className="px-3 py-2.5 text-left">身份</th>
                <th className="px-3 py-2.5 text-left">状态</th>
                <th className="w-40 px-4 py-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {data.users.map((user) => {
                const isSelf = user.id === me?.id;
                const manageable = !isSelf && canManageRole(user.role) && !user.is_builtin;
                return (
                  <tr
                    key={user.id}
                    className="border-b border-border/40 font-medium transition-colors last:border-0 hover:bg-tint-green/40"
                  >
                    <td className="px-4 py-2.5">
                      <span className="font-medium">{user.nickname}</span>
                      {isSelf ? (
                        <span className="ml-2 rounded-md bg-tint-green px-1.5 py-0.5 text-brand-ink">
                          你自己
                        </span>
                      ) : null}
                      {user.note ? (
                        <p className="mt-0.5 text-muted-foreground">
                          {user.note}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={cn(
                          "rounded-md px-1.5 py-0.5",
                          user.role === "system_admin"
                            ? "bg-tint-green-deep text-brand-ink"
                            : user.role === "admin"
                              ? "bg-tint-green text-brand-ink"
                              : "bg-tint-green text-green-900",
                        )}
                      >
                        {ROLE_LABELS[user.role]}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      {user.active ? (
                        <span className="text-green-700">正常</span>
                      ) : (
                        <span className="text-red-700">已停用</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex justify-end gap-1">
                        {isSelf || manageable ? (
                          <button
                            type="button"
                            title="查看密钥"
                            disabled={busy === user.id}
                            onClick={() =>
                              act(
                                user.id,
                                async () =>
                                  setRevealed(
                                    await api<User>(`/admin/users/${user.id}/key`),
                                  ),
                                "密钥已显示",
                              )
                            }
                            className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-tint-green hover:text-brand-ink disabled:opacity-40"
                          >
                            <Eye className="size-3.5" />
                          </button>
                        ) : null}

                        {manageable ? (
                          <>
                            <button
                              type="button"
                              title="重置密钥"
                              disabled={busy === user.id}
                              onClick={() => {
                                if (
                                  !window.confirm(
                                    `重置「${user.nickname}」的密钥？该账号会立刻被登出，旧密钥作废。`,
                                  )
                                )
                                  return;
                                void act(
                                  user.id,
                                  async () =>
                                    setRevealed(
                                      await api<User>(
                                        `/admin/users/${user.id}/rotate-key`,
                                        { method: "POST" },
                                      ),
                                    ),
                                  "密钥已重置",
                                );
                              }}
                              className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-tint-amber hover:text-amber-800 disabled:opacity-40"
                            >
                              <Key className="size-3.5" />
                            </button>

                            <button
                              type="button"
                              title={user.active ? "停用" : "启用"}
                              disabled={busy === user.id}
                              onClick={() =>
                                act(
                                  user.id,
                                  () =>
                                    api(`/admin/users/${user.id}/active`, {
                                      method: "PATCH",
                                      body: { active: !user.active },
                                    }),
                                  user.active ? "已停用" : "已启用",
                                )
                              }
                              className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-tint-green hover:text-brand-ink disabled:opacity-40"
                            >
                              <span
                                className="t-icon-swap"
                                data-state={user.active ? "a" : "b"}
                              >
                                <SwitchOff
                                  className="t-icon size-3.5"
                                  data-icon="a"
                                  aria-hidden="true"
                                />
                                <CheckCircle
                                  className="t-icon size-3.5"
                                  data-icon="b"
                                  aria-hidden="true"
                                />
                              </span>
                            </button>

                            <button
                              type="button"
                              title="删除"
                              disabled={busy === user.id}
                              onClick={() => {
                                if (
                                  !window.confirm(
                                    `确定删除「${user.nickname}」？此操作不可撤销。`,
                                  )
                                )
                                  return;
                                void act(
                                  user.id,
                                  () =>
                                    api(`/admin/users/${user.id}`, { method: "DELETE" }),
                                  "已删除",
                                );
                              }}
                              className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-tint-rose hover:text-red-700 disabled:opacity-40"
                            >
                              <Trash className="size-3.5" />
                            </button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <CreateUserDialog
        key={createOpen ? "open" : "closed"}
        open={createOpen}
        onOpenChange={setCreateOpen}
        roles={creatable}
        onCreated={(created) => {
          setRevealed(created);
          void load();
        }}
      />

      <KeyDialog user={revealed} onClose={() => setRevealed(null)} />
    </>
  );
}

function CreateUserDialog({
  open,
  onOpenChange,
  roles,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roles: Role[];
  onCreated: (user: User) => void;
}) {
  const [nickname, setNickname] = useState("");
  const [role, setRole] = useState<Role>(() => roles[0] ?? "manager");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api<User>("/admin/users", {
        method: "POST",
        body: { nickname: nickname.trim(), role, note: note.trim() },
      });
      onOpenChange(false);
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>创建账号</DialogTitle>
          <DialogDescription>
            密钥会自动生成，创建后请复制并交给对方。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">昵称</span>
            <input
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              autoFocus
              placeholder="对方登录后可以自己改"
              className={inputClass}
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">身份</span>
            <div className="flex gap-2" role="group" aria-label="身份">
              {roles.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={role === option}
                  onClick={() => setRole(option)}
                  className={cn(
                    "flex-1 rounded-xl border px-3 py-2 text-sm transition-colors",
                    role === option
                      ? "border-brand-strong bg-brand-strong text-white"
                      : "border-border hover:bg-muted",
                  )}
                >
                  {ROLE_LABELS[option]}
                </button>
              ))}
            </div>
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">备注</span>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="无"
              className={inputClass}
            />
          </label>

          <div className={`t-error-slot${error ? " is-error" : ""}`}>
            <p className="t-error-msg rounded-xl bg-tint-rose px-3 py-2 text-xs text-red-800">
              {error}
            </p>
          </div>

          <DialogFooter>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded-xl border border-border px-4 py-2 text-sm transition-colors hover:bg-muted"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busy || !nickname.trim()}
              className="flex items-center gap-2 rounded-xl bg-brand-strong px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90 disabled:opacity-50"
            >
              {busy ? <RefreshDouble className="size-3.5 animate-spin" /> : null}
              创建
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function KeyDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  return (
    <Dialog open={user !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{user?.nickname} 的密钥</DialogTitle>
          <DialogDescription>
            把这串密钥交给对方，他就能登录后台。请通过私密渠道发送。
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2 rounded-xl border border-border bg-tint-slate/60 px-3 py-2.5">
          <code className="min-w-0 flex-1 text-sm break-all">{user?.key}</code>
          <button
            type="button"
            onClick={async () => {
              const ok = await copyText(user?.key ?? "");
              toast[ok ? "success" : "error"](ok ? "已复制密钥" : "复制失败");
            }}
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white text-muted-foreground transition-colors hover:text-brand-ink"
          >
            <Copy className="size-4" />
          </button>
        </div>

        <DialogFooter>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-brand-strong px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-strong/90"
          >
            我已保存
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const inputClass =
  "t-input w-full rounded-xl border border-border bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15";
