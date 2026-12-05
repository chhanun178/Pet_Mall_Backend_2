-- Security hardening: lock the auth tables away from Supabase's public Data API.
--
-- Supabase exposes every table in the `public` schema through PostgREST to anyone
-- holding the project's anon (publishable) key. Without RLS, that included
-- users.password_hash, refresh session hashes and OTP hashes.
-- The NestJS backend connects as the `postgres` role (bypasses RLS), so enabling
-- RLS with no policies blocks the Data API without affecting the API server.

alter table public.users enable row level security;
alter table public.customer_profiles enable row level security;
alter table public.vendor_profiles enable row level security;
alter table public.refresh_sessions enable row level security;
alter table public.email_otp_codes enable row level security;

revoke all on public.users from anon, authenticated;
revoke all on public.customer_profiles from anon, authenticated;
revoke all on public.vendor_profiles from anon, authenticated;
revoke all on public.refresh_sessions from anon, authenticated;
revoke all on public.email_otp_codes from anon, authenticated;

-- Speeds up refresh-session cleanup and makes expired rows easy to purge:
--   delete from public.refresh_sessions where expires_at < now() - interval '1 day';
--   delete from public.email_otp_codes where expires_at < now() - interval '1 day';
