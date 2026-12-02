"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The AI Desk: a conversation with an analyst that sees the market on the
// chart, the strategy's setup and the account as they are now.
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "@/components/StateProvider";
import { Card, Notices, TopBar } from "@/components/ui";
import { clock } from "@/lib/format";
import { BASE_PATH } from "@/lib/base";

interface Message { id: number; time: number; role: "user" | "desk" | "note"; text: string; model: string; state: string }

export default function DeskPage() {
  const { state, toast } = useApp();
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    const r = await fetch(`${BASE_PATH}/api/desk`, { cache: "no-store" });
    if (r.ok) setMessages(((await r.json()).messages as Message[]) ?? []);
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [messages]);

  const send = async () => {
    const question = text.trim();
    if (!question || busy) return;
    setText("");
    setBusy(true);
    const now = Date.now();
    setMessages((m) => [...m, { id: -now, time: now, role: "user", text: question, model: "", state: "done" },
                              { id: -now - 1, time: now, role: "desk", text: "", model: "", state: "writing" }]);
    try {
      const r = await fetch(`${BASE_PATH}/api/desk`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: question }) });
      if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).error || `error ${r.status}`);
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let answer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        answer += decoder.decode(value, { stream: true });
        setMessages((m) => m.map((x) => (x.id === -now - 1 ? { ...x, text: answer } : x)));
      }
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
      await load();
    }
  };

  return (
    <>
      <TopBar title="AI Desk" />
      <div className="page">
        <Notices />
        {state && !state.ai.hasKey && <div className="notice">The desk needs an NVIDIA key: set NVIDIA_API_KEY on the server (see the README).</div>}
        <Card title="Conversation" right={
          <button className="btn small" onClick={async () => {
            await fetch(`${BASE_PATH}/api/desk`, { method: "DELETE" });
            await load();
          }}>Clear</button>}>
          <div className="chat" aria-live="polite">
            {!messages.length && (
              <div className="empty">
                Ask about the market on the chart: &ldquo;Where is the structure on gold?&rdquo;, &ldquo;Why was the last trade stopped?&rdquo;,
                &ldquo;Is the current setup a Model 2?&rdquo;. The desk sees live prices, the SBT setup and your paper account. It does not place trades.
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`msg ${m.role}`}>
                {m.text || (m.state === "writing" ? <span className="spin" /> : "")}
                {m.role === "desk" && m.text && (
                  <div className="tiny" style={{ opacity: 0.6, marginTop: 4 }}>{m.model ? `${m.model} · ` : ""}{clock(m.time)}</div>
                )}
              </div>
            ))}
            <div ref={end} />
          </div>
          <form className="row" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <textarea className="input" rows={2} style={{ flex: 1 }} value={text} placeholder="Message the desk…" aria-label="Message"
                      onChange={(e) => setText(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} />
            <button className="btn primary" type="submit" disabled={busy || !text.trim()}>{busy ? <span className="spin" /> : "Send"}</button>
          </form>
        </Card>
      </div>
    </>
  );
}
