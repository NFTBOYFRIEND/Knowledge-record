-- AI worker command channel. Only the server-side dashboard API and the local service-role worker may access these tables.
create table if not exists public.ai_worker_heartbeats (
  worker_id text primary key,
  hostname text not null,
  process_id integer,
  status text not null default 'idle'
    check (status in ('idle','running','paused','stopping','offline','error')),
  active_command_id uuid,
  active_action text,
  active_started_at timestamptz,
  last_seen_at timestamptz not null default now(),
  details jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_worker_commands (
  id uuid primary key default gen_random_uuid(),
  worker_id text not null,
  action text not null
    check (action in ('start_sub_mapping','start_qwen','start_both','pause','resume','stop')),
  args jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending','claimed','completed','failed','cancelled')),
  requested_at timestamptz not null default now(),
  claimed_at timestamptz,
  completed_at timestamptz,
  result jsonb,
  error text
);

create index if not exists ai_worker_commands_pending_idx
  on public.ai_worker_commands (worker_id, requested_at)
  where status = 'pending';

create index if not exists ai_worker_commands_history_idx
  on public.ai_worker_commands (worker_id, requested_at desc);

alter table public.ai_worker_heartbeats enable row level security;
alter table public.ai_worker_commands enable row level security;

revoke all on public.ai_worker_heartbeats from anon, authenticated;
revoke all on public.ai_worker_commands from anon, authenticated;
grant select, insert, update, delete on public.ai_worker_heartbeats to service_role;
grant select, insert, update, delete on public.ai_worker_commands to service_role;
