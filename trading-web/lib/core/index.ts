// SPDX-License-Identifier: GPL-3.0-or-later
//
// The decision core of Shadow Trading, ported from applications/trading/core:
// signals and consensus (signal.ts), the risk rules (risk.ts) and the paper
// account (paper.ts).

export * from "./signal";
export * from "./risk";
export * from "./paper";
export { formatFixed } from "./cstd";
