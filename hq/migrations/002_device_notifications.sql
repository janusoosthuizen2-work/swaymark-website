begin;

-- These tables are accessed only by the HQ Edge Function.
create table if not exists public.swaymark_push_keys (
  id boolean primary key default true check (id),
  public_key text not null,
  private_jwk jsonb not null
);
create table if not exists public.swaymark_push_tokens (
  audience text primary key,
  vapid_header text not null,
  expires_at bigint not null
);
create table if not exists public.swaymark_push_devices (
  endpoint text primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists swaymark_push_devices_owner_idx on public.swaymark_push_devices(owner_id);
alter table public.swaymark_push_tokens enable row level security;
alter table public.swaymark_push_keys enable row level security;
alter table public.swaymark_push_devices enable row level security;
revoke all on public.swaymark_push_keys, public.swaymark_push_devices, public.swaymark_push_tokens from public, anon, authenticated;
grant select, insert, update on public.swaymark_push_tokens to service_role;
grant select, insert on public.swaymark_push_keys to service_role;
grant select, insert, delete on public.swaymark_push_devices to service_role;
commit;
