"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The Cloudflare Turnstile widget on a form (explicit rendering): the token it
// gives, reset() for the next try (a token is good for one check only), and
// whether the widget failed (its script blocked, or an error).
import { useCallback, useEffect, useRef, useState } from "react";

export const TURNSTILE_SITEKEY = "0x4AAAAAAGyErXoY97iV2dqw"; // the widget of apexacademypk.com
const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type TurnstileApi = {
  render: (container: HTMLElement, options: {
    sitekey: string; action: string; theme?: "auto" | "light" | "dark"; size?: "normal" | "flexible" | "compact";
    callback: (token: string) => void; "expired-callback"?: () => void; "error-callback"?: () => void;
  }) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = null;
      reject(new Error("Turnstile could not be loaded"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export function useTurnstile(action: string) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const [token, setToken] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadScript().then(() => {
      if (cancelled || !containerRef.current || !window.turnstile || widgetId.current !== null) return;
      widgetId.current = window.turnstile.render(containerRef.current, {
        sitekey: TURNSTILE_SITEKEY, action, theme: "dark", size: "flexible",
        callback: (value) => { setFailed(false); setToken(value); },
        "expired-callback": () => setToken(""),
        "error-callback": () => { setToken(""); setFailed(true); },
      });
    }).catch(() => { setToken(""); setFailed(true); });
    return () => {
      cancelled = true;
      if (widgetId.current !== null && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [action]);

  const reset = useCallback(() => {
    setToken("");
    if (widgetId.current !== null && window.turnstile) window.turnstile.reset(widgetId.current);
  }, []);

  return { containerRef, token, failed, reset };
}
