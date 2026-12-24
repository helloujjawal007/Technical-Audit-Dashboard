-- Subscription, Team Management (max 5 active users per Admin), Login Keys,
-- Guest Migration, Payments, and Version Management Schema for Supabase Postgres

create table if not exists public.platform_pricing (
  id text primary key default 'default',
  in_user_price integer not null default 99,
  in_admin_price integer not null default 299,
  us_user_price integer not null default 5,
  us_admin_price integer not null default 19,
  guest_credits integer not null default 5,
  free_daily_credits integer not null default 15,
  user_daily_credits integer not null default 50,
  admin_daily_credits integer not null default 200,
  super_admin_daily_credits integer not null default 450,
  max_admin_team_users integer not null default 5,
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.platform_accounts (
  id text primary key,
  supabase_user_id uuid unique,
  email text not null unique,
  full_name text not null default '',
  role text not null check (role in ('user', 'admin', 'super_admin')) default 'user',
  login_key_hash text not null unique,
  login_key_prefix text not null,
  login_key_updated_at timestamptz not null default now(),
  system_ip text,
  network_ip text,
  country text not null default 'US',
  admin_id text references public.platform_accounts(id) on delete set null,
  status text not null check (status in ('active', 'inactive', 'suspended')) default 'active',
  plan_id text not null check (plan_id in ('free', 'user', 'admin')) default 'free',
  currency text not null check (currency in ('INR', 'USD')) default 'USD',
  amount_monthly numeric not null default 0,
  subscription_status text not null check (subscription_status in ('free', 'active', 'expired', 'cancelled')) default 'free',
  subscription_started_at timestamptz,
  renewal_date timestamptz,
  expires_at timestamptz,
  payment_provider text not null default 'none',
  external_subscription_id text,
  credits_used_today integer not null default 0,
  credits_day_key text not null default to_char(now() at time zone 'UTC', 'YYYY-MM-DD'),
  bonus_credits integer not null default 0,
  last_login_at timestamptz,
  last_login_ip text,
  created_at timestamptz not null default now()
);

create index if not exists idx_platform_accounts_admin_id on public.platform_accounts(admin_id);
create index if not exists idx_platform_accounts_role on public.platform_accounts(role);

-- Database-level enforcement: an Admin subscription can have at most 5 active team users
create or replace function public.enforce_admin_team_limit()
returns trigger
language plpgsql
as $$
declare
  active_count integer;
begin
  if new.admin_id is not null and new.status = 'active' then
    select count(*) into active_count
    from public.platform_accounts
    where admin_id = new.admin_id
      and status = 'active'
      and id <> coalesce(new.id, '');

    if active_count >= 5 then
      raise exception 'Admin team limit reached: maximum 5 active users allowed per Admin subscription.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_enforce_admin_team_limit on public.platform_accounts;
create trigger trg_enforce_admin_team_limit
before insert or update of admin_id, status on public.platform_accounts
for each row execute function public.enforce_admin_team_limit();

create table if not exists public.platform_guests (
  id text primary key,
  device_id text not null,
  network_ip text,
  country text not null default 'US',
  credits_remaining integer not null default 5,
  credits_used integer not null default 0,
  migrated_to_user_id text references public.platform_accounts(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.platform_usage_history (
  id bigserial primary key,
  account_id text references public.platform_accounts(id) on delete cascade,
  guest_id text references public.platform_guests(id) on delete cascade,
  action text not null,
  credits integer not null default 1,
  ip_address text,
  created_at timestamptz not null default now()
);

create table if not exists public.platform_payments (
  id text primary key,
  account_id text not null references public.platform_accounts(id) on delete cascade,
  plan_id text not null check (plan_id in ('user', 'admin')),
  currency text not null check (currency in ('INR', 'USD')),
  amount numeric not null,
  provider text not null check (provider in ('stripe', 'razorpay', 'upi_manual', 'admin_grant')),
  status text not null check (status in ('pending', 'pending_verification', 'succeeded', 'failed', 'refunded')),
  external_order_id text,
  external_payment_id text,
  upi_reference text,
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  verified_at timestamptz
);

create table if not exists public.platform_versions (
  version text primary key,
  release_date timestamptz not null default now(),
  release_notes text not null,
  updated_by text,
  is_current boolean not null default false
);
