-- Role: Rollback-safe SQL verification script for RLS isolation and anon grants.
-- Inputs: Core schema and policies from 001_core.sql and 002_policies.sql.
-- Output: Raises exception on policy failure or emits notice 'RLS CHECK PASSED' before rollback.
-- Threats: Silent policy bypasses, missing rollback leaving test rows in auth.users.
-- Stack: PostgreSQL PL/pgSQL, Supabase Auth

begin;

do $$
declare
  u1 uuid := gen_random_uuid();
  u2 uuid := gen_random_uuid();
  priv_id uuid;
  pub_id uuid;
  chat1_id uuid;
  cnt int;
  affected int;
begin
  insert into auth.users (id, email) values (u1, 'rls1@example.test'), (u2, 'rls2@example.test');

  perform set_config('request.jwt.claims', json_build_object('sub', u1::text, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  insert into public.characters (name, visibility) values ('Private One', 'private') returning id into priv_id;
  insert into public.characters (name, visibility) values ('Public One', 'public') returning id into pub_id;
  insert into public.chats (character_id, title) values (pub_id, 'U1 Chat') returning id into chat1_id;
  insert into public.messages (chat_id, role, content) values (chat1_id, 'user', 'Hello');
  insert into public.memories (chat_id, text) values (chat1_id, 'Remember me');

  perform set_config('request.jwt.claims', json_build_object('sub', u2::text, 'role', 'authenticated')::text, true);

  select count(*) into cnt from public.chats where id = chat1_id;
  if cnt <> 0 then raise exception 'User 2 saw User 1 chat'; end if;

  select count(*) into cnt from public.messages where chat_id = chat1_id;
  if cnt <> 0 then raise exception 'User 2 saw User 1 messages'; end if;

  select count(*) into cnt from public.memories where chat_id = chat1_id;
  if cnt <> 0 then raise exception 'User 2 saw User 1 memories'; end if;

  select count(*) into cnt from public.characters where id = priv_id;
  if cnt <> 0 then raise exception 'User 2 saw User 1 private card'; end if;

  select count(*) into cnt from public.characters where id = pub_id;
  if cnt <> 1 then raise exception 'User 2 did not see public card'; end if;

  begin
    insert into public.chats (character_id) values (priv_id);
    raise exception 'User 2 created chat on private card';
  exception when insufficient_privilege then null;
  end;

  begin
    insert into public.messages (chat_id, role, content) values (chat1_id, 'user', 'Intrude');
    raise exception 'User 2 inserted message into User 1 chat';
  exception when insufficient_privilege then null;
  end;

  update public.characters set name = 'Hacked' where id = pub_id;
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'User 2 updated User 1 card'; end if;

  delete from public.characters where id = pub_id;
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'User 2 deleted User 1 card'; end if;

  perform set_config('request.jwt.claims', '', true);
  execute 'set local role anon';

  select count(*) into cnt from public.characters where id = pub_id;
  if cnt <> 1 then raise exception 'Anon did not see public card'; end if;

  select count(*) into cnt from public.characters where id = priv_id;
  if cnt <> 0 then raise exception 'Anon saw private card'; end if;

  begin
    perform count(*) from public.chats;
    raise exception 'Anon accessed chats';
  exception when insufficient_privilege then null;
  end;

  begin
    perform count(*) from public.messages;
    raise exception 'Anon accessed messages';
  exception when insufficient_privilege then null;
  end;

  begin
    perform count(*) from public.memories;
    raise exception 'Anon accessed memories';
  exception when insufficient_privilege then null;
  end;

  begin
    perform count(*) from public.profiles;
    raise exception 'Anon accessed profiles';
  exception when insufficient_privilege then null;
  end;

  raise notice 'RLS CHECK PASSED';
end $$;

rollback;
