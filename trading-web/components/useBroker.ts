"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The setups on the broker's own candles (GET /api/broker), every few seconds
// while its chart is shown.
import { useEffect, useState } from "react";
import { BASE_PATH } from "@/lib/base";
import type { BrokerLook } from "@/lib/view";

export function useBroker(shown: boolean, symbol: string, intervals: string): { look: BrokerLook | null; error: string } {
  const key = `${symbol}|${intervals}`;
  const [got, setGot] = useState<{ key: string; look: BrokerLook | null; error: string }>({ key: "", look: null, error: "" });
  useEffect(() => {
    if (!shown) return;
    let stopped = false;
    let next: ReturnType<typeof setTimeout>;
    const ask = async () => {
      if (document.visibilityState === "visible") {
        try {
          const r = await fetch(`${BASE_PATH}/api/broker?symbol=${symbol}&intervals=${intervals}`, { cache: "no-store" });
          const body = await r.json() as BrokerLook & { error?: string };
          if (!r.ok) throw new Error(body.error || `error ${r.status}`);
          if (!stopped) setGot({ key, look: body, error: "" });
        } catch (e) {
          if (!stopped) setGot((was) => ({ key, look: was.key === key ? was.look : null, error: (e as Error).message }));
        }
      }
      if (!stopped) next = setTimeout(ask, 5000);
    };
    void ask();
    return () => { stopped = true; clearTimeout(next); };
  }, [shown, key, symbol, intervals]);
  return got.key === key ? got : { look: null, error: "" };
}
