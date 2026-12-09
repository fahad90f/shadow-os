"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The site's state in the browser: GET /api/state every few seconds (the
// server runs the bot on these calls when it is due), and the actions.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AppState } from "@/lib/view";
import { BASE_PATH } from "@/lib/base";
import { ensureDevice, saveChartChoice, saveStrategyChoice } from "@/lib/chart";

const onAdminPage = () => typeof window !== "undefined" && window.location.pathname.includes("/admin/");

interface Toast { id: number; text: string; kind: "info" | "error" | "success" }

interface Ctx {
  state: AppState | null;
  error: string;
  refresh: () => Promise<void>;
  // An action on the server; resolves to "" when done, else what went wrong.
  act: (action: string, body?: Record<string, unknown>) => Promise<string>;
  setSetting: (group: string, name: string, value: unknown) => Promise<string>;
  // This browser's chart only (its market and timeframe): kept in its own
  // cookie, so other laptops and browser profiles keep theirs.
  setChart: (choice: { symbol?: string; interval?: string }) => Promise<void>;
  // This browser's strategy timeframe (Settings → Strategy timeframe): its own
  // cookie too; the bot trades each browser's timeframe.
  setStrategy: (interval: string) => Promise<void>;
  toast: (text: string, kind?: Toast["kind"]) => void;
}

const StateContext = createContext<Ctx | null>(null);
const POLL_MS = 5000;
const HIDDEN_POLL_MS = 30_000;

export function StateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState("");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const busy = useRef(false);
  const again = useRef(false); // asked again while a read was under way
  const generation = useRef(0); // the chart choice the newest read was asked with
  const nextId = useRef(1);

  const toast = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = nextId.current++;
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 7000 : 4000);
  }, []);

  const refresh = useCallback(async () => {
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      do {
        again.current = false;
        const asked = generation.current;
        const r = await fetch(`${BASE_PATH}/api/state`, { cache: "no-store" });
        if (r.status === 401) {
          // The admin dashboard has its own sign-in (ADMIN_PASSWORD): no account needed there.
          if (!onAdminPage()) window.location.href = `${BASE_PATH}/login`;
          return;
        }
        const body = await r.json();
        if (!r.ok) throw new Error(body.error || `error ${r.status}`);
        // An answer for a chart this browser has left since is not shown.
        if (asked === generation.current) setState(body as AppState);
        setError("");
      } while (again.current);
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
        if (!onAdminPage()) window.location.href = `${BASE_PATH}/login`;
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

  const setChart = useCallback(async (choice: { symbol?: string; interval?: string }) => {
    const current = state?.chart;
    if (!current) return;
    const next = { symbol: choice.symbol ?? current.symbol, interval: choice.interval ?? current.interval };
    saveChartChoice(next);
    generation.current++;
    // At once on this page; the market's own state follows from the server.
    // (Another market's setup is not drawn on this one's candles meanwhile.)
    setState((s) => (!s ? s : s.chart.symbol === next.symbol ? { ...s, chart: next }
      : { ...s, chart: next, sbt: null, inTrade: null, setups: [], pdArrays: [] }));
    await refresh();
  }, [state?.chart, refresh]);

  const setStrategy = useCallback(async (interval: string) => {
    saveStrategyChoice(interval);
    generation.current++;
    // The setups shown are those of the strategy's timeframe: read afresh.
    setState((s) => (!s ? s : { ...s, settings: { ...s.settings, interval }, sbt: null, inTrade: null, setups: [], pdArrays: [] }));
    await refresh();
  }, [refresh]);

  // Every read also lets the bot take its look at the market. A page in a
  // background tab keeps reading, more slowly (browsers may slow it to once a
  // minute), so the bot does not stop while the tab is hidden.
  useEffect(() => {
    ensureDevice(); // this browser's own name for its strategy timeframe
    void refresh();
    let last = Date.now();
    const timer = setInterval(() => {
      const visible = document.visibilityState === "visible";
      if (!visible && Date.now() - last < HIDDEN_POLL_MS) return;
      last = Date.now();
      void refresh();
    }, POLL_MS);
    const shown = () => {
      if (document.visibilityState !== "visible") return;
      last = Date.now();
      void refresh();
    };
    document.addEventListener("visibilitychange", shown);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [refresh]);

  const value = useMemo(() => ({ state, error, refresh, act, setSetting, setChart, setStrategy, toast }),
    [state, error, refresh, act, setSetting, setChart, setStrategy, toast]);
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
