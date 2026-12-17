-- SPDX-License-Identifier: GPL-3.0-or-later
-- Shadow Trading's database on Supabase (lib/db.ts, lib/supabase.ts).
-- Every row belongs to one account (username); '' holds what the accounts
-- share (the news calendar, the scheduler's last call). Row level security is
-- on and there are no policies: only the server, with the project's secret
-- (service role) key, reads or writes. This is the declarative schema:
-- edit it, then `npx supabase db schema declarative sync -f <name> --apply`
-- writes the change as a migration in supabase/migrations (applied to the
-- hosted project with `npx supabase db push`).

create table if not exists public.app_users (
  username text primary key,
  password_hash text not null,
  created_at bigint not null,
  last_login bigint not null default 0
);

create table if not exists public.kv (
  username text not null,
  key text not null,
  value jsonb,
  updated bigint not null,
  primary key (username, key)
);

create table if not exists public.activity (
  id bigserial primary key,
  username text not null,
  time bigint not null,
  kind text not null,
  text text not null
);
create index if not exists activity_user_id on public.activity (username, id desc);

create table if not exists public.equity (
  username text not null,
  time bigint not null,
  value double precision not null,
  primary key (username, time)
);

create table if not exists public.reviews (
  username text not null,
  setup_id text not null,
  time bigint not null,
  result jsonb,
  primary key (username, setup_id)
);

create table if not exists public.desk (
  id bigserial primary key,
  username text not null,
  time bigint not null,
  role text not null,
  text text not null,
  market text not null default '',
  model text not null default '',
  state text not null default ''
);
create index if not exists desk_user_id on public.desk (username, id desc);

-- One bot run at a time per account, across server instances.
create table if not exists public.locks (
  name text primary key,
  until bigint not null
);

-- The one-time import from Vercel Blob, and other markers.
create table if not exists public.app_meta (
  key text primary key,
  value jsonb,
  updated bigint not null default 0
);

alter table public.app_users enable row level security;
alter table public.kv enable row level security;
alter table public.activity enable row level security;
alter table public.equity enable row level security;
alter table public.reviews enable row level security;
alter table public.desk enable row level security;
alter table public.locks enable row level security;
alter table public.app_meta enable row level security;

-- Takes the lock 'p_name' until 'p_until' when it is free (or expired at
-- 'p_now'); true when taken.
create or replace function public.take_lock(p_name text, p_until bigint, p_now bigint)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  insert into public.locks (name, until) values (p_name, p_until)
  on conflict (name) do update set until = excluded.until where public.locks.until < p_now;
  return found;
end;
$$;

-- Keeps the newest 'p_keep' rows of an account's log, equity curve or desk.
create or replace function public.trim_rows(p_table text, p_username text, p_keep integer)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_table = 'activity' then
    delete from public.activity where username = p_username and id < (
      select id from public.activity where username = p_username order by id desc offset p_keep limit 1);
  elsif p_table = 'desk' then
    delete from public.desk where username = p_username and id < (
      select id from public.desk where username = p_username order by id desc offset p_keep limit 1);
  elsif p_table = 'equity' then
    delete from public.equity where username = p_username and time < (
      select time from public.equity where username = p_username order by time desc offset p_keep limit 1);
  end if;
end;
$$;

revoke all on function public.take_lock(text, bigint, bigint) from public, anon, authenticated;
revoke all on function public.trim_rows(text, text, integer) from public, anon, authenticated;
grant execute on function public.take_lock(text, bigint, bigint) to service_role;
grant execute on function public.trim_rows(text, text, integer) to service_role;
