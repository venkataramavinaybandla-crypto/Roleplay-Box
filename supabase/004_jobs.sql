-- Role: Idempotent jobs table, indexes, RLS policies, claim_job RPC, and Realtime publication for v2/v3 async jobs.
-- Inputs: Supabase auth.users table, public schema, and supabase_realtime publication.
-- Output: public.jobs table, owner RLS policies, service_role-only claim_job(text[]) function, and Realtime registration.
-- Threats: Cross-user job insertion/reading, status tampering, worker double-claim, poisoned payload size.
-- Stack: PostgreSQL 15+, Supabase Auth, Supabase Realtime

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('tts', 'image')),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'canceled')),
  payload jsonb not null default '{}'::jsonb check (
    jsonb_typeof(payload) = 'object'
    and octet_length(payload::text) <= 32768
  ),
  result jsonb,
  error text check (error is null or char_length(error) <= 500),
  attempts int not null default 0 check (attempts >= 0),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create index if not exists idx_jobs_status_created on public.jobs (status, created_at);
create index if not exists idx_jobs_user_created on public.jobs (user_id, created_at desc);

alter table public.jobs enable row level security;

revoke all on public.jobs from anon, authenticated;
grant select, insert on public.jobs to authenticated;
grant update (status) on public.jobs to authenticated;

drop policy if exists jobs_select_own on public.jobs;
create policy jobs_select_own on public.jobs
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists jobs_insert_own on public.jobs;
create policy jobs_insert_own on public.jobs
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and status = 'queued'
    and attempts = 0
    and result is null
    and error is null
    and started_at is null
    and finished_at is null
  );

drop policy if exists jobs_cancel_own on public.jobs;
create policy jobs_cancel_own on public.jobs
  for update to authenticated
  using (user_id = (select auth.uid()) and status = 'queued')
  with check (user_id = (select auth.uid()) and status = 'canceled');

create or replace function public.claim_job(kinds text[])
returns setof public.jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with next_job as (
    select j.id
    from public.jobs j
    where j.status = 'queued'
      and kinds is not null
      and j.kind = any(kinds)
    order by j.created_at asc
    limit 1
    for update skip locked
  )
  update public.jobs j
  set status = 'running',
      started_at = now(),
      attempts = j.attempts + 1
  from next_job
  where j.id = next_job.id
  returning j.*;
end;
$$;

revoke all on function public.claim_job(text[]) from public, anon, authenticated;
grant execute on function public.claim_job(text[]) to service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1
       from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'jobs'
     ) then
    alter publication supabase_realtime add table public.jobs;
  end if;
end $$;
