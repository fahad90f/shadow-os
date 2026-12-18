// SPDX-License-Identifier: GPL-3.0-or-later
// The bot's tables, wherever they are: a PostgreSQL database of the server's
// own when DATABASE_URL is set (lib/pgstore.ts, the VPS), otherwise Supabase
// (lib/supabase.ts). Both modules have the same functions; lib/db.ts calls
// them through this one.
import * as pg from "./pgstore";
import * as supabase from "./supabase";

export type { UserRow } from "./supabase";

export type TablesKind = "postgres" | "supabase";

export function tablesKind(): TablesKind | null {
  if (pg.postgresSettings()) return "postgres";
  if (supabase.supabaseSettings()) return "supabase";
  return null;
}

// Both modules must have the same functions (checked here by the compiler).
type Store = Omit<typeof supabase, "supabaseSettings">;
const pgStore: Store = pg;
const supabaseStore: Store = supabase;
const store = (): Store => (tablesKind() === "postgres" ? pgStore : supabaseStore);

export const kvGet: typeof supabase.kvGet = (...a) => store().kvGet(...a);
export const kvSet: typeof supabase.kvSet = (...a) => store().kvSet(...a);
export const kvList: typeof supabase.kvList = (...a) => store().kvList(...a);
export const kvDelete: typeof supabase.kvDelete = (...a) => store().kvDelete(...a);
export const kvDeletePrefix: typeof supabase.kvDeletePrefix = (...a) => store().kvDeletePrefix(...a);
export const logInsert: typeof supabase.logInsert = (...a) => store().logInsert(...a);
export const activityList: typeof supabase.activityList = (...a) => store().activityList(...a);
export const equityUpsert: typeof supabase.equityUpsert = (...a) => store().equityUpsert(...a);
export const equityList: typeof supabase.equityList = (...a) => store().equityList(...a);
export const equityClear: typeof supabase.equityClear = (...a) => store().equityClear(...a);
export const reviewSet: typeof supabase.reviewSet = (...a) => store().reviewSet(...a);
export const reviewGet: typeof supabase.reviewGet = (...a) => store().reviewGet(...a);
export const deskInsert: typeof supabase.deskInsert = (...a) => store().deskInsert(...a);
export const deskList: typeof supabase.deskList = (...a) => store().deskList(...a);
export const deskClear: typeof supabase.deskClear = (...a) => store().deskClear(...a);
export const usersList: typeof supabase.usersList = (...a) => store().usersList(...a);
export const userGet: typeof supabase.userGet = (...a) => store().userGet(...a);
export const userInsert: typeof supabase.userInsert = (...a) => store().userInsert(...a);
export const userUpdate: typeof supabase.userUpdate = (...a) => store().userUpdate(...a);
export const userDelete: typeof supabase.userDelete = (...a) => store().userDelete(...a);
export const lockTake: typeof supabase.lockTake = (...a) => store().lockTake(...a);
export const lockRelease: typeof supabase.lockRelease = (...a) => store().lockRelease(...a);
export const metaGet: typeof supabase.metaGet = (...a) => store().metaGet(...a);
export const metaClaim: typeof supabase.metaClaim = (...a) => store().metaClaim(...a);
export const metaSet: typeof supabase.metaSet = (...a) => store().metaSet(...a);
export const bulkUpsert: typeof supabase.bulkUpsert = (...a) => store().bulkUpsert(...a);
export const bulkInsert: typeof supabase.bulkInsert = (...a) => store().bulkInsert(...a);
export const deleteRows: typeof supabase.deleteRows = (...a) => store().deleteRows(...a);
