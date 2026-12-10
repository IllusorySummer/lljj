"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { api, ApiError, getToken, setToken, setUnauthorizedHandler } from "@/lib/api";
import type { Capabilities, MeResponse, User } from "@/lib/types";

interface AuthState {
  user: User | null;
  capabilities: Capabilities | null;
  ready: boolean;
}

interface AuthContextValue extends AuthState {
  login: (key: string, remember?: boolean) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  can: (permission: string) => boolean;
  canManageRole: (role: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    capabilities: null,
    ready: false,
  });

  const clear = useCallback(() => {
    setToken(null);
    setState((prev) =>
      prev.ready && prev.user === null && prev.capabilities === null
        ? prev
        : { user: null, capabilities: null, ready: true },
    );
  }, []);

  const refresh = useCallback(async () => {
    if (!getToken()) {
      clear();
      return;
    }
    try {
      const me = await api<MeResponse>("/auth/me");
      setState({ user: me.user, capabilities: me.capabilities, ready: true });
    } catch {
      clear();
    }
  }, [clear]);

  useEffect(() => {
    setUnauthorizedHandler(clear);
    void refresh();
    return () => setUnauthorizedHandler(null);
  }, [refresh, clear]);

  const login = useCallback(async (key: string, remember = false) => {
    const result = await api<{
      token: string;
      user: User;
      capabilities: Capabilities;
      remember_ttl_days: number;
    }>(
      "/auth/login",
      { method: "POST", body: { key, remember } },
    );
    setToken(result.token, remember, result.remember_ttl_days);
    setState({ user: result.user, capabilities: result.capabilities, ready: true });
  }, []);

  const logout = useCallback(async () => {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
    }
    clear();
  }, [clear]);

  const value = useMemo<AuthContextValue>(
    () => ({
      ...state,
      login,
      logout,
      refresh,
      can: (permission: string) =>
        state.capabilities?.permissions.includes(permission) ?? false,
      canManageRole: (role: string) =>
        state.capabilities?.manageable_roles.includes(role as never) ?? false,
    }),
    [state, login, logout, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth 必须在 AuthProvider 内使用");
  return context;
}
