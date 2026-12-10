import type { EggResolve } from "@/lib/types";

const BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";

const TOKEN_KEY = "suzuka.token";
const REMEMBER_DAYS = 30;

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

function readCookie(name: string): string | null {
  const prefix = `${name}=`;
  for (const part of document.cookie.split("; ")) {
    if (part.startsWith(prefix)) return decodeURIComponent(part.slice(prefix.length));
  }
  return null;
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return readCookie(TOKEN_KEY) ?? window.localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null, remember = false, rememberDays = REMEMBER_DAYS): void {
  if (typeof window === "undefined") return;

  if (!token) {
    document.cookie = `${TOKEN_KEY}=; Max-Age=0; Path=/; SameSite=Lax`;
    window.localStorage.removeItem(TOKEN_KEY);
    return;
  }

  if (!remember) {
    window.localStorage.setItem(TOKEN_KEY, token);
    return;
  }

  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${TOKEN_KEY}=${encodeURIComponent(token)}; Max-Age=${
    rememberDays * 24 * 60 * 60
  }; Path=/; SameSite=Lax${secure}`;
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

type Options = Omit<RequestInit, "body"> & { body?: unknown };

export async function api<T>(path: string, options: Options = {}): Promise<T> {
  const { body, headers, ...rest } = options;
  const token = getToken();
  const form = typeof FormData !== "undefined" && body instanceof FormData;

  const response = await fetch(`${BASE}/api${path}`, {
    ...rest,
    headers: {
      ...(body !== undefined && !form ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : form ? (body as FormData) : JSON.stringify(body),
  });

  if (response.status === 401 && token) {
    setToken(null);
    onUnauthorized?.();
    throw new ApiError(401, "unauthorized", "登录已失效，请重新用密钥登录");
  }

  if (response.status === 204) return undefined as T;

  let payload: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const detail = payload as { code?: string; message?: string } | null;
    throw new ApiError(
      response.status,
      detail?.code ?? "error",
      detail?.message ?? `请求失败（${response.status}）`,
    );
  }

  return payload as T;
}

export type TrackPayload =
  | { kind: "view"; page: "songlist" | "intro" }
  | { kind: "copy"; source: "manual" | "random"; song_id: string; song_name: string };

export function track(payload: TrackPayload): void {
  if (typeof window === "undefined") return;
  const body = JSON.stringify(payload);
  const url = `${BASE}/api/analytics/event`;

  try {
    if (navigator.sendBeacon) {
      const blob = new Blob([body], { type: "text/plain;charset=UTF-8" });
      if (navigator.sendBeacon(url, blob)) return;
    }
  } catch {
  }

  try {
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
  }
}

export async function resolveEggVideo(url: string): Promise<EggResolve> {
  return api<EggResolve>("/admin/settings/eggs/resolve", {
    method: "POST",
    body: { url },
  });
}

export function assetUrl(filename: string): string {
  if (!filename) return "";
  return `${BASE}/static/${encodeURIComponent(filename)}`;
}

export async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
  }

  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}
