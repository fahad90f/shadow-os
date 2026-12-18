-- SPDX-License-Identifier: GPL-3.0-or-later
-- Apex Forex Trading: the bot's tables in the VPS's own PostgreSQL
-- (lib/pgstore.ts). The same tables as supabase/schemas/bot.sql, for a plain
-- PostgreSQL with no Supabase roles. Applied by `apexforex db setup` as the
-- postgres superuser, in the database apexforex, after the roles exist:
--   apexforex_owner  NOLOGIN: owns the schema, the tables and the functions;
--   apexbot          the bot (peer authentication over the Unix socket): may
--                    read and write rows and run the two functions, nothing
--                    else (no DDL, no other database, no superuser).
-- Running it again changes nothing.

set client_min_messages = warning;

-- Nobody but the owner creates objects here, and only the bot reads them.
alter schema public owner to apexforex_owner;
revoke all on schema public from public;

set role apexforex_owner;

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

-- One bot run at a time per account.
create table if not exists public.locks (
  name text primary key,
  until bigint not null
);

-- Markers (the one-time import, the timer's last call, ...).
create table if not exists public.app_meta (
  key text primary key,
  value jsonb,
  updated bigint not null default 0
);

-- Takes the lock 'p_name' until 'p_until' when it is free (or expired at
-- 'p_now'); true when taken.
create or replace function public.take_lock(p_name text, p_until bigint, p_now bigint)
returns boolean
language plpgsql
security invoker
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
security invoker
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

reset role;

-- What the bot may do: rows only.
grant usage on schema public to apexbot;
grant select, insert, update, delete on all tables in schema public to apexbot;
grant usage, select on all sequences in schema public to apexbot;
revoke all on function public.take_lock(text, bigint, bigint) from public;
revoke all on function public.trim_rows(text, text, integer) from public;
grant execute on function public.take_lock(text, bigint, bigint) to apexbot;
grant execute on function public.trim_rows(text, text, integer) to apexbot;
