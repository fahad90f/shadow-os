// SPDX-License-Identifier: GPL-3.0-or-later
// The setup the panel shows and the chart draws (currentSetup): one in play
// first; an invalidated, skipped or expired one never (it leaves the chart at
// once and the panel says what the newest structure gave); a trade that ended
// only until a newer structure breaks.
import { describe, expect, it } from "vitest";
import { currentSetup } from "@/lib/bot";
import { Status, makeSetup, type Engine, type Setup } from "@/lib/sbt";
import { makeValidation } from "@/lib/sbt/types";

function setup(id: string, status: Setup["status"], updated: number, more: Partial<Setup> = {}): Setup {
  return { ...makeSetup(), id, status, updated, zoneTop: 110, zoneBottom: 100, ...more };
}
// The two things currentSetup reads of the engine.
function engine(setups: Setup[], newestBos = 0): Engine {
  return { setups: () => setups, validation: () => ({ ...makeValidation(), time: newestBos }) } as unknown as Engine;
}

describe("the setup on the chart and the panel", () => {
  it("never shows an invalidated, skipped or expired setup", () => {
    const dead = [setup("a", Status.Invalidated, 300), setup("b", Status.Skipped, 200), setup("c", Status.Expired, 100)];
    expect(currentSetup(engine(dead, 50), 105)).toBeNull();
  });

  it("shows the setup in play, even when a newer one was invalidated", () => {
    const armed = setup("armed", Status.Armed, 100);
    expect(currentSetup(engine([armed, setup("newer", Status.Invalidated, 500)], 500), 105)?.id).toBe("armed");
    const entered = setup("entered", Status.Entered, 90);
    expect(currentSetup(engine([entered, armed, setup("newer", Status.Invalidated, 500)], 500), 105)?.id).toBe("entered");
  });

  it("shows a trade that ended until a newer structure breaks", () => {
    const won = setup("won", Status.Target, 100, { outcomeTime: 400 });
    expect(currentSetup(engine([won], 100), 105)?.id).toBe("won"); // its own structure
    expect(currentSetup(engine([won, setup("later", Status.Invalidated, 450)], 400), 105)?.id).toBe("won");
    expect(currentSetup(engine([won], 450), 105)).toBeNull(); // a newer structure: the panel says what it gave
    const lost = setup("lost", Status.Stopped, 200, { outcomeTime: 300 });
    expect(currentSetup(engine([won, lost], 300), 105)?.id).toBe("won"); // the newest of the two
  });

  it("never shows a trade made in the history", () => {
    expect(currentSetup(engine([setup("old", Status.Target, 100, { historical: true, outcomeTime: 200 })], 50), 105)).toBeNull();
  });
});
