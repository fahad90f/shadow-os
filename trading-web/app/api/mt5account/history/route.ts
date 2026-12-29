// SPDX-License-Identifier: GPL-3.0-or-later
// The history of the signed-in account's own MT5 (lib/mt5historyapi.ts). Whose
// it is comes from the session only.
import { currentUser } from "@/lib/db";
import { historyAnswer } from "@/lib/mt5historyapi";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withUser((req) => historyAnswer(req, currentUser()));
