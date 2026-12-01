-- Role sign-ups: "Count me in" on every Work form.
-- Run once in the Supabase SQL Editor (project dandelions). Safe to run again.
-- Signing up is interest only: no pay, no promise, no ranking. It reuses the old work_lineup table.

-- Allow the current role names (the old ones stay so earlier rows are kept).
alter table public.work_lineup drop constraint if exists work_lineup_position_check;
alter table public.work_lineup add constraint work_lineup_position_check check (position in (
  -- current roles
  'spread', 'organizer', 'checker', 'jury', 'signer', 'moderator', 'support',
  'host', 'keeper', 'auditor', 'filings', 'bounty', 'coder', 'course',
  -- older names, kept for earlier rows
  'owner', 'crew', 'marketer', 'panelist', 'analyst', 'help', 'operator', 'security',
  'tester', 'reviewer', 'maintainer'));

-- How many people signed up for each role, in one county and across all counties.
-- Counts only, never who.
create or replace function public.role_signup_counts(p_county text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'county', coalesce((
      select jsonb_object_agg(position, n) from (
        select l.position, count(*) as n
        from public.work_lineup l
        join public.members m on m.id = l.member_id
        where m.county_fips = p_county
        group by l.position) x), '{}'::jsonb),
    'all', coalesce((
      select jsonb_object_agg(position, n) from (
        select l.position, count(*) as n
        from public.work_lineup l
        group by l.position) y), '{}'::jsonb)
  );
$$;

revoke execute on function public.role_signup_counts(text) from public;
grant execute on function public.role_signup_counts(text) to anon, authenticated;
