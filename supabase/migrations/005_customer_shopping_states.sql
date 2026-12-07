begin;
create table if not exists public.customer_shopping_states (
  user_id uuid primary key references public.customer_profiles(user_id) on delete cascade,
  revision integer not null check (revision > 0),
  data jsonb not null
);
alter table public.customer_shopping_states enable row level security;
revoke all on public.customer_shopping_states from anon, authenticated;
commit;
