// SPDX-License-Identifier: GPL-3.0-or-later
// Every test file: the trading hours (lib/hours.ts) are read on a fixed clock,
// 12:00 Pakistan time, so that no run depends on the time of day it happens
// at. The tests of the hours set their own clock.
import { setTestClock } from "@/lib/hours";

export const MIDDAY_PAKISTAN = Date.UTC(2026, 0, 5, 7, 0);
setTestClock(() => MIDDAY_PAKISTAN);
