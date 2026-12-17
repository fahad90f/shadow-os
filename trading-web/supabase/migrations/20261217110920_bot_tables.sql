SET local check_function_bodies = off;

CREATE SEQUENCE "public"."activity_id_seq" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE;

CREATE SEQUENCE "public"."desk_id_seq" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE;

CREATE TABLE "public"."activity" (
  "id"       bigint NOT NULL DEFAULT nextval('public.activity_id_seq'::regclass),
  "username" text   NOT NULL,
  "time"     bigint NOT NULL,
  "kind"     text   NOT NULL,
  "text"     text   NOT NULL,
  CONSTRAINT "activity_pkey" PRIMARY KEY (id)
);

ALTER TABLE "public"."activity"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."app_meta" (
  "key"     text   NOT NULL,
  "value"   jsonb,
  "updated" bigint NOT NULL DEFAULT 0,
  CONSTRAINT "app_meta_pkey" PRIMARY KEY (key)
);

ALTER TABLE "public"."app_meta"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."app_users" (
  "username"      text   NOT NULL,
  "password_hash" text   NOT NULL,
  "created_at"    bigint NOT NULL,
  "last_login"    bigint NOT NULL DEFAULT 0,
  CONSTRAINT "app_users_pkey" PRIMARY KEY (username)
);

ALTER TABLE "public"."app_users"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."desk" (
  "id"       bigint NOT NULL DEFAULT nextval('public.desk_id_seq'::regclass),
  "username" text   NOT NULL,
  "time"     bigint NOT NULL,
  "role"     text   NOT NULL,
  "text"     text   NOT NULL,
  "market"   text   NOT NULL DEFAULT ''::text,
  "model"    text   NOT NULL DEFAULT ''::text,
  "state"    text   NOT NULL DEFAULT ''::text,
  CONSTRAINT "desk_pkey" PRIMARY KEY (id)
);

ALTER TABLE "public"."desk"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."equity" (
  "username" text             NOT NULL,
  "time"     bigint           NOT NULL,
  "value"    double precision NOT NULL,
  CONSTRAINT "equity_pkey" PRIMARY KEY (username, "time")
);

ALTER TABLE "public"."equity"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."kv" (
  "username" text   NOT NULL,
  "key"      text   NOT NULL,
  "value"    jsonb,
  "updated"  bigint NOT NULL,
  CONSTRAINT "kv_pkey" PRIMARY KEY (username, key)
);

ALTER TABLE "public"."kv"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."locks" (
  "name"  text   NOT NULL,
  "until" bigint NOT NULL,
  CONSTRAINT "locks_pkey" PRIMARY KEY (name)
);

ALTER TABLE "public"."locks"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."reviews" (
  "username" text   NOT NULL,
  "setup_id" text   NOT NULL,
  "time"     bigint NOT NULL,
  "result"   jsonb,
  CONSTRAINT "reviews_pkey" PRIMARY KEY (username, setup_id)
);

ALTER TABLE "public"."reviews"
  ENABLE ROW LEVEL SECURITY;

ALTER SEQUENCE "public"."activity_id_seq" OWNED BY "public"."activity"."id";

ALTER SEQUENCE "public"."desk_id_seq" OWNED BY "public"."desk"."id";

CREATE OR REPLACE FUNCTION public.take_lock (
  p_name  text,
  p_until bigint,
  p_now   bigint
)
  RETURNS boolean
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
begin
  insert into public.locks (name, until) values (p_name, p_until)
  on conflict (name) do update set until = excluded.until where public.locks.until < p_now;
  return found;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."take_lock"(text, bigint, bigint) FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.trim_rows (
  p_table    text,
  p_username text,
  p_keep     integer
)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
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
$function$;

REVOKE ALL ON FUNCTION "public"."trim_rows"(text, text, integer) FROM PUBLIC, "anon", "authenticated";

CREATE INDEX activity_user_id ON public.activity USING btree (username, id DESC);

CREATE INDEX desk_user_id ON public.desk USING btree (username, id DESC);

REVOKE ALL ON FUNCTION "public"."take_lock"(text, bigint, bigint) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."take_lock"(text, bigint, bigint) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."take_lock"(text, bigint, bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."trim_rows"(text, text, integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."trim_rows"(text, text, integer) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."trim_rows"(text, text, integer) TO "service_role";

GRANT SELECT, UPDATE, USAGE ON SEQUENCE "public"."activity_id_seq" TO "anon", "authenticated";

REVOKE ALL ON SEQUENCE "public"."activity_id_seq" FROM "postgres";

GRANT SELECT, UPDATE, USAGE ON SEQUENCE "public"."activity_id_seq" TO "postgres";

GRANT SELECT, UPDATE, USAGE ON SEQUENCE "public"."activity_id_seq" TO "service_role";

GRANT SELECT, UPDATE, USAGE ON SEQUENCE "public"."desk_id_seq" TO "anon", "authenticated";

REVOKE ALL ON SEQUENCE "public"."desk_id_seq" FROM "postgres";

GRANT SELECT, UPDATE, USAGE ON SEQUENCE "public"."desk_id_seq" TO "postgres";

GRANT SELECT, UPDATE, USAGE ON SEQUENCE "public"."desk_id_seq" TO "service_role";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."activity" TO "anon", "authenticated";

REVOKE ALL ON TABLE "public"."activity" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."activity" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."activity" TO "service_role";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."app_meta" TO "anon", "authenticated";

REVOKE ALL ON TABLE "public"."app_meta" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."app_meta" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."app_meta" TO "service_role";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."app_users" TO "anon", "authenticated";

REVOKE ALL ON TABLE "public"."app_users" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."app_users" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."app_users" TO "service_role";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."desk" TO "anon", "authenticated";

REVOKE ALL ON TABLE "public"."desk" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."desk" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."desk" TO "service_role";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."equity" TO "anon", "authenticated";

REVOKE ALL ON TABLE "public"."equity" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."equity" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."equity" TO "service_role";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."kv" TO "anon", "authenticated";

REVOKE ALL ON TABLE "public"."kv" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."kv" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."kv" TO "service_role";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."locks" TO "anon", "authenticated";

REVOKE ALL ON TABLE "public"."locks" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."locks" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."locks" TO "service_role";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."reviews" TO "anon", "authenticated";

REVOKE ALL ON TABLE "public"."reviews" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."reviews" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."reviews" TO "service_role";
