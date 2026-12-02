-- Role: Idempotent core Postgres schema, triggers, indexes, and explicit grants for Roleplay Box.
-- Inputs: Supabase auth.users table and Postgres built-ins.
-- Output: profiles, characters, chats, messages, memories tables with triggers and indexes.
-- Threats: Missing search_path on security definer, permissive anon grants, orphaned child rows.
-- Stack: PostgreSQL 15+, Supabase Auth

create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Player' check (char_length(display_name) between 1 and 60),
  created_at timestamptz not null default now()
);

create table if not exists public.characters (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  tagline text not null default '' check (char_length(tagline) <= 120),
  avatar_path text not null default '' check (char_length(avatar_path) <= 200),
  persona text not null default '' check (char_length(persona) <= 4000),
  scenario text not null default '' check (char_length(scenario) <= 2000),
  greeting text not null default '' check (char_length(greeting) <= 1000),
  example_dialogue text not null default '' check (char_length(example_dialogue) <= 3000),
  tags text[] not null default '{}' check (coalesce(cardinality(tags), 0) <= 8),
  visibility text not null default 'private' check (visibility in ('private', 'public')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  character_id uuid references public.characters(id) on delete set null,
  title text not null default 'New chat' check (char_length(title) between 1 and 120),
  summary text not null default '' check (char_length(summary) <= 4000),
  summary_upto_message_id uuid null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.chats(id) on delete cascade,
  user_id uuid not null default auth.uid(),
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) between 1 and 20000),
  seq bigint generated always as identity,
  created_at timestamptz not null default now()
);

create table if not exists public.memories (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.chats(id) on delete cascade,
  user_id uuid not null default auth.uid(),
  text text not null check (char_length(text) between 1 and 2000),
  created_at timestamptz not null default now()
);

drop trigger if exists trg_characters_updated_at on public.characters;
create trigger trg_characters_updated_at
  before update on public.characters
  for each row execute function public.set_updated_at();

drop trigger if exists trg_chats_updated_at on public.chats;
create trigger trg_chats_updated_at
  before update on public.chats
  for each row execute function public.set_updated_at();

create or replace function public.bump_chat_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.chats set updated_at = now() where id = new.chat_id;
  return new;
end;
$$;

drop trigger if exists trg_messages_bump_chat on public.messages;
create trigger trg_messages_bump_chat
  after insert on public.messages
  for each row execute function public.bump_chat_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    left(
      coalesce(
        nullif(trim(new.raw_user_meta_data->>'display_name'), ''),
        nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
        'Player'
      ),
      60
    )
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create index if not exists idx_characters_owner_id on public.characters (owner_id);
create index if not exists idx_characters_public_created on public.characters (created_at desc) where visibility = 'public';
create index if not exists idx_chats_user_updated on public.chats (user_id, updated_at desc);
create index if not exists idx_chats_character_id on public.chats (character_id);
create index if not exists idx_messages_chat_seq on public.messages (chat_id, seq);
create index if not exists idx_memories_chat_id on public.memories (chat_id);

revoke all on public.profiles, public.characters, public.chats, public.messages, public.memories from anon, authenticated;
grant select, insert, update, delete on public.profiles, public.characters, public.chats, public.messages, public.memories to authenticated;
grant select on public.characters to anon;
