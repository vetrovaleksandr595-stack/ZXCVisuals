-- ZXCVisuals: полная схема базы.
-- Запускать целиком в Supabase -> SQL Editor. Скрипт можно выполнять повторно:
-- он создаёт недостающее, обновляет старую схему и не удаляет данные.

begin;

-- Старая таблица keys (с колонками key/plan) сохраняется под именем keys_legacy.
do $$
begin
  if to_regclass('public.keys') is not null and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'keys' and column_name = 'key_value'
  ) then
    alter table public.keys rename to keys_legacy;
  end if;
end $$;

-- ---------- Пользователи (пароли хранит Supabase Auth) ----------
create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  role text not null default 'user' check (role in ('admin', 'user')),
  license_key text unique,
  tariff text check (tariff in ('30', '90', 'forever')),
  expires_at timestamptz,
  created_at timestamptz not null default now()
);
-- email_verified: владение почтой доказано. Только таким аккаунтам чужие
-- гостевые заказы привязываются по совпадению Email.
alter table public.users add column if not exists email_verified boolean not null default false;
alter table public.users add column if not exists session_version integer not null default 1;

-- ---------- Заказы ----------
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  tariff text not null check (tariff in ('30', '90', 'forever')),
  amount integer not null check (amount > 0), -- копейки UAH: сумма, которую списывает WayForPay
  currency text not null check (currency = 'UAH'),
  email text,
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
alter table public.orders alter column payment_provider set default 'wayforpay';
alter table public.orders alter column email drop not null;
alter table public.orders add column if not exists contact text;
alter table public.orders add column if not exists user_id uuid references public.users(id) on delete set null;
alter table public.orders add column if not exists display_currency text not null default 'UAH';
alter table public.orders add column if not exists display_amount integer;

create index if not exists orders_created_at_idx on public.orders (created_at desc);
create index if not exists orders_email_idx on public.orders (email);
create index if not exists orders_user_idx on public.orders (user_id);

-- ---------- Ключи ----------
create table if not exists public.keys (
  id bigint generated always as identity primary key,
  order_id uuid unique references public.orders(id) on delete restrict,
  tariff text not null check (tariff in ('30', '90', 'forever')),
  email text,
  key_value text not null unique,
  created_at timestamptz not null default now()
);
alter table public.keys alter column order_id drop not null;
alter table public.keys alter column email drop not null;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'keys' and column_name = 'expires_at'
  ) then
    alter table public.keys add column expires_at timestamptz;
    update public.keys set expires_at = created_at + make_interval(days => tariff::int)
    where tariff in ('30', '90');
  end if;
end $$;
alter table public.keys add column if not exists user_id uuid references public.users(id) on delete set null;
alter table public.keys add column if not exists status text not null default 'active'
  check (status in ('active', 'revoked'));
alter table public.keys add column if not exists source text not null default 'payment';
alter table public.keys add column if not exists hwid text;
alter table public.keys add column if not exists hwid_bound_at timestamptz;
alter table public.keys add column if not exists hwid_reset_at timestamptz;

create index if not exists keys_user_idx on public.keys (user_id);
create index if not exists keys_email_idx on public.keys (email);

-- Ключи, выданные прежней админкой, жили только в users.license_key.
-- Те аккаунты создавал администратор, поэтому их почта считается подтверждённой.
update public.users u set email_verified = true
where u.license_key is not null
  and not exists (select 1 from public.keys k where k.key_value = u.license_key);
insert into public.keys (tariff, email, key_value, created_at, expires_at, user_id, source)
select u.tariff, u.email, u.license_key, u.created_at, u.expires_at, u.id, 'admin'
from public.users u
where u.license_key is not null and u.tariff is not null
on conflict (key_value) do nothing;

-- ---------- Ограничение частоты попыток ----------
create table if not exists public.rate_limits (
  key text primary key,
  hits integer not null,
  window_start timestamptz not null
);

-- ---------- Функции ----------
create or replace function public.rate_hit(p_key text, p_limit integer, p_window_seconds integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare current_hits integer;
begin
  delete from public.rate_limits where window_start < now() - interval '1 day';
  insert into public.rate_limits as r (key, hits, window_start) values (p_key, 1, now())
  on conflict (key) do update set
    hits = case when r.window_start < now() - make_interval(secs => p_window_seconds) then 1 else r.hits + 1 end,
    window_start = case when r.window_start < now() - make_interval(secs => p_window_seconds) then now() else r.window_start end
  returning hits into current_hits;
  return current_hits <= p_limit;
end $$;

drop function if exists public.complete_paid_order(uuid, text, text);
create function public.complete_paid_order(p_order_id uuid, p_invoice_id text, p_generated_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  o public.orders%rowtype;
  owner_id uuid;
begin
  select * into o from public.orders where id = p_order_id for update;
  if not found or o.provider_invoice_id is distinct from p_invoice_id then
    return jsonb_build_object('status', 'not_found');
  end if;
  -- Повторный вебхук не выдаёт второй ключ, а возвращённый платёж не оживает.
  if o.status in ('paid', 'reversed') then
    return jsonb_build_object('status', o.status, 'key', o.generated_key, 'newly_paid', false);
  end if;

  owner_id := o.user_id;
  if owner_id is null and o.email is not null then
    select id into owner_id from public.users where email = o.email and email_verified;
  end if;

  insert into public.keys (order_id, tariff, email, key_value, user_id, source, expires_at)
  values (o.id, o.tariff, o.email, p_generated_key, owner_id, 'payment',
    case when o.tariff = 'forever' then null else now() + make_interval(days => o.tariff::int) end);

  update public.orders
  set status = 'paid', generated_key = p_generated_key, paid_at = now(), user_id = owner_id
  where id = o.id;

  return jsonb_build_object('status', 'paid', 'key', p_generated_key, 'newly_paid', true);
end $$;

-- Возврат денег: заказ помечается reversed, ключ отзывается.
create or replace function public.reverse_order(p_order_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.orders set status = 'reversed' where id = p_order_id;
  update public.keys set status = 'revoked' where order_id = p_order_id;
end $$;

-- Привязка гостевых заказов к аккаунту с подтверждённой почтой.
create or replace function public.attach_by_email(p_user_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare mail text;
begin
  select email into mail from public.users where id = p_user_id and email_verified;
  if mail is null then return; end if;
  update public.orders set user_id = p_user_id where email = mail and user_id is null;
  update public.keys set user_id = p_user_id where email = mail and user_id is null;
end $$;

-- Привязка по самому ключу или по секретному номеру заказа.
create or replace function public.claim_key(p_user_id uuid, p_key text, p_order_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare k public.keys%rowtype;
begin
  select * into k from public.keys
  where (p_key is not null and key_value = p_key) or (p_order_id is not null and order_id = p_order_id)
  limit 1 for update;
  if not found then return 'not_found'; end if;
  if k.user_id = p_user_id then return 'ok'; end if;
  if k.user_id is not null then return 'taken'; end if;
  update public.keys set user_id = p_user_id where id = k.id;
  update public.orders set user_id = p_user_id where id = k.order_id;
  return 'ok';
end $$;

-- Сброс ПК игроком: не чаще одного раза в 7 дней на ключ.
create or replace function public.reset_key_hwid(p_key_id bigint, p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare k public.keys%rowtype;
begin
  select * into k from public.keys where id = p_key_id and user_id = p_user_id for update;
  if not found then return jsonb_build_object('result', 'not_found'); end if;
  if k.status <> 'active' then return jsonb_build_object('result', 'revoked'); end if;
  if k.hwid is null then return jsonb_build_object('result', 'not_bound'); end if;
  if k.hwid_reset_at > now() - interval '7 days' then
    return jsonb_build_object('result', 'too_early', 'next_reset_at', k.hwid_reset_at + interval '7 days');
  end if;
  update public.keys set hwid = null, hwid_bound_at = null, hwid_reset_at = now() where id = k.id;
  return jsonb_build_object('result', 'ok');
end $$;

-- Проверка ключа лаунчером. Первый запуск привязывает ключ к ПК.
create or replace function public.activate_license(p_key text, p_hwid text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare k public.keys%rowtype;
begin
  select * into k from public.keys where key_value = p_key for update;
  if not found then return jsonb_build_object('result', 'not_found'); end if;
  if k.status <> 'active' then return jsonb_build_object('result', 'revoked'); end if;
  if k.expires_at <= now() then return jsonb_build_object('result', 'expired'); end if;
  if k.hwid is null then
    update public.keys set hwid = p_hwid, hwid_bound_at = now() where id = k.id;
  elsif k.hwid <> p_hwid then
    return jsonb_build_object('result', 'other_pc');
  end if;
  return jsonb_build_object('result', 'ok', 'tariff', k.tariff, 'expires_at', k.expires_at);
end $$;

create or replace function public.admin_update_key(p_key_id bigint, p_action text, p_days integer)
returns text language plpgsql security definer set search_path = public as $$
declare k public.keys%rowtype;
begin
  select * into k from public.keys where id = p_key_id for update;
  if not found then return 'not_found'; end if;
  if p_action = 'revoke' then
    update public.keys set status = 'revoked' where id = k.id;
  elsif p_action = 'restore' then
    update public.keys set status = 'active' where id = k.id;
  elsif p_action = 'reset_hwid' then
    update public.keys set hwid = null, hwid_bound_at = null where id = k.id;
  elsif p_action = 'extend' then
    if k.expires_at is null then return 'lifetime'; end if;
    update public.keys set expires_at = greatest(k.expires_at, now()) + make_interval(days => p_days) where id = k.id;
  else
    return 'bad_action';
  end if;
  return 'ok';
end $$;

create or replace function public.admin_search(p_query text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) from (
    select k.id, k.key_value, k.tariff, k.status, k.source, k.created_at, k.expires_at,
      k.hwid, k.hwid_reset_at, k.order_id, coalesce(u.email, k.email, o.contact) as owner,
      u.id is not null as has_account
    from public.keys k
    left join public.users u on u.id = k.user_id
    left join public.orders o on o.id = k.order_id
    where position(lower(p_query) in lower(k.key_value)) > 0
      or position(lower(p_query) in lower(coalesce(u.email, ''))) > 0
      or position(lower(p_query) in lower(coalesce(k.email, ''))) > 0
      or position(lower(p_query) in lower(coalesce(o.contact, ''))) > 0
    order by k.created_at desc limit 50
  ) r
$$;

create or replace function public.admin_stats()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'revenue', (select coalesce(sum(amount), 0) from public.orders where status = 'paid'),
    'revenue_30d', (select coalesce(sum(amount), 0) from public.orders where status = 'paid' and paid_at > now() - interval '30 days'),
    'paid_orders', (select count(*) from public.orders where status = 'paid'),
    'users_total', (select count(*) from public.users),
    'users_active', (select count(distinct user_id) from public.keys
      where user_id is not null and status = 'active' and (expires_at is null or expires_at > now())),
    'keys_active', (select count(*) from public.keys
      where status = 'active' and (expires_at is null or expires_at > now())),
    'recent', (select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) from (
      select id, tariff, amount, display_currency, display_amount, status,
        coalesce(email, contact) as buyer, created_at, paid_at
      from public.orders order by created_at desc limit 20
    ) r)
  )
$$;

-- ---------- Права: доступ только у серверного ключа ----------
alter table public.users enable row level security;
alter table public.orders enable row level security;
alter table public.keys enable row level security;
alter table public.rate_limits enable row level security;
revoke all on public.users, public.orders, public.keys, public.rate_limits from anon, authenticated;
grant all on public.users, public.orders, public.keys, public.rate_limits to service_role;
grant usage, select on all sequences in schema public to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'rate_hit(text, integer, integer)', 'complete_paid_order(uuid, text, text)', 'reverse_order(uuid)',
    'attach_by_email(uuid)', 'claim_key(uuid, text, uuid)', 'reset_key_hwid(bigint, uuid)',
    'activate_license(text, text)', 'admin_update_key(bigint, text, integer)',
    'admin_search(text)', 'admin_stats()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';
