-- Role: Idempotent Row Level Security policies for Roleplay Box core tables.
-- Inputs: Tables created by supabase/001_core.sql and auth.uid() JWT context.
-- Output: Enabled RLS and owner/public access policies across all 5 core tables.
-- Threats: Cross-user data leaks, unauthenticated writes, slow per-row auth.uid() evaluation.
-- Stack: PostgreSQL RLS, Supabase Auth

alter table public.profiles enable row level security;
alter table public.characters enable row level security;
alter table public.chats enable row level security;
alter table public.messages enable row level security;
alter table public.memories enable row level security;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = (select auth.uid()));

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

drop policy if exists characters_select_visible on public.characters;
create policy characters_select_visible on public.characters
  for select to anon, authenticated
  using (visibility = 'public' or owner_id = (select auth.uid()));

drop policy if exists characters_insert_own on public.characters;
create policy characters_insert_own on public.characters
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

drop policy if exists characters_update_own on public.characters;
create policy characters_update_own on public.characters
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

drop policy if exists characters_delete_own on public.characters;
create policy characters_delete_own on public.characters
  for delete to authenticated
  using (owner_id = (select auth.uid()));

drop policy if exists chats_select_own on public.chats;
create policy chats_select_own on public.chats
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists chats_insert_own on public.chats;
create policy chats_insert_own on public.chats
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and character_id is not null
    and exists (select 1 from public.characters c where c.id = character_id)
  );

drop policy if exists chats_update_own on public.chats;
create policy chats_update_own on public.chats
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists chats_delete_own on public.chats;
create policy chats_delete_own on public.chats
  for delete to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists messages_select_own on public.messages;
create policy messages_select_own on public.messages
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists messages_insert_own on public.messages;
create policy messages_insert_own on public.messages
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.chats c where c.id = chat_id and c.user_id = (select auth.uid()))
  );

drop policy if exists messages_update_own on public.messages;
create policy messages_update_own on public.messages
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists messages_delete_own on public.messages;
create policy messages_delete_own on public.messages
  for delete to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists memories_select_own on public.memories;
create policy memories_select_own on public.memories
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists memories_insert_own on public.memories;
create policy memories_insert_own on public.memories
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.chats c where c.id = chat_id and c.user_id = (select auth.uid()))
  );

drop policy if exists memories_update_own on public.memories;
create policy memories_update_own on public.memories
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists memories_delete_own on public.memories;
create policy memories_delete_own on public.memories
  for delete to authenticated
  using (user_id = (select auth.uid()));
