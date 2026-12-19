create table if not exists public.berlinbet_shared_state (
  id integer primary key check (id = 1),
  state jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.berlinbet_shared_state enable row level security;
revoke all on table public.berlinbet_shared_state from anon, authenticated;
grant all on table public.berlinbet_shared_state to service_role;
