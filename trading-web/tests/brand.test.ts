// SPDX-License-Identifier: GPL-3.0-or-later
// The strategy is shown as "ATM" in the interface; everything inside keeps "SBT".
import { describe, expect, it } from "vitest";
import { atmify, atmText } from "@/lib/brand";

describe("the display rename (SBT -> ATM)", () => {
  it("renames the whole word only", () => {
    expect(atmText("SBT Model 10, bullish")).toBe("ATM Model 10, bullish");
    expect(atmText("the SBT models read the history")).toBe("the ATM models read the history");
    expect(atmText("[SBT Model 7A] a note")).toBe("[ATM Model 7A] a note");
    expect(atmText("no change here")).toBe("no change here");
    // not a whole word, or lower case (an object key / strategy value): untouched
    expect(atmText("SBTX or sbt stays")).toBe("SBTX or sbt stays");
  });
  it("walks a nested object, leaving numbers and other values alone", () => {
    const got = atmify({
      signal: { reasoning: "SBT Model 2, bearish", entry: 1.07, note: "" },
      setups: [{ name: "SBT Model 10", model: 10 }],
      strategy: "sbt", // the lower-case value the client keys on: not renamed
    });
    expect(got).toEqual({
      signal: { reasoning: "ATM Model 2, bearish", entry: 1.07, note: "" },
      setups: [{ name: "ATM Model 10", model: 10 }],
      strategy: "sbt",
    });
  });
});
