-- Apply after 001-006 using the team's Supabase SQL migration workflow.
begin;

create table if not exists public.customer_pets (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customer_profiles(user_id) on delete cascade,
  name text not null,
  species text not null,
  breed text not null default '',
  birth_date date,
  created_at timestamptz not null default now()
);
create index if not exists idx_customer_pets_owner on public.customer_pets (customer_id, created_at);

create table if not exists public.customer_addresses (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customer_profiles(user_id) on delete cascade,
  label text not null,
  recipient text not null,
  line_1 text not null,
  line_2 text not null default '',
  city text not null,
  region text not null default '',
  postal_code text not null default '',
  country text not null,
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_customer_addresses_owner on public.customer_addresses (customer_id, created_at);
create unique index if not exists uq_customer_addresses_default
  on public.customer_addresses (customer_id) where is_default;

-- Customer-visible order snapshots for a future checkout/order source. Totals are USD cents.
create table if not exists public.customer_orders (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customer_profiles(user_id) on delete cascade,
  order_number text not null unique,
  status text not null constraint customer_orders_status_check
    check (status in ('pending', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded')),
  total_cents integer not null constraint customer_orders_total_check check (total_cents >= 0),
  items jsonb not null default '[]'::jsonb constraint customer_orders_items_check check (jsonb_typeof(items) = 'array'),
  placed_at timestamptz not null default now()
);
create index if not exists idx_customer_orders_recent on public.customer_orders (customer_id, placed_at desc, id desc);

alter table public.customer_pets enable row level security;
alter table public.customer_addresses enable row level security;
alter table public.customer_orders enable row level security;
revoke all on public.customer_pets, public.customer_addresses, public.customer_orders from anon, authenticated;

commit;
