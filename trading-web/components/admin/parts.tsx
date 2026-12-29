"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard's building blocks: calling its API, panels, readouts,
// dialogs, and a row's menu. Their look is in components/admin/admin.css.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BASE_PATH } from "@/lib/base";
import type { AdminAccount } from "@/lib/adminview";
import type { PositionView } from "@/lib/view";
import { IconClose, IconMore } from "../Icons";

export type { AdminAccount };
export type ToastKind = "info" | "success" | "error";
export type Say = (text: string, kind?: ToastKind) => void;
// One open trade of one account.
export interface OpenTrade { user: string; account: AdminAccount; p: PositionView }

export interface Answer { ok: boolean; status: number; error: string; body: Record<string, unknown> }

// One call to /api/admin/...; 'error' is "" when it went well, else what to tell the admin.
export async function callAdmin(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<Answer> {
  try {
    const r = await fetch(`${BASE_PATH}/api/admin/${path}`, {
      method, cache: "no-store",
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    const answer = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: r.ok, status: r.status, error: r.ok ? "" : String(answer.error || "Something went wrong; try again."), body: answer };
  } catch {
    return { ok: false, status: 0, error: "The server did not answer; try again.", body: {} };
  }
}

export const REASON: Record<string, string> = {
  take_profit: "Target", stop_loss: "Stop loss", break_even: "Break-even", trailing_stop: "Trailing stop", manual: "By hand", signal_flip: "Reversed", risk_halt: "Halted",
};

export function Panel({ title, sub, right, flush, children }: { title?: ReactNode; sub?: ReactNode; right?: ReactNode; flush?: boolean; children: ReactNode }) {
  return (
    <section className={`adm-panel${flush ? " flush" : ""}`}>
      {(title || right) && (
        <header className="adm-panel-head">
          <div className="adm-panel-title"><h2>{title}</h2>{sub && <p>{sub}</p>}</div>
          {right && <div className="adm-panel-right">{right}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Metric({ label, value, tone, sub }: { label: string; value: ReactNode; tone?: "up" | "down" | ""; sub?: ReactNode }) {
  return (
    <div className="adm-metric">
      <div className="adm-metric-label">{label}</div>
      <div className={`adm-metric-value ${tone ?? ""}`}>{value}</div>
      {sub && <div className="adm-metric-sub">{sub}</div>}
    </div>
  );
}

export const tone = (v: number): "up" | "down" | "" => (v > 0 ? "up" : v < 0 ? "down" : "");

export function Side({ side }: { side: "buy" | "sell" }) {
  return <span className={`adm-side ${side}`}>{side === "buy" ? "Buy" : "Sell"}</span>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="adm-empty"><strong>{title}</strong>{children && <span>{children}</span>}</div>;
}

// A dialog of the browser's own kind: it keeps the focus inside, and Escape closes it.
export function Dialog({ title, sub, onClose, footer, wide, children }: {
  title: string; sub?: ReactNode; onClose: () => void; footer?: ReactNode; wide?: boolean | "page"; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
    return () => el?.close();
  }, []);
  return (
    <dialog ref={ref} className={`adm-dialog${wide ? " wide" : ""}${wide === "page" ? " page" : ""}`} aria-label={title}
            onCancel={(e) => { e.preventDefault(); onClose(); }}
            onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="adm-dialog-box">
        <header className="adm-dialog-head">
          <div><h2>{title}</h2>{sub && <p>{sub}</p>}</div>
          <button type="button" className="adm-icon" aria-label="Close" onClick={onClose}><IconClose aria-hidden /></button>
        </header>
        <div className="adm-dialog-body">{children}</div>
        {footer && <footer className="adm-dialog-foot">{footer}</footer>}
      </div>
    </dialog>
  );
}

export interface Question {
  title: string; text: ReactNode; yes: string; danger?: boolean;
  typed?: string; // to be typed before it can be done
  input?: { label: string; type: string; min: number; hint: string }; // asked for with it (a new password)
  run: (value: string) => Promise<string>; // "" when done, else why not
}

// Asks before something is done, and does it; what went wrong stays in the dialog.
export function Ask({ q, onClose }: { q: Question; onClose: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = q.typed ? value.trim().toLowerCase() === q.typed.toLowerCase() : q.input ? value.length >= q.input.min : true;
  return (
    <Dialog title={q.title} onClose={onClose}>
      <form className="adm-form" onSubmit={async (e) => {
        e.preventDefault();
        if (!ready || busy) return;
        setBusy(true);
        setError("");
        const wrong = await q.run(value);
        setBusy(false);
        if (wrong) setError(wrong); else onClose();
      }}>
        <p className="adm-text">{q.text}</p>
        {q.typed && (
          <label className="adm-field"><span>Type <b>{q.typed}</b> to confirm</span>
            <input className="adm-input" autoFocus autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} /></label>
        )}
        {q.input && (
          <label className="adm-field"><span>{q.input.label}</span>
            <input className="adm-input" autoFocus type={q.input.type} autoComplete="new-password" value={value} onChange={(e) => setValue(e.target.value)} />
            <small>{q.input.hint}</small></label>
        )}
        {error && <p className="adm-error" role="alert">{error}</p>}
        <div className="adm-actions">
          <button type="button" className="adm-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className={`adm-btn ${q.danger ? "danger" : "primary"}`} disabled={!ready || busy}>{busy ? <span className="spin" /> : q.yes}</button>
        </div>
      </form>
    </Dialog>
  );
}

export interface MenuItem { label: string; run: () => void; danger?: boolean }

// The "…" of a row. The list hangs on the window, so that a table that scrolls does not cut it.
export function RowMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setAt(null), []);
  useEffect(() => {
    if (!at) return;
    list.current?.querySelector("button")?.focus();
    const away = (e: MouseEvent) => { if (!list.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { close(); button.current?.focus(); }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const all = [...(list.current?.querySelectorAll("button") ?? [])];
      const i = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
    };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", key);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", key);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [at, close]);
  return (
    <>
      <button ref={button} type="button" className="adm-icon" aria-haspopup="menu" aria-expanded={!!at} aria-label={label} onClick={() => {
        const r = button.current!.getBoundingClientRect();
        const below = r.bottom + items.length * 36 + 24 < window.innerHeight;
        setAt(at ? null : { top: below ? r.bottom + 4 : r.top - items.length * 36 - 16, right: window.innerWidth - r.right });
      }}><IconMore aria-hidden /></button>
      {at && (
        <div ref={list} className="adm-menu" role="menu" style={{ top: at.top, right: at.right }}>
          {items.map((x) => (
            <button key={x.label} type="button" role="menuitem" className={x.danger ? "danger" : ""} onClick={() => { close(); x.run(); }}>{x.label}</button>
          ))}
        </div>
      )}
    </>
  );
}

export function AccountSelect({ accounts, value, onChange, all }: { accounts: AdminAccount[]; value: string; onChange: (who: string) => void; all?: string }) {
  return (
    <select className="adm-input" aria-label="Account" value={value} onChange={(e) => onChange(e.target.value)}>
      {all && <option value="">{all}</option>}
      {accounts.map((a) => <option key={a.username} value={a.username}>{a.username}</option>)}
    </select>
  );
}

// A text to take elsewhere, with a button that copies it.
export function Copy({ label, text, secret, toast }: { label: string; text: string; secret?: boolean; toast: Say }) {
  return (
    <label className="adm-field"><span>{label}</span>
      <span className="adm-copy">
        <input className="adm-input" readOnly type={secret ? "password" : "text"} value={text} onFocus={(e) => e.target.select()} />
        <button type="button" className="adm-btn" onClick={() => void navigator.clipboard.writeText(text).then(() => toast("Copied.", "success"), () => toast("It could not be copied: select it and press Ctrl+C.", "error"))}>Copy</button>
      </span></label>
  );
}

// What sets up the Windows VPS, and brings its program up to date.
export const setupCommand = () => `irm ${window.location.origin}${BASE_PATH}/api/mt5host | iex`;

export function OldAgent({ version, latest, toast }: { version: string; latest: string; toast: Say }) {
  return (
    <Panel title="Update the program on the MT5 VPS" sub={`It is version ${version}; the newest is ${latest}. Paste this command into PowerShell (Admin) on the VPS and press Enter. It keeps its key and your MT5 logins.`}>
      <Copy label="Command" text={setupCommand()} toast={toast} />
    </Panel>
  );
}
