// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard's accounts (only with the admin cookie, ADMIN_PASSWORD):
// the list (GET), and creating one, setting its password, resetting its
// second sign-in step (lost phone) or deleting it with all its data (POST
// { action, username, password }). A new password or a reset second step
// signs the account out everywhere. There is no sign-up: this is the only way
// an account is made.
import { NextResponse } from "next/server";
import { accountExists, createAccount, deleteAccount, ensureFirstAccount, listAccounts, setPassword } from "@/lib/accounts";
import { ADMIN_COOKIE, ADMIN_UNSET, adminPassword, cookieOf, isAdmin } from "@/lib/admin";
import { endAllSessions, mfaEnabled, removeMfa } from "@/lib/authstore";
import { databaseKind, importStatus } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function denied(req: Request): Promise<NextResponse | null> {
  if (!adminPassword()) return NextResponse.json({ error: ADMIN_UNSET }, { status: 503 });
  if (!(await isAdmin(cookieOf(req, ADMIN_COOKIE)))) return NextResponse.json({ error: "Sign in with the admin password first." }, { status: 401 });
  return null;
}

async function listing() {
  await ensureFirstAccount();
  const accounts = await listAccounts();
  const mfa: Record<string, boolean> = {};
  for (const a of accounts) mfa[a.username] = await mfaEnabled("user", a.username).catch(() => false);
  return { accounts, mfa, database: databaseKind(), imported: await importStatus().catch(() => null) };
}

export async function GET(req: Request) {
  const no = await denied(req);
  if (no) return no;
  return NextResponse.json(await listing(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; username?: unknown; password?: unknown; confirm?: unknown };
  let error: string;
  if (body.action === "create") error = await createAccount(body.username, body.password);
  else if (body.action === "password") {
    error = await setPassword(body.username, body.password);
    if (!error) await endAllSessions(String(body.username).trim().toLowerCase());
  } else if (body.action === "reset-mfa") {
    const name = String(body.username ?? "").trim().toLowerCase();
    if (!(await accountExists(name))) error = "No such account.";
    else {
      await removeMfa("user", name);
      await endAllSessions(name);
      error = "";
    }
  }
  else if (body.action === "delete") {
    // Typed again, so that no account is deleted by a slip.
    error = String(body.confirm ?? "").trim().toLowerCase() !== String(body.username ?? "").trim().toLowerCase()
      ? "Type the username again to delete the account." : await deleteAccount(body.username);
  } else error = "Unknown action.";
  return NextResponse.json({ error, ...(await listing()) }, { status: error ? 400 : 200 });
}
