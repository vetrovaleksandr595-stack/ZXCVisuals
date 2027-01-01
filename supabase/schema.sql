create extension if not exists pgcrypto;

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  tariff text not null check (tariff in ('30', '90', 'forever')),
  amount integer not null check (amount > 0), -- smallest currency unit: kopiykas for UAH
  currency text not null check (currency = 'UAH'),
  email text not null,
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'failed', 'failure', 'expired', 'reversed')),
  generated_key text unique,
  payment_provider text not null default 'wayforpay',
  provider_invoice_id text unique,
  payment_url text,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  constraint orders_paid_key_check check ((status <> 'paid') or generated_key is not null)
);

create index if not exists orders_created_at_idx on public.orders (created_at desc);
create index if not exists orders_email_idx on public.orders (email);

create table if not exists public.keys (
  id bigint generated always as identity primary key,
  order_id uuid not null unique references public.orders(id) on delete restrict,
  tariff text not null check (tariff in ('30', '90', 'forever')),
  email text not null,
  key_value text not null unique,
  created_at timestamptz not null default now()
);

alter table public.orders enable row level security;
alter table public.keys enable row level security;
revoke all on public.orders, public.keys from anon, authenticated;

create or replace function public.complete_paid_order(
  p_order_id uuid,
  p_invoice_id text,
  p_generated_key text
)
returns table(order_id uuid, status text, generated_key text)
language plpgsql
security definer
set search_path = public
as $$
declare
  current_order public.orders%rowtype;
begin
  select * into current_order
  from public.orders
  where id = p_order_id
  for update;

  if not found or current_order.provider_invoice_id is distinct from p_invoice_id then
    return;
  end if;

  if current_order.status = 'paid' then
    return query select current_order.id, current_order.status, current_order.generated_key;
    return;
  end if;

  insert into public.keys (order_id, tariff, email, key_value)
  values (current_order.id, current_order.tariff, current_order.email, p_generated_key);

  update public.orders
  set status = 'paid', generated_key = p_generated_key, paid_at = now()
  where id = current_order.id;

  return query select current_order.id, 'paid'::text, p_generated_key;
end;
$$;

revoke all on function public.complete_paid_order(uuid, text, text) from public, anon, authenticated;
grant execute on function public.complete_paid_order(uuid, text, text) to service_role;
grant all on table public.orders, public.keys to service_role;
grant usage, select on sequence public.keys_id_seq to service_role;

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
