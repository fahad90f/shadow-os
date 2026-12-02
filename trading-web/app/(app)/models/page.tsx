"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Model Panel: NVIDIA's hosted models by role, on and off, tested.
import { useState } from "react";
import { useApp } from "@/components/StateProvider";
import { Card, Notices, NumberField, Setting, Switch, TopBar } from "@/components/ui";
import { BASE_PATH } from "@/lib/base";

const ROLES = [
  { key: "analysis", title: "Analysis (the team)", sub: "Six seats, one per model: trend, momentum, volatility, structure, volume and candles, higher timeframe." },
  { key: "reasoning", title: "Reasoning", sub: "Argues against the setup first." },
  { key: "vision", title: "Vision", sub: "Gets the snapshot too and finds the 1-2-3 in it." },
  { key: "compute", title: "Compute", sub: "Distances to the stop and target in ATRs, reward/risk." },
] as const;

export default function ModelsPage() {
  const { state, setSetting, toast } = useApp();
  const [tests, setTests] = useState<Record<string, string>>({});
  const [newModel, setNewModel] = useState("");
  const [newRole, setNewRole] = useState("analysis");
  if (!state) return (<><TopBar title="Model Panel" /><div className="page"><Notices /></div></>);
  const test = async (model: string) => {
    setTests((t) => ({ ...t, [model]: "testing…" }));
    const r = await fetch(`${BASE_PATH}/api/models`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "test", model }) });
    const body = await r.json().catch(() => ({}));
    setTests((t) => ({ ...t, [model]: body.ok ? `answered in ${(body.ms / 1000).toFixed(1)} s` : body.error || `error ${r.status}` }));
  };
  return (
    <>
      <TopBar title="Model Panel" />
      <div className="page">
        <Notices />
        <Card title="NVIDIA key">
          <p className="small" style={{ lineHeight: 1.55 }}>
            {state.ai.hasKey
              ? <><span className="badge up">set</span> The server has an NVIDIA key (NVIDIA_API_KEY). It is never sent to the browser or stored in the database.</>
              : <><span className="badge warn">not set</span> Add NVIDIA_API_KEY to the server&apos;s environment (Vercel: Project → Settings → Environment Variables; keys start with nvapi- and come from build.nvidia.com). Without it the rules still trade; only the AI review and the desk are off.</>}
          </p>
        </Card>
        <Card title="Review settings">
          <Setting title="Team review" sub="After their first calls, the analysts see each other's calls and make their final ones (told that agreement is not evidence).">
            <Switch label="Team review" checked={state.settings.teamReview} onChange={(on) => setSetting("engine", "teamReview", on)} />
          </Setting>
          <Setting title="Time to answer" sub="A model that has not answered by then is left out of that review.">
            <NumberField label="Time to answer" value={state.settings.modelTimeout} onSave={(v) => setSetting("engine", "modelTimeout", v)} min={30} max={600} unit="s" />
          </Setting>
          <Setting title="AI Desk model" sub="The model that answers in the AI Desk (empty: the first analysis model switched on).">
            <select className="select" aria-label="AI Desk model" value={state.settings.deskModel} onChange={(e) => setSetting("engine", "deskModel", e.target.value)}>
              <option value="">Automatic</option>
              {[...new Set(state.settings.panel.map((m) => m.model))].map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </Setting>
        </Card>
        {ROLES.map((role) => (
          <Card key={role.key} title={role.title} right={<span className="small muted">{role.sub}</span>}>
            <div className="table-wrap">
              <table className="table">
                <tbody>
                  {state.settings.panel.filter((m) => m.role === role.key).map((m) => (
                    <tr key={m.model + m.role}>
                      <td className="mono small">{m.model}</td>
                      <td className="small muted">{tests[m.model] ?? ""}</td>
                      <td style={{ width: 1 }}><button className="btn small" disabled={!state.ai.hasKey} onClick={() => test(m.model)}>Test</button></td>
                      <td style={{ width: 1 }}><button className="btn small ghost" onClick={() => setSetting("panel", "remove", { model: m.model, role: m.role })}>Remove</button></td>
                      <td style={{ width: 1 }}><Switch label={`${m.model} on`} checked={m.enabled} onChange={(on) => setSetting("panel", "enable", { model: m.model, enabled: on })} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ))}
        <Card title="Add a model">
          <form className="row wrap" onSubmit={async (e) => {
            e.preventDefault();
            const error = await setSetting("panel", "add", { model: newModel.trim(), role: newRole });
            if (!error) { setNewModel(""); toast("Added.", "success"); }
          }}>
            <input className="input mono" style={{ flex: 1, minWidth: 240 }} placeholder="vendor/model-name from NVIDIA's catalog" value={newModel} onChange={(e) => setNewModel(e.target.value)} aria-label="Model id" />
            <select className="select" value={newRole} onChange={(e) => setNewRole(e.target.value)} aria-label="Role">
              {ROLES.map((r) => <option key={r.key} value={r.key}>{r.title}</option>)}
            </select>
            <button className="btn primary" type="submit" disabled={!newModel.trim()}>Add</button>
            <button className="btn" type="button" onClick={() => setSetting("panel", "reset", {})}>Restore the built-in panel</button>
          </form>
        </Card>
      </div>
    </>
  );
}
