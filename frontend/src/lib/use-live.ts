"use client";

import { useEffect, useState } from "react";

import { api } from "@/lib/api";
import type { LiveStatus } from "@/lib/types";

const UNKNOWN: LiveStatus = {
  live: false,
  room_id: "",
  title: "",
  checked_at: "",
  ok: false,
};

export function useLive(forceLive = false): LiveStatus {
  const [status, setStatus] = useState<LiveStatus>(UNKNOWN);

  useEffect(() => {
    if (forceLive) {
      setStatus({ ...UNKNOWN, live: true, ok: true });
      return;
    }

    let cancelled = false;

    (async () => {
      try {
        const snapshot = await api<LiveStatus>("/live");
        if (!cancelled) setStatus(snapshot);
      } catch {
        if (!cancelled) setStatus(UNKNOWN);
      }

      try {
        const fresh = await api<LiveStatus>("/live/refresh", { method: "POST" });
        if (cancelled) return;
        setStatus((prev) =>
          prev.live === fresh.live && prev.title === fresh.title ? prev : fresh,
        );
      } catch {
        return;
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [forceLive]);

  return status;
}
