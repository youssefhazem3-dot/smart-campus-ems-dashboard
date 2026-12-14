-- Smart Campus Energy Management System (Lab B-204)
-- Append-only Supabase Postgres Schema with Row-Level Security

create table if not exists public.audit_logs (
  id bigint generated always as identity primary key,
  ts timestamptz not null default now(),
  lab_id text not null default 'Lab B-204',
  subsystem text not null,
  target_actuator text not null,
  command_value text not null,
  reason text not null,
  outcome text not null default 'EXECUTED',
  actor text not null default 'EdgeController'
);

create index if not exists idx_audit_logs_ts_desc on public.audit_logs (ts desc);

create table if not exists public.telemetry_snapshots (
  id bigint generated always as identity primary key,
  ts timestamptz not null default now(),
  lab_id text not null default 'Lab B-204',
  power_kw double precision not null,
  projected_15m_kw double precision not null,
  voltage_v double precision not null,
  current_a double precision not null,
  power_factor double precision not null,
  student_count integer not null,
  indoor_temp_c double precision not null,
  lux double precision not null,
  hvac_mode text not null,
  hvac_setpoint_c double precision not null,
  scenario_id text not null,
  frames_saved_to_disk integer not null default 0 check (frames_saved_to_disk = 0)
);

create index if not exists idx_telemetry_snapshots_ts_desc on public.telemetry_snapshots (ts desc);

create table if not exists public.manual_overrides (
  id bigint generated always as identity primary key,
  ts timestamptz not null default now(),
  lab_id text not null default 'Lab B-204',
  username text not null,
  role text not null,
  setpoint_c integer not null check (setpoint_c between 18 and 26),
  action text not null check (action in ('APPLIED', 'CANCELLED')),
  expires_at timestamptz
);

create index if not exists idx_manual_overrides_ts_desc on public.manual_overrides (ts desc);

grant usage on schema public to anon, authenticated;
grant select, insert on public.audit_logs to anon, authenticated;
grant select, insert on public.telemetry_snapshots to anon, authenticated;
grant select, insert on public.manual_overrides to anon, authenticated;

alter table public.audit_logs enable row level security;
alter table public.telemetry_snapshots enable row level security;
alter table public.manual_overrides enable row level security;

create policy "Public demo read audit_logs"
  on public.audit_logs for select
  to anon, authenticated
  using (lab_id = 'Lab B-204');

create policy "Public demo read telemetry_snapshots"
  on public.telemetry_snapshots for select
  to anon, authenticated
  using (lab_id = 'Lab B-204');

create policy "Public demo read manual_overrides"
  on public.manual_overrides for select
  to anon, authenticated
  using (lab_id = 'Lab B-204');

create policy "Append demo audit_logs"
  on public.audit_logs for insert
  to anon, authenticated
  with check (
    lab_id = 'Lab B-204'
    and length(trim(subsystem)) > 0
    and length(trim(command_value)) > 0
  );

create policy "Append demo telemetry_snapshots"
  on public.telemetry_snapshots for insert
  to anon, authenticated
  with check (
    lab_id = 'Lab B-204'
    and frames_saved_to_disk = 0
    and power_kw >= 0
    and student_count between 0 and 30
  );

create policy "Append demo manual_overrides"
  on public.manual_overrides for insert
  to anon, authenticated
  with check (
    lab_id = 'Lab B-204'
    and setpoint_c between 18 and 26
    and action in ('APPLIED', 'CANCELLED')
  );
