"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Key, RefreshDouble } from "iconoir-react";

import { ApiError, api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { replaceName } from "@/lib/branding";

export default function LoginPage() {
  const router = useRouter();
  const { login, user, ready } = useAuth();

  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const [siteTitle, setSiteTitle] = useState("");
  const [streamerName, setStreamerName] = useState("主播");

  useEffect(() => {
    if (ready && user) router.replace("/admin/");
  }, [ready, user, router]);

  useEffect(() => {
    void api<{ site_title: string; streamer_name: string }>("/setup/status")
      .then((status) => {
        setSiteTitle(status.site_title || "");
        setStreamerName(status.streamer_name || "主播");
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    document.title = siteTitle ? `${siteTitle}后台` : "歌单后台";
  }, [siteTitle]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = key.trim();
    if (!trimmed || busy) return;

    setBusy(true);
    setError(null);
    try {
      await login(trimmed, remember);
      router.replace("/admin/");
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "登录失败，请检查网络后重试",
      );
      setShaking(true);
      window.setTimeout(() => setShaking(false), 280);
      setKey("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-tint-green p-4">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-40 -left-32 size-[28rem] rounded-full bg-brand/20 blur-3xl"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -right-32 -bottom-40 size-[26rem] rounded-full bg-brand-light/25 blur-3xl"
      />

      <div className="animate-rise relative w-full max-w-sm rounded-3xl border border-white/70 bg-white/90 p-7 shadow-xl backdrop-blur-xl glow-brand-lg">
        <div className="mb-6 flex flex-col items-center text-center">
          <h1 className="text-lg font-semibold">
            {replaceName("$name的歌单 · 后台", streamerName)}
          </h1>
        </div>

        <form onSubmit={submit} className="flex flex-col gap-3">
          <div className={`t-input-wrap relative${error ? " is-error" : ""}`}>
            <Key className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="password"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder="输入密钥"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              className={`t-input w-full rounded-xl border border-border bg-white py-2.5 pr-3 pl-9 text-sm outline-none placeholder:text-muted-foreground/60 focus:border-brand focus:ring-4 focus:ring-brand/15${shaking ? " is-shaking" : ""}`}
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground select-none">
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
              className="size-4 accent-[var(--brand-strong)]"
            />
            记住登录 30 天
          </label>

          <div className={`t-error-slot${error ? " is-error" : ""}`}>
            <p className="t-error-msg rounded-xl bg-tint-rose px-3 py-2 text-xs text-red-800">
              {error}
            </p>
          </div>

          <button
            type="submit"
            disabled={busy || !key.trim()}
            className="flex items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-brand-strong to-brand py-2.5 text-sm font-semibold text-white transition-transform hover:scale-[1.02] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100"
          >
            {busy ? <RefreshDouble className="size-4 animate-spin" /> : null}
            {busy ? "正在验证…" : "登录"}
          </button>
        </form>
      </div>
    </main>
  );
}
