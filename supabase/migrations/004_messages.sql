-- Customer <-> Vendor web messaging.
-- One conversation per (customer, vendor) pair; product_id records the listing
-- the customer most recently asked about.

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customer_profiles (user_id) on delete cascade,
  vendor_id uuid not null references public.vendor_profiles (user_id) on delete cascade,
  product_id uuid references public.products (id) on delete set null,
  customer_last_read_at timestamptz,
  vendor_last_read_at timestamptz,
  last_message_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create unique index if not exists uq_conversations_customer_vendor
  on public.conversations (customer_id, vendor_id);
create index if not exists idx_conversations_customer_recent
  on public.conversations (customer_id, last_message_at desc);
create index if not exists idx_conversations_vendor_recent
  on public.conversations (vendor_id, last_message_at desc);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  sender_id uuid not null references public.users (id) on delete cascade,
  body text not null constraint messages_body_length_check check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);

create index if not exists idx_messages_conversation_created
  on public.messages (conversation_id, created_at);

-- Private messages are only reachable through the NestJS API.
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
revoke all on public.conversations from anon, authenticated;
revoke all on public.messages from anon, authenticated;
