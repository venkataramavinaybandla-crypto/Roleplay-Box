-- Role: Idempotent backend_config table for dynamic Colab gateway URL discovery.
-- Inputs: public.set_updated_at() trigger function from supabase/001_core.sql.
-- Output: public.backend_config table with read-only anon/authenticated RLS policy.
-- Threats: Unauthorized gateway_url overwrite by anon/authenticated users.
-- Stack: PostgreSQL RLS, Supabase

create table if not exists public.backend_config (
  key text primary key check (key in ('gateway_url')),
  value text not null check (char_length(value) <= 300),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_backend_config_updated_at on public.backend_config;
create trigger trg_backend_config_updated_at
  before update on public.backend_config
  for each row execute function public.set_updated_at();

alter table public.backend_config enable row level security;

revoke all on public.backend_config from anon, authenticated;
grant select on public.backend_config to anon, authenticated;

drop policy if exists backend_config_select_gateway_url on public.backend_config;
create policy backend_config_select_gateway_url on public.backend_config
  for select to anon, authenticated
  using (key = 'gateway_url');
