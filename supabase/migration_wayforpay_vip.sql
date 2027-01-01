-- Run once in the Supabase SQL Editor after schema.sql.
alter table public.orders alter column payment_provider set default 'wayforpay';

create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  role text not null default 'user' check (role in ('admin', 'user')),
  license_key text unique,
  tariff text check (tariff in ('30', '90', 'forever')),
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.users enable row level security;
revoke all on public.users from anon, authenticated;
grant all on public.users to service_role;
