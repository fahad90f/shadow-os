"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The site's state in the browser: GET /api/state every few seconds (the
// server runs the bot on these calls when it is due), and the actions.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AppState } from "@/lib/view";
import { BASE_PATH } from "@/lib/base";

interface Toast { id: number; text: string; kind: "info" | "error" | "success" }

interface Ctx {
  state: AppState | null;
  error: string;
  refresh: () => Promise<void>;
  // An action on the server; resolves to "" when done, else what went wrong.
  act: (action: string, body?: Record<string, unknown>) => Promise<string>;
  setSetting: (group: string, name: string, value: unknown) => Promise<string>;
  toast: (text: string, kind?: Toast["kind"]) => void;
}

const StateContext = createContext<Ctx | null>(null);
const POLL_MS = 5000;

export function StateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState("");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const busy = useRef(false);
  const nextId = useRef(1);

  const toast = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = nextId.current++;
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 7000 : 4000);
  }, []);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const r = await fetch(`${BASE_PATH}/api/state`, { cache: "no-store" });
      if (r.status === 401) {
        window.location.href = `${BASE_PATH}/login`;
        return;
      }
      const body = await r.json();
      if (!r.ok) throw new Error(body.error || `error ${r.status}`);
      setState(body as AppState);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      busy.current = false;
    }
  }, []);

  const post = useCallback(async (url: string, body: unknown): Promise<string> => {
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const answer = await r.json().catch(() => ({}));
      if (r.status === 401) {
        window.location.href = `${BASE_PATH}/login`;
        return "Sign in first.";
      }
      if (answer.state) setState(answer.state as AppState);
      else void refresh();
      return r.ok ? String(answer.error ?? "") : String(answer.error || `error ${r.status}`);
    } catch (e) {
      return (e as Error).message;
    }
  }, [refresh]);

  const act = useCallback((action: string, body: Record<string, unknown> = {}) => post(`${BASE_PATH}/api/action`, { action, ...body }), [post]);
  const setSetting = useCallback(async (group: string, name: string, value: unknown) => {
    const error = await post(`${BASE_PATH}/api/settings`, { group, name, value });
    if (error) toast(error, "error");
    return error;
  }, [post, toast]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const value = useMemo(() => ({ state, error, refresh, act, setSetting, toast }), [state, error, refresh, act, setSetting, toast]);
  return (
    <StateContext.Provider value={value}>
      {children}
      <div style={{ position: "fixed", bottom: 16, right: 16, display: "flex", flexDirection: "column", gap: 8, zIndex: 60 }} aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`notice ${t.kind === "error" ? "error" : "info"}`} style={{ maxWidth: 380, background: "var(--surface)" }}>
            {t.text}
          </div>
        ))}
      </div>
    </StateContext.Provider>
  );
}

export function useApp(): Ctx {
  const ctx = useContext(StateContext);
  if (!ctx) throw new Error("useApp outside StateProvider");
  return ctx;
}
