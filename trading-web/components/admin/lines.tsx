"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// One setting on one line: its name and what it does, its control on the right.
import type { ReactNode } from "react";
import { Switch } from "../ui";

export function Line({ name, hint, children }: { name: string; hint?: ReactNode; children: ReactNode }) {
  return <div className="adm-line"><div><b>{name}</b>{hint && <small>{hint}</small>}</div><div className="adm-line-control">{children}</div></div>;
}
export function SwitchLine({ name, hint, on, save, busy }: { name: string; hint?: string; on: boolean; save: (v: boolean) => void; busy: boolean }) {
  return <Line name={name} hint={hint}><Switch label={name} checked={on} disabled={busy} onChange={save} /></Line>;
}
export function PickLine({ name, hint, value, options, save, busy }: { name: string; hint?: string; value: string; options: [string, string][]; save: (v: string) => void; busy: boolean }) {
  return (
    <Line name={name} hint={hint}>
      <select className="adm-input" aria-label={name} value={value} disabled={busy} onChange={(e) => save(e.target.value)}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </Line>
  );
}
