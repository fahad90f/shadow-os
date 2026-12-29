"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Both servers with all their figures (lib/vps.ts): the Windows VPS with every
// account's MetaTrader 5, and the server the websites run on with its programs,
// its timed jobs and its database. First of all, what needs a look.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ago, stamp } from "@/lib/format";
import type { Job, Service } from "@/lib/siteserver";
import type { VpsView } from "@/lib/vps";
import type { LoadView, Machine } from "@/lib/vpsload";
import { Commands } from "./Commands";
import { LoadChart } from "./LoadChart";
import { callAdmin, Empty, OldAgent, Panel, type Say } from "./parts";

const POLL_MS = 5000;
const MINUTE = 60_000;

const digits = (v: number, d: number) => v.toLocaleString("en-US", { maximumFractionDigits: d });
const gb = (v: number) => `${digits(v, v < 100 ? 1 : 0)} GB`;
const memory = (mb: number) => (mb < 1024 ? `${digits(mb, 0)} MB` : gb(mb / 1024));
const share = (v: number) => `${digits(v, v < 10 ? 1 : 0)} %`;
function bytes(v: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1024; i++; }
  return `${digits(v, i > 0 && v < 100 ? 1 : 0)} ${units[i]}`;
}
// "12 d 4 h", "4 h 12 min", "3 min": the two biggest parts.
function long(ms: number): string {
  const m = Math.max(0, Math.floor(ms / MINUTE)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m % 60} min` : m ? `${m} min` : "Under a minute";
}

function Gauge({ label, value, sub, part, kind = "" }: { label: string; value: string; sub?: ReactNode; part?: number | null; kind?: "cpu" | "ram" | "" }) {
  const full = part != null && part >= 90;
  return (
    <div className="adm-metric">
      <div className="adm-metric-label">{label}</div>
      <div className={`adm-metric-value${full ? " down" : ""}`}>{value}</div>
      {part != null && <span className={`adm-meter ${full ? "full" : kind}`} aria-hidden><i style={{ width: `${Math.min(100, Math.max(1, part))}%` }} /></span>}
      {sub && <div className="adm-metric-sub">{sub}</div>}
    </div>
  );
}

type Fact = [string, ReactNode] | null | false;
const Facts = ({ list }: { list: Fact[] }) => <dl className="adm-specs">{list.filter((f): f is [string, ReactNode] => !!f).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;

function Load({ name, m, load, now, facts }: { name: string; m: Machine; load: LoadView; now: number; facts: Fact[] }) {
  const usedRam = m.ramMb - m.freeRamMb, net = m.inBps !== null && m.outBps !== null;
  return (
    <>
      <div className="adm-metrics fit">
        <Gauge label="Processor" kind="cpu" value={share(m.cpuPct)} part={m.cpuPct} sub={`${m.cpus} ${m.cpus === 1 ? "core" : "cores"}`} />
        <Gauge label="Memory" kind="ram" value={memory(usedRam)} part={(100 * usedRam) / m.ramMb} sub={`of ${memory(m.ramMb)}, ${memory(m.freeRamMb)} free`} />
        {m.diskGb ? <Gauge label="Disk" value={gb(m.diskGb - m.freeDiskGb)} part={100 * (1 - m.freeDiskGb / m.diskGb)} sub={`of ${gb(m.diskGb)}, ${gb(m.freeDiskGb)} free`} />
          : <Gauge label="Disk free" value={gb(m.freeDiskGb)} />}
        {net && <Gauge label="Network in" value={`${bytes(m.inBps!)}/s`} sub={`Out ${bytes(m.outBps!)}/s`} />}
        {m.bootAt !== null && <Gauge label="Running for" value={long(now - m.bootAt)} sub={`since ${stamp(m.bootAt)}`} />}
      </div>
      <LoadChart name={name} load={load} now={now} />
      <Facts list={[
        ["System", m.os],
        !!m.cpuName && ["Processor", m.cpuName],
        load.cpu !== null && ["Processor over 24 hours", `${share(load.cpu)} on average, ${share(load.top ?? 0)} at most`],
        load.ram !== null && ["Memory over 24 hours", `${share(load.ram)} on average`],
        load.answered !== null && ["Answering over 24 hours", `${digits(load.answered, 1)} %`],
        m.inBytes !== null && ["Data since its start", `${bytes(m.inBytes)} in, ${bytes(m.outBytes ?? 0)} out`],
        m.swapMb !== null && ["Memory kept on the disk", m.swapMb > 0 ? `${memory(m.swapMb - (m.freeSwapMb ?? 0))} of ${memory(m.swapMb)}` : "None"],
        m.processes !== null && ["Programs running", digits(m.processes, 0)],
        m.restartNeeded !== null && ["Updates", m.restartNeeded ? "Need a restart of the server" : "No restart needed"],
        ...facts,
      ]} />
    </>
  );
}

const Light = ({ ok, children }: { ok: boolean | null; children: ReactNode }) => <span className={`adm-status ${ok === null ? "" : ok ? "ok" : "bad"}`}>{children}</span>;
const dash = <span className="dim">—</span>;

const STATE: Record<Service["state"], [string, boolean | null]> = { running: ["Running", true], starting: ["Starting", null], stopped: ["Stopped", false], failed: ["Failed", false] };
const JOB: Record<Job["state"], [string, boolean | null]> = { waiting: ["Done", true], running: ["At work", true], off: ["Off", false], failed: ["Failed", false] };

export function Vps({ expired, toast }: { expired: () => void; toast: Say }) {
  const [v, setV] = useState<VpsView | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const a = await callAdmin("vps");
    if (a.status === 401) return expired();
    setError(a.error);
    if (a.body.vps) setV(a.body.vps as VpsView);
  }, [expired]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);
  if (!v) return error ? <p className="adm-error" role="alert">{error}</p> : <Panel><div className="adm-empty"><span className="spin" /></div></Panel>;

  const { now, mt5, site, troubles } = v, agent = mt5.agent, db = site.database, ahead = agent?.aheadMs ?? null;
  return (
    <>
      <section className={`adm-health${troubles.length ? " bad" : ""}`} role="status">
        <b><Light ok={!troubles.length}>{troubles.length ? `${troubles.length} ${troubles.length === 1 ? "thing needs" : "things need"} a look` : mt5.set ? "Both servers are fine" : "The website server is fine"}</Light></b>
        {troubles.length > 0 && <ul>{troubles.map((t) => <li key={t}>{t}</li>)}</ul>}
      </section>
      {mt5.online && mt5.version !== mt5.latest && <OldAgent version={mt5.version} latest={mt5.latest} toast={toast} />}

      <Panel flush title="MT5 VPS" sub={mt5.machine ? `${mt5.machine.name}, the Windows VPS that runs every account's MetaTrader 5` : "The Windows VPS that runs every account's MetaTrader 5"}
             right={mt5.set && <Light ok={mt5.online}>{mt5.online ? "Online" : mt5.lastSeen ? `Not answering since ${stamp(mt5.lastSeen)}` : "Not yet heard"}</Light>}>
        {!mt5.set ? <Empty title="No VPS connected"><a className="adm-link" href="#mt5">Connect it on the MT5 server page</a></Empty>
          : !mt5.machine ? <Empty title="Waiting for the VPS">Its figures come once the setup has run on it.</Empty>
          : (
            <div className={mt5.online ? "" : "adm-old"}>
              <Load name="MT5 VPS" m={mt5.machine} load={mt5.load} now={mt5.online ? now : mt5.lastSeen} facts={[
                ["Last answer", mt5.online ? "Just now" : ago(mt5.lastSeen, now)],
                ["Apex program", <>{mt5.version}{mt5.version === mt5.latest ? ", the newest" : `, the newest is ${mt5.latest}`}{agent?.ramMb ? <small>{memory(agent.ramMb)} of memory</small> : null}</>],
                !!agent?.since && ["Apex program running since", stamp(agent.since)],
                agent?.answerMs != null && ["Website answers it in", `${digits(agent.answerMs, 0)} ms`],
                ahead !== null && ["Clock", Math.abs(ahead) < 2000 ? "Right" : `${digits(Math.abs(ahead) / 1000, 0)} s ${ahead > 0 ? "ahead" : "behind"}`],
                mt5.since > 0 && ["Connected to this site since", stamp(mt5.since)],
              ]} />
            </div>
          )}
      </Panel>

      {mt5.set && (
        <Panel flush title="MetaTraders on the MT5 VPS" sub="What each account's MetaTrader 5 takes, and how far its broker is">
          {!mt5.terminals.length ? <Empty title="No MT5 login yet"><a className="adm-link" href="#mt5">Add one on the MT5 server page</a></Empty> : (
            <div className="adm-scroll">
              <table className="adm-table">
                <thead><tr><th>Account</th><th>Status</th><th className="num">Memory</th><th className="num">Processor</th><th className="num">Ping to broker</th><th>Running since</th><th>Last answer</th><th className="num">Open trades</th></tr></thead>
                <tbody>
                  {mt5.terminals.map((t) => (
                    <tr key={t.user}>
                      <td data-label="Account"><strong>{t.user}</strong><small className="adm-under dim">{t.login}, {t.server}</small></td>
                      <td data-label="Status" className="why"><Light ok={t.health === "running" ? true : t.health === "problem" ? false : null}>{t.text}</Light></td>
                      <td data-label="Memory" className="num">{t.ramMb === null ? dash : memory(t.ramMb)}</td>
                      <td data-label="Processor" className="num">{t.cpuPct === null ? dash : share(t.cpuPct)}</td>
                      <td data-label="Ping to broker" className="num">{t.ping === null ? dash : `${digits(t.ping, t.ping < 10 ? 1 : 0)} ms`}</td>
                      <td data-label="Running since">{t.since === null ? dash : <>{stamp(t.since)}{t.screen !== null && <small className="adm-under dim">{t.screen ? "On the VPS's screen" : "In the background"}</small>}</>}</td>
                      <td data-label="Last answer">{t.seen ? ago(t.seen, now) : dash}{(t.build > 0 || t.version) && <small className="adm-under dim">{[t.build > 0 && `MT5 build ${t.build}`, t.version && `EA ${t.version}`].filter(Boolean).join(", ")}</small>}</td>
                      <td data-label="Open trades" className="num">{t.open}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {mt5.set && (agent?.commands
        ? <Commands folder={agent.commands.folder} outdated={mt5.version !== mt5.latest} expired={expired} toast={toast} />
        : <Panel title="Commands on the MT5 VPS" sub="PowerShell on the Windows VPS, as its administrator"><p className="adm-text">{mt5.online ? "The program on the VPS is too old for this: update it once with the command above." : "They can be typed here once the VPS answers."}</p></Panel>)}

      <Panel flush title="Website server" sub={`${site.machine.name}, the server that runs the websites, the trading bot and the database`} right={<Light ok>Online</Light>}>
        <Load name="Website server" m={site.machine} load={site.load} now={now} facts={[
          site.app.load.some((l) => l > 0) && ["Load over 1, 5 and 15 minutes", site.app.load.map((l) => digits(l, 2)).join(", ")],
        ]} />
      </Panel>

      <Panel title="Trading website and its database">
        <Facts list={[
          !!site.app.version && ["Website version", site.app.version],
          ["Website running since", `${stamp(site.app.since)} (${long(now - site.app.since).toLowerCase()})`],
          ["Website's memory", memory(site.app.ramMb)],
          ["Node.js", site.app.node.replace(/^v/, "")],
          ["Bot's last run", site.bot.state === "never" ? "Its timer has not called yet" : `${ago(site.bot.last, now)}${site.bot.everySeconds ? `, every ${site.bot.everySeconds} s` : ""}`],
          site.bot.since > 0 && ["Bot without a pause since", stamp(site.bot.since)],
          ["Database", !db.ok ? <Light ok={false}>Does not answer</Light> : db.kind === "postgres" ? `PostgreSQL ${db.version}` : db.kind === "file" ? "A file on this server" : db.kind],
          db.sizeMb !== null && ["Database size", bytes(db.sizeMb * 1024 ** 2)],
          db.answerMs !== null && ["Database answers in", `${digits(db.answerMs, 1)} ms`],
          db.connections !== null && ["Database connections", db.connections],
          db.since > 0 && ["Database running since", stamp(db.since)],
        ]} />
      </Panel>

      {site.services.length > 0 && (
        <Panel flush title="Programs on the website server" sub="They start again by themselves when they stop">
          <div className="adm-scroll">
            <table className="adm-table">
              <thead><tr><th>Program</th><th>Status</th><th>Running since</th><th className="num">Memory</th><th className="num">Processor (of one core)</th><th className="num">Restarts by itself</th></tr></thead>
              <tbody>
                {site.services.map((s) => (
                  <tr key={s.unit}>
                    <td data-label="Program"><strong>{s.name}</strong></td>
                    <td data-label="Status"><Light ok={STATE[s.state][1]}>{STATE[s.state][0]}</Light></td>
                    <td data-label="Running since">{s.since && s.state === "running" ? stamp(s.since) : dash}</td>
                    <td data-label="Memory" className="num">{s.ramMb === null ? dash : memory(s.ramMb)}</td>
                    <td data-label="Processor (of one core)" className="num">{s.cpuPct === null ? dash : share(s.cpuPct)}</td>
                    <td data-label="Restarts by itself" className="num">{s.restarts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      {site.jobs.length > 0 && (
        <Panel flush title="Timed jobs on the website server">
          <div className="adm-scroll">
            <table className="adm-table">
              <thead><tr><th>Job</th><th>Status</th><th>Last run</th><th>Next run</th></tr></thead>
              <tbody>
                {site.jobs.map((j) => (
                  <tr key={j.unit}>
                    <td data-label="Job"><strong>{j.name}</strong></td>
                    <td data-label="Status"><Light ok={!j.last && j.state === "waiting" ? null : JOB[j.state][1]}>{!j.last && j.state === "waiting" ? "Waiting" : JOB[j.state][0]}</Light></td>
                    <td data-label="Last run">{j.last ? <>{stamp(j.last)}<small className="adm-under dim">{ago(j.last, now)}</small></> : <span className="dim">Not since the server was started</span>}</td>
                    <td data-label="Next run">{j.next > now ? stamp(j.next) : j.every && j.every <= MINUTE ? "Every minute" : j.state === "off" ? dash : "Within minutes"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </>
  );
}
