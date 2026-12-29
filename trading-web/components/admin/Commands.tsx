"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// A command line for the Windows VPS (lib/vpscommands.ts): locked until the
// admin password is typed once more; then a command, what it writes while it
// runs, and the earlier ones.
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { hourMinute, stamp } from "@/lib/format";
import type { CommandsView, CommandView } from "@/lib/vpscommands";
import { callAdmin, Panel, setupCommand, type Answer, type Say } from "./parts";

interface Told { until: number; refused: string; commands: CommandsView | null }

const READY: [string, string][] = [
  ["Apex program", "C:\\ApexMT5\\apexmt5.cmd status"],
  ["Its log", "Get-Content C:\\ApexMT5\\agent.log -Tail 40"],
  ["Biggest programs", "Get-Process | Sort-Object WS -Descending | Select-Object -First 15 Name, Id, @{n='Memory MB';e={[int]($_.WS/1MB)}}, CPU | Format-Table -AutoSize"],
  ["Disk space", "Get-PSDrive -PSProvider FileSystem | Format-Table Name, @{n='Used GB';e={[math]::Round($_.Used/1GB,1)}}, @{n='Free GB';e={[math]::Round($_.Free/1GB,1)}} -AutoSize"],
  ["Network", "ipconfig"],
  ["Restart the VPS", "Restart-Computer -Force"],
];

const took = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.floor((ms % 60_000) / 1000)} s`);

const Result = ({ c, now, ...rest }: { c: CommandView; now: number; role?: "status" }) => {
  const [text, good] = result(c, now);
  return <span className={`adm-status${good === null ? "" : good ? " ok" : " bad"}`} {...rest}>{text}</span>;
};
// How a command stands, in words, and whether that is good (null: neither).
function result(c: CommandView, now: number): [string, boolean | null] {
  const ran = c.began && c.ended ? took(Math.max(0, c.ended - c.began)) : "";
  if (c.state === "waiting") return [c.stopping ? "Stopping" : "On its way to the VPS", null];
  if (c.state === "running") return [`${c.stopping ? "Stopping" : "Running"}${c.began ? `, ${took(Math.max(0, now - c.began))}` : ""}`, null];
  if (c.state === "done") return c.code ? [`Ended with an error (code ${c.code})${ran && ` after ${ran}`}`, false] : [`Done${ran && ` in ${ran}`}`, true];
  if (c.state === "stopped") return [ran ? `Stopped after ${ran}` : "Stopped before it ran", null];
  if (c.state === "timeout") return ["Stopped: it ran for 10 minutes", false];
  if (c.state === "lost") return ["Cut short: the VPS was restarted while it ran", null];
  if (c.state === "missed") return [c.given ? "The VPS never said whether it ran" : "Not run: the VPS did not take it within a minute", false];
  return [c.note ? `Not run: ${c.note}` : "It could not be started", false];
}

function Unlock({ send }: { send: (body: Record<string, unknown>) => Promise<Answer> }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [asks, setAsks] = useState(false); // for the authenticator's code
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const a = await send({ action: "unlock", password, code });
    setBusy(false);
    if (a.body.mfa === "code") setAsks(true);
    setError(a.error);
    if (asks) setCode("");
  };
  return (
    <form className="adm-unlock" onSubmit={(e) => void submit(e)}>
      <p className="adm-text">Commands run with full rights on the VPS that holds the MT5 logins, so the admin password is asked once more.</p>
      <div className="adm-unlock-row">
        <label className="adm-field"><span>Admin password</span>
          <input className="adm-input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {asks && (
          <label className="adm-field"><span>Code from the authenticator app</span>
            <input className="adm-input" autoFocus required inputMode="text" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} /></label>
        )}
        <button className="adm-btn primary" disabled={busy}>{asks ? "Unlock" : "Continue"}</button>
      </div>
      {error && <p className="adm-error" role="alert">{error}</p>}
    </form>
  );
}

export function Commands({ folder, outdated, expired, toast }: { folder: string; outdated: boolean; expired: () => void; toast: Say }) {
  const [told, setTold] = useState<Told | null>(null);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState(""); // the command whose answer is shown; "": the newest
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const wrote = useRef<HTMLPreElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true); // the end of the answer is in view: it stays there as more comes

  const take = useCallback((a: Answer) => {
    if (a.status === 401) expired();
    else if (a.ok && "commands" in a.body) { setTold(a.body as unknown as Told); setNow(Date.now()); }
    else if (a.body.until === 0) setTold((t) => t && { ...t, until: 0, commands: null });
    return a;
  }, [expired]);
  const send = useCallback(async (body: Record<string, unknown>) => take(await callAdmin("vps/commands", body)), [take]);
  const load = useCallback(async () => { take(await callAdmin(`vps/commands${picked ? `?id=${encodeURIComponent(picked)}` : ""}`)); }, [take, picked]);

  const working = !!told?.commands?.busy;
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, working ? 1000 : 5000);
    return () => clearInterval(timer);
  }, [load, working]);

  const list = told?.commands?.list ?? [], shown = told?.commands?.shown, c = list.find((x) => x.id === shown?.id);
  const output = (shown?.output ?? "").replace(/^(\s*\n)+/, "").trimEnd(); // (PowerShell puts empty lines around its tables)
  useEffect(() => { if (wrote.current && follow.current) wrote.current.scrollTop = wrote.current.scrollHeight; }, [output, shown?.id]);

  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    const a = await send(body);
    setBusy(false);
    if (a.error) toast(a.error, "error");
    return !a.error;
  };
  const run = async () => {
    if (busy || working || !text.trim()) return;
    follow.current = true;
    setPicked("");
    if (await act({ action: "run", text })) setText("");
  };
  const put = (command: string) => {
    setText(command);
    requestAnimationFrame(() => { const el = field.current; el?.focus(); el?.setSelectionRange(command.length, command.length); });
  };

  const open = !!told && told.until > 0;
  return (
    <Panel title="Commands on the MT5 VPS" sub="PowerShell on the Windows VPS, as its administrator"
           right={open && <><span className="dim adm-small">Locks at {hourMinute(told.until)}</span><button type="button" className="adm-btn" onClick={() => void act({ action: "lock" })}>Lock now</button></>}>
      {!told ? <div className="adm-empty"><span className="spin" /></div> : !open ? <Unlock send={send} /> : (
        <div className="adm-console">
          <form onSubmit={(e) => { e.preventDefault(); void run(); }}>
            <label className="adm-console-line">
              <span className="mono">PS {folder || "C:\\"}&gt;</span>
              <textarea ref={field} className="mono" rows={Math.min(8, text.split("\n").length)} value={text} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
                        aria-label="Command" placeholder="Type a command and press Enter" maxLength={8000}
                        onChange={(e) => setText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void run(); }
                          // As in a terminal: the arrow up brings the earlier ones back.
                          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !text.includes("\n")) {
                            const past = [...new Set(list.map((x) => x.text))], at = past.indexOf(text), next = e.key === "ArrowUp" ? at + 1 : at - 1;
                            if (text && at < 0) return;
                            e.preventDefault();
                            if (next < past.length) put(past[next] ?? "");
                          }
                        }} />
            </label>
            <div className="adm-console-row">
              <div className="adm-chips">
                {[...(outdated ? [["Update the Apex program", ""] as [string, string]] : []), ...READY].map(([name, command]) => (
                  <button key={name} type="button" className="adm-chip press" onClick={() => put(command || setupCommand())}>{name}</button>
                ))}
              </div>
              {working ? <button type="button" className="adm-btn danger" disabled={busy || list[0]?.stopping} onClick={() => void act({ action: "stop" })}>Stop</button>
                : <button className="adm-btn primary" disabled={busy || !text.trim() || !!told.refused}>Run</button>}
            </div>
          </form>
          {told.refused && <p className="adm-error" role="status">{told.refused}</p>}
          {c && (
            <section className="adm-answer" aria-label="Answer of the VPS">
              <header>
                <code title={c.text}>{c.text}</code>
                <Result c={c} now={now} role="status" />
                {output && <button type="button" className="adm-link" onClick={() => void navigator.clipboard.writeText(output).then(() => toast("Copied.", "success"), () => toast("It could not be copied.", "error"))}>Copy</button>}
              </header>
              {shown?.cut && <p className="adm-small dim">It wrote more than this: only the end is kept.</p>}
              <pre ref={wrote} className="mono" tabIndex={0} aria-label="What the command wrote" onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
                {output || <span className="dim">{c.state === "waiting" || c.state === "running" ? "Nothing written yet" : "It wrote nothing"}</span>}
              </pre>
            </section>
          )}
          {list.length > 1 && (
            <section className="adm-past" aria-label="Earlier commands">
              <header><h3>Last {list.length} commands</h3><button type="button" className="adm-link danger" disabled={busy || working} onClick={() => { setPicked(""); void act({ action: "clear" }); }}>Clear the list</button></header>
              <ul>
                {list.map((x) => (
                  <li key={x.id}>
                    <button type="button" aria-pressed={x.id === c?.id} onClick={() => { follow.current = false; setPicked(x.id); }}>
                      <time>{stamp(x.at)}</time><code>{x.text}</code><Result c={x} now={now} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <p className="adm-small dim">One command at a time, at most 10 minutes. What opens a window or asks a question does not work here; Shift+Enter starts a new line.</p>
        </div>
      )}
    </Panel>
  );
}
