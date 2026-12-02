// SPDX-License-Identifier: GPL-3.0-or-later
//
// The TypeScript decision core against the C++ one, command for command:
// see parity/core_parity.ts. Skipped where there is no C++ compiler or no
// C++ sources (../applications/trading, or $TRADING_SRC).

import { existsSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { compiler, runParity, tradingSources } from "@/parity/core_parity";

const available = compiler() !== null && existsSync(path.join(tradingSources(), "core/paper.cpp"));

describe.skipIf(!available)("lib/core against applications/trading/core", () => {
  it("gives the same numbers, bit for bit, and the same texts", () => {
    const result = runParity(1, 1);
    expect(result).not.toBeNull();
    expect(result!.compared).toBeGreaterThan(4000);
    expect(result!.mismatches.slice(0, 5)).toEqual([]);
    expect(result!.mismatches.length).toBe(0);
  }, 120_000);
});
