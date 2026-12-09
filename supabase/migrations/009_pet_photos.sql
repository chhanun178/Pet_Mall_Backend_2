-- Pet photos use the private customer-avatars bucket created by migration 008.
begin;
alter table public.customer_pets add column if not exists photo_key text;
commit;
