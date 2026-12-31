// SPDX-License-Identifier: GPL-3.0-or-later
// Why a setup was made, step by step: every point of its structure (the marks
// 1, 2, BOS and 3 on the chart, the shaded boxes), every condition of its
// model's rules and whether it is met, the entry, the stop, the target and
// where the setup stands now. Built from the setup the strategy found (the
// same one the chart draws) and the rules in lib/sbt/engine.ts; nothing is
// guessed or added to the rules.
import { price, stamp } from "./format";
import type { SbtSettings } from "./settings";
import type { SetupView, ValidationView } from "./view";

export type StepState = "done" | "waiting" | "failed" | "info";
export interface Step {
  title: string;
  text: string;
  state: StepState;
}

export interface ExplainContext {
  sbt: Pick<SbtSettings, "touch_entry" | "validation" | "conditions" | "require_pd_array" | "sl_pips" | "tp_pips" | "stop_buffer_atr"> & { sl_far_edge?: boolean; sl_nearest_pd?: boolean; zone_at_two?: boolean; ob_extreme?: boolean; area_full_wick?: boolean; wick_test?: boolean; test_after_leave?: boolean; level3_follows?: boolean };
  validation: ValidationView | null; // of the newest break of structure
  // The planned entry, stop and target while the setup waits (the signal's).
  planned?: { entry: number; stop: number; takeProfit: number } | null;
}

const at = (p: { price: number; time: number } | null | undefined) => (p && p.time ? `${price(p.price)} at ${stamp(p.time)}` : "—");
const range = (bottom: number, top: number) => (price(bottom) === price(top) ? price(top) : `${price(bottom)} – ${price(top)}`);

// What the stop sits behind, by SetupView.previous.kind.
const STRUCTURE: Record<string, string> = {
  order_block: "the order block", fvg: "the fair value gap", demand: "the demand", supply: "the supply",
  low: "the low of the candle", high: "the high of the candle",
};

export function explainSetup(s: SetupView, ctx: ExplainContext): Step[] {
  const bull = s.direction === "bullish";
  const side = bull ? "BUY" : "SELL";
  const steps: Step[] = [];
  const add = (title: string, text: string, state: StepState = "done") => steps.push({ title, text, state });
  const m = s.model;
  const nine = m === 9 || m === 10;
  const sevenEight = m === 71 || m === 72 || m === 81 || m === 82;
  const open = s.status === "armed" || s.status === "triggered";
  const zone = range(s.zone.bottom, s.zone.top);
  const gap = s.gap && s.gap.top > s.gap.bottom ? `${range(s.gap.bottom, s.gap.top)} (${stamp(s.gap.time)})` : "";
  const sbt = ctx.sbt;

  // ---- the structure ------------------------------------------------------
  add("Level 1 (mark 1)", `${at(s.level1)}: the ${bull ? "external high, the top" : "external low, the bottom"} of the last leg. `
    + `A real pullback followed it (a candle closed ${bull ? "below that candle's low" : "above that candle's high"}), so it is a point of `
    + "the external structure. Swings inside a leg are never Level 1, 2 or 3.");
  add("Level 2 (mark 2)", `${at(s.level2)}: the ${bull ? "low" : "high"} of that pullback. Levels 1 and 2 make the 1-2 of the 1-2-3.`);
  const broke = !!(s.bos && s.bos.time);
  add("Break of structure (mark BOS)", broke
    ? `The candle of ${stamp(s.bos!.time)} closed at ${price(s.bos!.price)}, ${bull ? "above" : "below"} Level 1 (${price(s.level1?.price ?? 0)}). `
      + `The structure broke ${bull ? "up" : "down"}, so the strategy looks for a ${side}. Only a close counts; a wick alone does not.`
    : "No break of structure yet.", broke ? "done" : "waiting");

  // ---- the shared validation ------------------------------------------------
  const check = ctx.validation && s.bos && ctx.validation.time === s.bos.time ? ctx.validation : null;
  if (!sbt.validation) {
    add("Shared structure validation", "Off in Settings. The momentum shift, the impulse-correction and HH/HL are not required; "
      + "the model's own rules below decide.", "info");
  } else if (check && !check.passed) {
    add("Shared structure validation", `WAIT: ${check.note || "the structure did not pass"}. No model trades this break.`, "failed");
  } else {
    add("Shared structure validation", "Passed. It is not the momentum shift (the first break against the trend), Level 2 has a valid "
      + `impulse-correction${check && check.pattern > 0 ? ` (pattern ${check.pattern})` : ""}, and Level 2 is ${bull ? "a higher low" : "a lower high"}.`);
  }

  // ---- the model's own rules ---------------------------------------------
  const area1 = sbt.area_full_wick
    ? `from the Level 1 candle's body ${bull ? "up" : "down"} to the furthest wick beyond Level 1 before the BOS: the whole wick, a sweep beyond Level 1 that did not close beyond it included`
    : `the Level 1 candle, from its ${bull ? "high down to its body" : "low up to its body"}`;
  const demand = s.demand && s.demand.time ? `${range(s.demand.low, s.demand.high)} (${stamp(s.demand.time)})` : "";
  const block = sbt.ob_extreme ? (bull ? "lowest bearish" : "highest bullish") : bull ? "last bearish" : "last bullish"; // Models 4 and 5
  switch (m) {
    case 1:
      if (sbt.zone_at_two && !(s.level2 && s.zone.time > s.level2.time)) add("The Level 2 zone (shaded box)", `${zone}: the ${bull ? "bearish" : "bullish"} candle at Level 2 (${stamp(s.zone.time)}), the last one at or before it. `
        + `The zone goes from Level 2's own ${bull ? "low" : "high"} to the ${bull ? "top" : "bottom"} of that candle's body (or its whole range, by Settings → Strategy), and it is Model 1's.`);
      else add("The Level 2 zone (shaded box)", `${zone}: the ${bull ? "lowest bearish" : "highest bullish"} candle between Level 1 and the BOS `
        + `(${stamp(s.zone.time)}). The zone goes from its ${bull ? "low" : "high"} to the ${bull ? "top" : "bottom"} of its body, its ${bull ? "upper" : "lower"} wick left out (or the whole candle, by Settings → Strategy), and it is Model 1's.`);
      break;
    case 2:
      add("The area of 1 (shaded box)", `${zone}: ${area1}.`);
      add(bull ? "The demand candle" : "The supply candle", `${demand ? `${demand}: ` : ""}the last ${bull ? "bearish" : "bullish"} candle before the `
        + "BOS. Its body touches the area of 1, and that is Model 2.");
      break;
    case 3:
      add("The area of 1 (shaded box)", `${zone}: ${area1}.`);
      add("The fair value gap (blue box)", gap
        ? `${gap}: a gap left by the move through Level 1, overlapping the area of 1. That is Model 3.`
        : "A fair value gap of the move through Level 1 has to overlap the area of 1.", gap ? "done" : "waiting");
      add("Level 3 after the BOS candle", "Model 3 needs a new extreme made after the BOS candle. A test of the area before that ends the setup.",
        s.level3 && s.level3.time && s.bos && s.level3.time > s.bos.time ? "done" : "waiting");
      break;
    case 4:
      add("The MCOB (shaded box)", `${zone} (${stamp(s.zone.time)}): the ${block} candle before the BOS, the MCOB.`);
      add("The fair value gap after it (blue box)", gap
        ? `${gap}: a gap formed after the MCOB, in the move to the BOS. The MCOB plus the gap make Model 4.`
        : "A fair value gap has to follow the MCOB.", gap ? "done" : "waiting");
      break;
    case 5:
      add("The SCOB (shaded box)", `${zone} (${stamp(s.zone.time)}): the ${block} candle on the area of 1 before the BOS, the SCOB.`);
      add("The fair value gap right after it (blue box)", gap
        ? `${gap}: the gap right after the SCOB. The SCOB plus the gap make Model 5.`
        : "A fair value gap has to follow the SCOB at once.", gap ? "done" : "waiting");
      break;
    case 71:
    case 72:
      add("The area of 2 (shaded box)", `${zone}: the Level 2 zone, already tested before the break of structure, so Model 1 cannot take it.`);
      add(m === 71 ? `The inducement: a ${bull ? "support" : "resistance"} after Level 3` : "The inducement: an IDM order block before the BOS", s.inducement
        ? `${range(s.inducement.bottom, s.inducement.top)} (${stamp(s.inducement.time)}): ${m === 71
          ? `a ${bull ? "support above" : "resistance below"} the area that draws early ${bull ? "buyers" : "sellers"} in`
          : `an order block ${bull ? "above" : "below"} the area`}. The area of 2 may be tested only after it.`
        : m === 71 ? `Waiting for a ${bull ? "support above" : "resistance below"} the area after Level 3. A test of the area before it ends the setup.`
          : `An IDM order block ${bull ? "above" : "below"} the area, formed before the BOS. A test of the area before it ends the setup.`,
        s.inducement ? "done" : "waiting");
      break;
    case 81:
    case 82:
      add("The area of 1 (shaded box)", `${zone}: ${area1}. No PD array is on it, so Models 2 to 5 do not apply.`);
      add(m === 81 ? `The inducement: a ${bull ? "support" : "resistance"} after Level 3` : "The inducement: an IDM order block in the leg to Level 3", s.inducement
        ? `${range(s.inducement.bottom, s.inducement.top)} (${stamp(s.inducement.time)}): it draws early ${bull ? "buyers" : "sellers"} in. `
          + "The area of 1 may be tested only after it."
        : `Waiting for ${m === 81 ? `a ${bull ? "support" : "resistance"} after Level 3` : "an IDM order block in the leg to Level 3"}. `
          + "A test of the area before it ends the setup.", s.inducement ? "done" : "waiting");
      break;
    case 9:
    case 10:
      add(`The ${s.zoneName} (shaded box)`, `${zone}: ${m === 9 ? `${area1}, with no PD array on it and no inducement`
        : "the Level 2 zone, its PD array already tested (or overlapping it), with no inducement"}.`);
      add("The previous PD array (blue box)", gap
        ? `${gap}: the PD array ${bull ? "below" : "above"} the area. Model ${s.label} waits for the price to reach it first.`
        : `The previous PD array ${bull ? "below" : "above"} the area, which the price has to reach first.`, gap ? "done" : "waiting");
      if (s.mitigation && s.mitigation.price > 0)
        add("Or the mitigation sweep", `${price(s.mitigation.price)}: where the area of 2 was tested before the BOS. After Level 3, a candle that sweeps `
          + `${bull ? "below" : "above"} it and then a close within the area is the other way in`
          + `${s.mitigation.swept ? ` (swept to ${price(s.mitigation.sweep)})` : ""}.`, s.mitigation.swept ? "done" : "info");
      break;
  }
  if (sbt.conditions && m >= 1 && m <= 5)
    add("Conditions (Models 1 to 5)", "Checked: the zone was not tested before the BOS (not mitigated), only its first test counts, "
      + "and an area of 2 may not overlap the previous structure's area of 1. If one of these fails, the setup is invalidated with the reason.");
  if (s.shiftedFrom)
    add("The order of the models", `Taken over from SBT Model ${s.shiftedFrom}, which ${s.shiftedOnStop ? "traded and its trade closed (the next model carries on at once)" : "was invalidated"}. `
      + `The structure carries on as ${s.modelName}.`, "info");

  // ---- Level 3 -------------------------------------------------------------
  const l3 = !!(s.level3 && s.level3.time);
  add("Level 3 (mark 3)", l3
    ? `${at(s.level3)}: the ${bull ? "high" : "low"} of the leg after the BOS. `
      + (s.level3Confirmed ? `Confirmed: a later candle closed ${bull ? "below the low" : "above the high"} of the candle that made it${ctx.sbt.level3_follows ? `. A new ${bull ? "high" : "low"} before the test still moves it.` : ", so it stays there."}`
        : "Still forming: it follows the leg until a pullback confirms it. No entry before that.")
    : "The leg after the BOS has not made it yet.", s.level3Confirmed ? "done" : "waiting");

  // ---- the retest and the entry -----------------------------------------------
  const edge = bull ? s.zone.top : s.zone.bottom;
  const how = nine
    ? `First the price reaches the previous PD array. Then a candle has to close back within the ${s.zoneName}`
      + `${sbt.wick_test ? ` or ${bull ? "above" : "below"} it` : ""}; the entry is the next candle's open`
    : sbt.touch_entry
      ? `The trade opens the moment the price touches the ${bull ? "top" : "bottom"} of the ${s.zoneName} (${price(edge)}), or at the open of a candle that opens inside it`
      : `No trade on the test candle: the bot waits for it to close, then checks it. It has to reach the ${s.zoneName} and close inside it`
        + (sbt.wick_test ? ` or back ${bull ? "above" : "below"} it (a wick into it is enough; only a close through it, ${bull ? "below" : "above"} it, ends the setup)`
          : `${m >= 3 && m <= 5 && gap ? " (or inside the gap)" : ""}`) + `, after Level 3 was confirmed and without a new ${bull ? "high" : "low"} first`
        + `${m >= 1 && m <= 5 && sbt.conditions ? `, and be the zone's first test${sbt.test_after_leave ? " after the price left it (the breaking move does not count)" : ""}` : ""}${sevenEight ? ", after the inducement" : ""}. `
        + "Only then the entry, at the next candle's open";
  if (s.retest && s.retest.time)
    add("The retest (mark test)", !nine && !sbt.touch_entry
      ? `The test candle of ${stamp(s.retest.time)} closed at ${price(s.retest.price)}, `
        + (s.retest.price >= s.zone.bottom && s.retest.price <= s.zone.top ? `inside the ${s.zoneName}`
          : `${bull ? "above" : "below"} the ${s.zoneName} after its wick reached it`)
        + `${sevenEight ? " after the inducement" : ""}, after Level 3 was confirmed and without a new ${bull ? "high" : "low"} first: valid.`
      : `${at(s.retest)}: the price came back to the ${s.zoneName}${sevenEight ? " after the inducement" : ""}, `
        + `after Level 3 was confirmed and without making a new ${bull ? "high" : "low"} first.`);
  else if (open)
    add("The retest", `Waiting for the price to come back to the ${s.zoneName} (${zone}). ${how}. `
      + `A candle that closes ${bull ? "below" : "above"} the zone before that invalidates the setup.`, "waiting");
  if (sbt.require_pd_array)
    add("A PD array confirms the retest", s.confirmations.length
      ? s.confirmations.map((c) => `${c.kind} ${range(c.bottom, c.top)}`).join("; ")
      : `Required in Settings: a PD array ${bull ? "at or below" : "at or above"} the zone has to be reached by the move into it, else the setup is skipped.`,
      s.confirmations.length ? "done" : open ? "waiting" : "info");
  else if (s.confirmations.length)
    add("PD arrays with the zone", s.confirmations.map((c) => `${c.kind} ${range(c.bottom, c.top)}`).join("; ")
      + ` (${bull ? "at or below" : "at or above"} the zone, unbroken, reached by the move into it).`, "info");

  const plan = ctx.planned ?? null;
  const entry = s.entry > 0 ? s.entry : plan?.entry ?? 0;
  const stop = s.stop > 0 ? s.stop : plan?.stop ?? 0;
  const target = s.target > 0 ? s.target : plan?.takeProfit ?? 0;
  if (s.entryTime > 0) add("Entry", `${side} at ${price(s.entry)}, ${stamp(s.entryTime)}.`);
  else if (s.status === "triggered") add("Entry", `${side} at the next candle's open.`, "waiting");
  else if (open) add("Entry", nine || !sbt.touch_entry ? (!nine && sbt.wick_test
      ? `${side} at the open of the candle after the test candle (the one that reaches the zone and does not close through it).`
      : `${side} at the open of the candle after the one that closes in the zone.`)
    : `${side} at the first touch of the zone, ${price(edge)} (or the open, if a candle opens inside it).`, "waiting");
  else add("Entry", "No entry was made.", "info");

  // ---- the stop and the target -----------------------------------------------
  const buffer = `${sbt.stop_buffer_atr} ATR`;
  const prev = s.previous && s.previous.top > s.previous.bottom ? s.previous : null;
  let why: string;
  const beyondOf = () => (m === 2 ? `the zone and the ${bull ? "demand" : "supply"} candle` : m === 3 ? "the zone and the gap"
    : m === 5 || m === 81 || m === 82 ? "the zone" : `the ${s.zoneName} and Level 2`);
  if (sbt.sl_pips > 0) why = `a fixed distance from the entry, set in Settings (${sbt.sl_pips} pips)`;
  // A setup saved before the previous PD array was kept with it: the rule, not a claim.
  else if (s.previous === undefined) why = sbt.sl_far_edge
    ? `${bull ? "below the bottom" : "above the top"} of the previous PD array ${bull ? "below" : "above"} the zone (and of the zone), by ${buffer}; without one, ${bull ? "below" : "above"} ${beyondOf()}`
    : `just ${bull ? "below the top" : "above the bottom"} of the previous PD array ${bull ? "below" : "above"} `
    + `the zone, by ${buffer}; without one, ${bull ? "below" : "above"} ${beyondOf()}`;
  else if (prev?.kind && sbt.sl_far_edge) why = `just ${bull ? "below" : "above"} ${STRUCTURE[prev.kind] ?? "the previous PD array"} ${range(prev.bottom, prev.top)} `
    + `(${stamp(prev.time)}), by ${buffer}: the nearest structure that reaches ${bull ? "below" : "above"} the ${s.zoneName} (an order block, a fair value gap, ${bull ? "a demand or a low" : "a supply or a high"})`;
  else if (prev && sbt.sl_far_edge) why = `${bull ? "below the bottom" : "above the top"} of the previous PD array ${range(prev.bottom, prev.top)} `
    + `(${stamp(prev.time)}) and of the ${s.zoneName}, by ${buffer}: beyond the far side of both, so the price has to break through the whole PD array to stop the trade`
    + `${nine ? "" : ` (the nearest unbroken one ${bull ? "below" : "above"} the zone)`}`;
  else if (prev) why = `just ${bull ? "below the top" : "above the bottom"} of the previous PD array ${range(prev.bottom, prev.top)} `
    + `(${stamp(prev.time)}), by ${buffer}${nine ? "" : `: the nearest unbroken one ${bull ? "below" : "above"} the zone`}`;
  else {
    why = `${bull ? "below" : "above"} ${beyondOf()}, by ${buffer}. There is no ${sbt.sl_nearest_pd && sbt.sl_far_edge ? "nearer structure" : "previous PD array"} ${bull ? "below" : "above"} the zone to put it behind`;
    if (m === 1 && !sbt.touch_entry) why += `; Model 1 also puts it beyond the testing candle's ${bull ? "low" : "high"}`;
  }
  if (m === 10 && s.mitigation?.swept && sbt.sl_pips <= 0)
    why += `. If the entry came from the sweep, it is beyond the sweep (${price(s.mitigation.sweep)}), the area of 2 and Level 2`;
  add("Stop loss", `${stop > 0 ? price(stop) : "Set at the retest"}: ${why}.`, stop > 0 ? "done" : open ? "waiting" : "info");
  const rr = entry > 0 && stop > 0 && target > 0 && Math.abs(entry - stop) > 0 ? Math.abs(target - entry) / Math.abs(entry - stop) : 0;
  add("Take profit", `${target > 0 ? price(target) : "—"}: ${s.targetMovedFrom ? `your take profit for this trade, moved from Level 3's body (${price(s.targetMovedFrom)})`
    : sbt.tp_pips > 0 ? `a fixed distance from the entry, set in Settings (${sbt.tp_pips} pips)`
    : ctx.sbt.level3_follows ? `Level 3's body, the ${bull ? "highest" : "lowest"} candle body of the leg after the BOS (not a wick)`
    : `Level 3's body, the ${bull ? "top" : "bottom"} of the Level 3 candle's body (not its wick)`}.`
    + `${rr > 0 ? ` Reward to risk ${rr.toFixed(2)}.` : ""} There is no reward-to-risk minimum.`, target > 0 ? "done" : "waiting");

  // ---- now ----------------------------------------------------------------
  const note = s.note ? `: ${s.note}` : "";
  const now: Record<string, [string, StepState]> = {
    armed: ["Armed: waiting for the retest.", "waiting"],
    triggered: ["The retest closed in the zone: the entry is the next candle's open.", "waiting"],
    entered: ["In the trade.", "done"],
    target: ["The target was reached.", "done"],
    stopped: ["The stop was reached.", "failed"],
    invalidated: [`Invalidated${note}.`, "failed"],
    skipped: [`Not taken${note}.`, "failed"],
    expired: [`Expired${note}.`, "failed"],
  };
  const [text, state] = now[s.status] ?? [`${s.status}${note}.`, "info"];
  add("Now", s.outcome ? `${text} ${s.outcome}` : text, state);
  return steps;
}
