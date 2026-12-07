-- Cart & Favorites (owner: Nairith). Run in Supabase Dashboard -> SQL Editor after 001-005.
--
-- Server-authoritative shopping data:
--   * cart_items / favorites store only product ids; prices, names, images and stock
--     are always read live from public.products, never trusted from the browser.
--   * (customer_id, product_id) primary keys make duplicates impossible.
--   * Deleting a product or a customer removes their cart/favorite rows (cascade).
-- Matches src/database/schema.ts. Safe to re-run.

begin;

create table if not exists public.coupons (
  code text primary key constraint coupons_code_check check (code ~ '^[A-Z0-9_-]{3,30}$'),
  description text not null default '',
  discount_type text not null,
  percent_off integer,
  amount_off_cents integer,
  min_subtotal_cents integer not null default 0 constraint coupons_min_subtotal_check check (min_subtotal_cents >= 0),
  max_discount_cents integer constraint coupons_max_discount_check check (max_discount_cents is null or max_discount_cents > 0),
  starts_at timestamptz,
  ends_at timestamptz,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint coupons_discount_check check (
    (discount_type = 'PERCENT' and percent_off between 1 and 100 and amount_off_cents is null)
    or (discount_type = 'FIXED' and amount_off_cents between 1 and 99999999 and percent_off is null)
  )
);

create table if not exists public.customer_carts (
  user_id uuid primary key references public.customer_profiles (user_id) on delete cascade,
  coupon_code text references public.coupons (code) on delete set null on update cascade,
  fulfillment text not null default 'courier' constraint customer_carts_fulfillment_check check (fulfillment in ('courier', 'pickup')),
  notes text not null default '' constraint customer_carts_notes_check check (char_length(notes) <= 300),
  updated_at timestamptz not null default now()
);

create table if not exists public.cart_items (
  customer_id uuid not null references public.customer_profiles (user_id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  quantity integer not null constraint cart_items_quantity_check check (quantity between 1 and 10),
  saved_for_later boolean not null default false,
  pet_id text not null default 'unassigned' constraint cart_items_pet_id_check check (char_length(pet_id) between 1 and 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (customer_id, product_id)
);
create index if not exists idx_cart_items_product on public.cart_items (product_id);

create table if not exists public.favorites (
  customer_id uuid not null references public.customer_profiles (user_id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (customer_id, product_id)
);
create index if not exists idx_favorites_customer_created on public.favorites (customer_id, created_at desc);
create index if not exists idx_favorites_product on public.favorites (product_id);

-- Launch coupons (same codes the Cart UI advertised). Edit/disable here, not in the frontend.
insert into public.coupons (code, description, discount_type, percent_off, amount_off_cents)
values
  ('PETLOVE10', '10% off pet care', 'PERCENT', 10, null),
  ('WELCOME5', '$5 welcome credit', 'FIXED', null, 500)
on conflict (code) do nothing;

-- Private shopping data is only reachable through the NestJS API (same policy as 003/004/005).
alter table public.coupons enable row level security;
alter table public.customer_carts enable row level security;
alter table public.cart_items enable row level security;
alter table public.favorites enable row level security;
revoke all on public.coupons from anon, authenticated;
revoke all on public.customer_carts from anon, authenticated;
revoke all on public.cart_items from anon, authenticated;
revoke all on public.favorites from anon, authenticated;

commit;
