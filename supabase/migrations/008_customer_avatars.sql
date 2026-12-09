-- Apply after 007. The backend uses the Storage service role to read this private bucket.
begin;

create table if not exists public.customer_avatars (
  customer_id uuid primary key references public.customer_profiles(user_id) on delete cascade,
  object_key text not null
);
alter table public.customer_avatars enable row level security;
revoke all on public.customer_avatars from anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('customer-avatars', 'customer-avatars', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

commit;
