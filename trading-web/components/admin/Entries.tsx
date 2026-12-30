"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The entries the bot made and did not take (auto-trade is off on the account,
// as a rule): each can be opened by hand for two candles after it was made.
import { useCallback, useEffect, useState } from "react";
import type { OpenEntry } from "@/lib/adminview";
import { price, stamp } from "@/lib/format";
import { Ask, callAdmin, Panel, Side, type Question, type Say } from "./parts";

const POLL_MS = 15_000;

export function Entries({ who, update, expired, toast }: { who: string; update: (body: Record<string, unknown>) => void; expired: () => void; toast: Say }) {
  const [entries, setEntries] = useState<OpenEntry[]>([]);
  const [ask, setAsk] = useState<Question | null>(null);
  const load = useCallback(async () => {
    const a = await callAdmin("positions?entries=1");
    if (a.status === 401) return expired();
    if (a.ok) setEntries(a.body.entries as OpenEntry[]);
  }, [expired]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);
  const shown = who ? entries.filter((e) => e.user === who) : entries;
  const open = (e: OpenEntry) => setAsk({
    title: `Open ${e.name} on ${e.user}?`, yes: "Open now",
    text: `A ${e.side} at the price now, with the setup's stop ${price(e.stop)} and target ${price(e.takeProfit)}, sized by the account's risk per trade. It goes to its MT5 or cTrader too.`,
    run: async () => {
      const a = await callAdmin("positions", { action: "open", user: e.user, symbol: e.symbol, interval: e.interval, setup: e.setup });
      if (a.status === 401) { expired(); return "Sign in again."; }
      update(a.body);
      void load();
      if (!a.error) toast(`${e.name} was opened on ${e.user}.`, "success");
      return a.error;
    },
  });
  return (
    <>
      {shown.length > 0 && (
        <Panel flush title="Entries that can be opened now" sub="The bot did not take these. Each stays here for two candles.">
          <div className="adm-scroll">
            <table className="adm-table dense">
              <thead><tr><th>Trade</th><th>Account</th><th className="num">Entry</th><th className="num">Stop loss</th><th className="num">Take profit</th><th>Made</th><th>Why not taken</th><th /></tr></thead>
              <tbody>
                {shown.map((e) => (
                  <tr key={`${e.user}${e.interval}${e.setup}`}>
                    <td data-label="Trade"><span className="adm-trade"><strong>{e.name}</strong><Side side={e.side} /><span className="adm-tag">{e.interval} · Model {e.model}</span></span></td>
                    <td data-label="Account">{e.user}</td>
                    <td data-label="Entry" className="num">{price(e.entry)}</td>
                    <td data-label="Stop loss" className="num">{price(e.stop)}</td>
                    <td data-label="Take profit" className="num">{price(e.takeProfit)}</td>
                    <td data-label="Made" className="dim">{stamp(e.time)}</td>
                    <td data-label="Why not taken" className="dim adm-why">{e.why || "—"}</td>
                    <td className="end adm-stay"><button type="button" className="adm-btn" onClick={() => open(e)}>Open</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      {ask && <Ask q={ask} onClose={() => setAsk(null)} />}
    </>
  );
}
