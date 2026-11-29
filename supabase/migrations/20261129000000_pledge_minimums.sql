-- Monthly pledge minimums: at least 100 points a month for a member, 500 for a business. 0 still means "no pledge".
-- New saves must follow the minimums. Older pledges under the minimum are left as they are, but they no longer count
-- toward the Work page numbers until the member raises them.
-- Run once in the Supabase SQL Editor (project dandelions). Safe to run again.

alter table public.accept_pledges drop constraint if exists accept_pledges_minimums;
alter table public.accept_pledges add constraint accept_pledges_minimums
  check (points = 0 or (listing_id = '' and points >= 100) or (listing_id <> '' and points >= 500)) not valid;

alter table public.businesses drop constraint if exists businesses_monthly_limit_minimum;
alter table public.businesses add constraint businesses_monthly_limit_minimum
  check (monthly_limit = 0 or monthly_limit >= 500) not valid;

-- Work page boxes, same as 20261127010000_work_boxes.sql, but pledges under the minimums no longer count.
create or replace function public.work_county_status(p_county text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with person as (
    select a.points
    from public.accept_pledges a
    join public.members m on m.id = a.member_id
    where a.listing_id = '' and a.points >= 100 and m.county_fips = p_county
      and exists (select 1 from public.id_checks c where c.member_id = a.member_id and c.status = 'passed')
  ), biz as (
    select a.points
    from public.accept_pledges a
    where a.listing_id <> '' and a.points >= 500 and a.county_fips = p_county
      and exists (select 1 from public.listing_claims lc
                  where lc.county_fips = a.county_fips and lc.listing_id = a.listing_id
                    and lc.member_id = a.member_id and lc.status = 'verified')
    union all
    select b.monthly_limit
    from public.businesses b
    where b.county_fips = p_county and b.status <> 'not_listed' and b.monthly_limit >= 500
  ), counted as (
    select (select count(*) from person) + (select count(*) from biz) as n,
           coalesce((select sum(points) from person), 0) + coalesce((select sum(points) from biz), 0) as total,
           floor(coalesce((select sum(points) from person), 0) * 0.25
                 + coalesce((select sum(points) from biz), 0) * 0.5) as available,
           (select count(*) from person) as person_n
  )
  select jsonb_build_object(
    'lineup', coalesce((
      select jsonb_object_agg(position, n) from (
        select l.position, count(*) as n
        from public.work_lineup l
        join public.members m on m.id = l.member_id
        where m.county_fips = p_county
        group by l.position) x), '{}'::jsonb),
    'people', (
      select count(distinct l.member_id)
      from public.work_lineup l
      join public.members m on m.id = l.member_id
      where m.county_fips = p_county),
    'id_checked', (
      select case when count(*) >= 10 then count(*) end
      from public.id_checks c
      join public.members m on m.id = c.member_id
      where c.status = 'passed' and m.county_fips = p_county),
    'businesses_pledged', (select count(*) from biz),
    'pledgers', (select n from counted),
    'pledged', (select case when n >= 5 then total end from counted),
    'available', (select case when n >= 5 then available end from counted),
    'available_now', (select available from counted),
    'person_pledgers', (select person_n from counted),
    'signups', (
      select count(*)
      from public.members m
      join auth.users u on u.id = m.id
      where u.email_confirmed_at is not null and m.county_fips = p_county)
  );
$$;

revoke execute on function public.work_county_status(text) from public;
grant execute on function public.work_county_status(text) to anon, authenticated;
