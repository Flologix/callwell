"use client";

import { useCallback, useEffect, useState } from "react";

export async function api<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? (init?.body ? "POST" : "GET"),
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

/** Fetch JSON and re-fetch every `intervalMs` (poor man's realtime — swap for SSE/WebSockets later). */
export function usePolling<T>(url: string | null, intervalMs = 4000) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();

  const refresh = useCallback(async () => {
    if (!url) return;
    try {
      setData(await api<T>(url));
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [url]);

  useEffect(() => {
    setData(undefined);
    if (!url) return;
    refresh();
    const t = setInterval(refresh, intervalMs);
    return () => clearInterval(t);
  }, [url, intervalMs, refresh]);

  return { data, error, refresh };
}
