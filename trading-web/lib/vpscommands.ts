// SPDX-License-Identifier: GPL-3.0-or-later
// Commands for the Windows VPS, typed on the admin dashboard's VPS page
// (app/api/admin/vps/commands). One at a time: it is kept here until the VPS's
// program (public/mt5/vps.ps1, version 1.4 on) next asks what to do, which is
// within two seconds; that runs it in a PowerShell of its own and brings back
// what it wrote.
//
//   - It is run once or not at all: it is handed out until the VPS says it has
//     it, and the VPS never takes the same one twice. One that is not taken
//     within a minute is dropped: it does not run hours later.
//   - Commands and answers are kept sealed (lib/secretbox.ts): the database
//     alone neither shows them nor can put one in.
//   - Who may: the admin, after typing the password once more (consoleUntil in
//     lib/authstore.ts). Nothing of a command is written to a log.
import { randomUUID } from "node:crypto";
import { deleteKey, getJson, setJson, withLock } from "./db";
import { open, seal, secretboxReady } from "./secretbox";

const CURRENT = "vps:command"; // the one on its way or running
const PAST = "vps:commands"; // the ended ones, the newest first
const PURPOSE = "vps-command";

export const COMMAND_SECONDS = 600; // it is stopped after that
const COMMAND_CHARS = 8000;
const OUTPUT_CHARS = 60_000; // the end of what it wrote
const KEEP = 25;
const TAKE_MS = 60_000; // not taken by then: dropped
const GONE_MS = 20_000; // the VPS answers, but has not known of it for this long

// waiting: not yet taken; missed: never taken; lost: the VPS was restarted under it; failed: it could not be started.
export type CommandState = "waiting" | "running" | "done" | "stopped" | "timeout" | "lost" | "failed" | "missed";
const ENDED = new Set<CommandState>(["done", "stopped", "timeout", "lost", "failed"]);

interface Kept {
  id: string;
  at: number;
  text: string; // sealed
  state: CommandState;
  given: number; // when it was first handed out; 0: not yet
  stop: boolean; // to be stopped
  began: number | null;
  ended: number | null;
  code: number | null; // its exit code
  note: string; // why it failed, in the VPS's words
}
interface Ended extends Kept { output: string; cut: boolean } // 'output' sealed; 'cut': it wrote more, the beginning is gone

export interface CommandView { id: string; at: number; text: string; state: CommandState; stopping: boolean; given: boolean; began: number | null; ended: number | null; code: number | null; note: string }
export interface CommandsView { busy: boolean; list: CommandView[]; shown: { id: string; output: string; cut: boolean } | null }

// What a running command wrote so far lives in this server's memory only.
interface Memory { id: string; output: string; cut: boolean; gone: number; settled: string }
const none = (): Memory => ({ id: "", output: "", cut: false, gone: 0, settled: "" });
const memory: Memory = ((globalThis as { __vpscommand?: Memory }).__vpscommand ??= none());
export function forgetCommands(): void { Object.assign(memory, none()); } // only for the tests: as after a restart of the server

async function changing<T>(work: () => Promise<T>): Promise<T> {
  for (let i = 0; i < 40; i++) {
    const done = await withLock("vpscommands", 10_000, async () => ({ value: await work() }));
    if (done) return done.value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Another change is being saved; try again.");
}

const current = () => getJson<Kept | null>(CURRENT, null);
const past = () => getJson<Ended[]>(PAST, []);

async function settle(c: Kept, change: Partial<Kept>, output = "", cut = false): Promise<void> {
  const ended: Ended = { ...c, ...change, output: seal(output, PURPOSE), cut };
  await setJson(PAST, [ended, ...(await past()).filter((p) => p.id !== c.id)].slice(0, KEEP));
  await deleteKey(CURRENT);
  Object.assign(memory, none());
}

// One the VPS did not take in time does not run later.
async function expire(c: Kept | null, now: number): Promise<Kept | null> {
  if (!c || c.state !== "waiting" || now - c.at <= TAKE_MS) return c;
  await settle(c, { state: "missed", ended: now });
  return null;
}

// ---- the admin's side ------------------------------------------------------------------

export async function runCommand(given: unknown, now = Date.now()): Promise<{ error: string; id: string }> {
  const text = typeof given === "string" ? given.replace(/\r\n?/g, "\n").trim() : "";
  const no = (error: string) => ({ error, id: "" });
  if (!text) return no("Type a command first.");
  if (text.length > COMMAND_CHARS) return no(`A command has at most ${COMMAND_CHARS.toLocaleString("en-US")} characters.`);
  if (text.includes("\0")) return no("This command has a character that Windows does not take.");
  if (!secretboxReady()) return no("The website cannot keep commands sealed: SESSION_SECRET is not set on its server.");
  return changing(async () => {
    if (await expire(await current(), now)) return no("Another command is still at work: wait for it, or stop it.");
    const c: Kept = { id: randomUUID(), at: now, text: seal(text, PURPOSE), state: "waiting", given: 0, stop: false, began: null, ended: null, code: null, note: "" };
    Object.assign(memory, none(), { settled: memory.settled });
    await setJson(CURRENT, c);
    return { error: "", id: c.id };
  });
}

// Not yet handed out: it is dropped here. Otherwise the VPS is told to stop it.
export async function stopCommand(now = Date.now()): Promise<string> {
  return changing(async () => {
    const c = await current();
    if (!c) return "No command is at work.";
    if (c.given) await setJson(CURRENT, { ...c, stop: true });
    else await settle(c, { state: "stopped", ended: now });
    return "";
  });
}

export async function clearCommands(): Promise<void> {
  await changing(() => deleteKey(PAST));
}

const viewOf = (c: Kept): CommandView => ({ id: c.id, at: c.at, text: open(c.text, PURPOSE) ?? "(cannot be read any more)", state: c.state, stopping: c.stop, given: c.given > 0, began: c.began, ended: c.ended, code: c.code, note: c.note });

// The commands, the newest first, and what one of them wrote (the newest one's without an id).
export async function commandsView(id = "", now = Date.now()): Promise<CommandsView> {
  let c = await current();
  if (c?.state === "waiting" && now - c.at > TAKE_MS) c = await changing(async () => expire(await current(), now));
  const old = await past(), list = [...(c ? [c] : []), ...old];
  const which = list.find((x) => x.id === id) ?? list[0];
  const wrote = !which ? null : which === c ? (memory.id === which.id ? memory : { output: "", cut: false }) : { output: open((which as Ended).output, PURPOSE) ?? "", cut: (which as Ended).cut };
  return { busy: !!c, list: list.map(viewOf), shown: which && wrote ? { id: which.id, output: wrote.output, cut: wrote.cut } : null };
}

// ---- the VPS's side ----------------------------------------------------------------------

// What a program wrote, as plain text: without colours and other terminal codes.
export const plain = (v: unknown) => String(v ?? "").replace(/\u001b(\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(\u0007|\u001b\\)?|[@-Z\\-_])/g, "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");

const count = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));

export interface CommandTold { command?: { id: string; text: string; seconds: number }; stop?: string; every?: number }

// One call of the VPS: how the command it has stands ('said'), and what it is told. 'can': its program
// takes commands; 'ahead': how far its clock is ahead of ours.
export async function commandRound(said: Record<string, unknown> | null | undefined, can: boolean, now = Date.now(), ahead = 0): Promise<CommandTold> {
  const id = typeof said?.id === "string" ? said.id : "", state = String(said?.state ?? "") as CommandState | "starting";
  const c = await current();
  if (!c && (!id || !ENDED.has(state as CommandState) || memory.settled === id)) return {};
  return changing(async () => {
    const c = await current();
    const time = (v: unknown) => { const t = count(v); return t && t > 0 ? Math.round(t - ahead) : null; };
    const told = (): Partial<Kept> => ({ began: time(said?.began), ended: time(said?.ended) ?? now, code: count(said?.code), note: plain(said?.note).replace(/\s+/g, " ").trim().slice(0, 300) });
    const output = said?.output === undefined || said?.output === null ? null : plain(said.output).slice(-OUTPUT_CHARS);
    const cut = said?.cut === true || (output !== null && plain(said?.output).length > OUTPUT_CHARS);
    if (!c || c.id !== id) {
      // One given up here that the VPS did run after all: now it is known.
      if (id && ENDED.has(state as CommandState) && memory.settled !== id) {
        const list = await past(), was = list.find((p) => p.id === id);
        if (was?.state === "missed") await setJson(PAST, list.map((p) => (p === was ? { ...p, ...told(), state: state as CommandState, output: seal(output ?? "", PURPOSE), cut } : p)));
        memory.settled = id;
      }
      if (!c) return {};
      if (c.state === "waiting") {
        if (!can || !(await expire(c, now))) return {};
        const text = open(c.text, PURPOSE);
        if (text === null) { await settle(c, { state: "failed", ended: now, note: "The website's SESSION_SECRET was changed." }); return {}; }
        if (!c.given) await setJson(CURRENT, { ...c, given: now });
        return { command: { id: c.id, text, seconds: COMMAND_SECONDS }, ...(c.stop && { stop: c.id }), every: 1 };
      }
      // It ran, and the VPS knows nothing of it (any more).
      memory.gone ||= now;
      if (now - memory.gone > GONE_MS) await settle(c, { state: "lost", ended: now }, memory.id === c.id ? memory.output : "", memory.cut);
      return { every: 1 };
    }
    memory.gone = 0;
    if (output !== null) Object.assign(memory, { id, output, cut });
    if (ENDED.has(state as CommandState)) {
      const [text, short] = memory.id === id ? [memory.output, memory.cut] : ["", false];
      await settle(c, { ...told(), state: state as CommandState }, text, short);
      memory.settled = id;
      return {};
    }
    if (c.state !== "running" || (c.began === null && time(said?.began) !== null)) await setJson(CURRENT, { ...c, state: "running", given: c.given || now, began: time(said?.began) });
    return { ...(c.stop && { stop: c.id }), every: 1 };
  });
}
