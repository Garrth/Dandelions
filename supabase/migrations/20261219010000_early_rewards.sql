-- Early earners: phone check, and locked rewards for bringing people and businesses in.
-- Rewards are only COUNTED here. They stay locked until points go live and the county reaches
-- its sign-up goal, and the amounts are hidden from members until settings.show_amounts is turned on
-- (after the lawyer says OK). Only the database itself writes rewards, never members.
-- One level only: you earn for people who used YOUR link, never for people they bring in.
-- Run once in the Supabase SQL Editor (project dandelions). Safe to run again.

-- 1. Phone check. One verified phone per member, one member per phone. Written only by the "phone" function.
create table if not exists public.member_phones (
  member_id uuid primary key references public.members (id) on delete cascade,
  phone text not null unique check (phone ~ '^\+1[0-9]{10}$'),
  line_type text not null,
  verified_at timestamptz not null default now()
);
alter table public.member_phones enable row level security;
drop policy if exists "Members can read their own phone" on public.member_phones;
create policy "Members can read their own phone" on public.member_phones for select to authenticated
  using ((select auth.uid()) = member_id);
grant select on public.member_phones to authenticated;
grant all on public.member_phones to service_role;

-- Every code request, for limits and the review list. Written only by the "phone" function.
create table if not exists public.phone_tries (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members (id) on delete cascade,
  phone text not null,
  line_type text,
  status text not null default 'pending' check (status in ('pending', 'verified', 'expired', 'refused')),
  tries smallint not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists phone_tries_member_at on public.phone_tries (member_id, created_at);
create index if not exists phone_tries_phone_at on public.phone_tries (phone, created_at);
alter table public.phone_tries enable row level security;
grant all on public.phone_tries to service_role;

-- 2. Settings: one row. Amounts are in Dandies (planned at about 1 Dandy to 1 dollar, never said in public).
create table if not exists public.reward_settings (
  id boolean primary key default true check (id),
  show_amounts boolean not null default false,   -- turn on only after the lawyer says OK
  member_signup integer not null default 2,      -- they join and pass the phone check
  member_id integer not null default 4,          -- they pass the ID check
  member_first integer not null default 4,       -- they earn or accept their first Dandy (counted once points are live)
  business integer not null default 100,         -- their business pledges at least business_min_pledge a month
  business_min_pledge integer not null default 500
);
insert into public.reward_settings (id) values (true) on conflict (id) do nothing;
alter table public.reward_settings enable row level security;
drop policy if exists "Anyone can read reward settings" on public.reward_settings;
create policy "Anyone can read reward settings" on public.reward_settings for select to anon, authenticated using (true);
grant select on public.reward_settings to anon, authenticated;
grant all on public.reward_settings to service_role;

-- 3. The locked rewards. One row per event, so the same person can never be counted twice for the same step.
create table if not exists public.early_rewards (
  id bigint generated always as identity primary key,
  earner_id uuid not null references public.members (id) on delete cascade,
  about_id uuid not null references public.members (id) on delete cascade,
  kind text not null check (kind in ('member_signup', 'member_id', 'member_first', 'business')),
  amount integer not null check (amount >= 0),
  status text not null default 'counted' check (status in ('counted', 'unlocked', 'removed')),
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  unique (about_id, kind)
);
create index if not exists early_rewards_earner on public.early_rewards (earner_id);
alter table public.early_rewards enable row level security;
grant all on public.early_rewards to service_role;
-- No member policies on purpose: members see their own through my_rewards(), which never says who.

-- Counts a reward for whoever brought `about` in, if anyone. Internal only.
create or replace function public.count_reward(about uuid, what text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare earner uuid; amt integer; s public.reward_settings;
begin
  select * into s from public.reward_settings limit 1;
  select r.id into earner
    from public.members m join public.members r on r.referral_code = m.referred_by
    where m.id = about and m.referred_by is not null;
  if earner is null or earner = about then return; end if;
  amt := case what when 'member_signup' then s.member_signup when 'member_id' then s.member_id
    when 'member_first' then s.member_first when 'business' then s.business end;
  insert into public.early_rewards (earner_id, about_id, kind, amount) values (earner, about, what, amt)
    on conflict (about_id, kind) do nothing;
end $$;
revoke all on function public.count_reward(uuid, text) from public, anon, authenticated;

-- Step 1: they pass the phone check.
create or replace function public.reward_on_phone() returns trigger
language plpgsql security definer set search_path = '' as $$
begin perform public.count_reward(new.member_id, 'member_signup'); return new; end $$;
drop trigger if exists reward_on_phone on public.member_phones;
create trigger reward_on_phone after insert on public.member_phones for each row execute function public.reward_on_phone();

-- Step 2: they pass the ID check (a real check, not a sandbox test).
create or replace function public.reward_on_id() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'passed' and coalesce(new.plaid_env, 'production') = 'production' then
    perform public.count_reward(new.member_id, 'member_id');
  end if;
  return new;
end $$;
drop trigger if exists reward_on_id on public.id_checks;
create trigger reward_on_id after insert or update of status on public.id_checks for each row execute function public.reward_on_id();

-- Businesses: a claimed listing pledging enough, or a listed business from the profile page.
create or replace function public.reward_on_pledge() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.listing_id <> '' and new.points >= (select business_min_pledge from public.reward_settings limit 1) then
    perform public.count_reward(new.member_id, 'business');
  end if;
  return new;
end $$;
drop trigger if exists reward_on_pledge on public.accept_pledges;
create trigger reward_on_pledge after insert or update of points on public.accept_pledges for each row execute function public.reward_on_pledge();

create or replace function public.reward_on_business() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'listed' and new.monthly_limit >= (select business_min_pledge from public.reward_settings limit 1) then
    perform public.count_reward(new.owner_id, 'business');
  end if;
  return new;
end $$;
drop trigger if exists reward_on_business on public.businesses;
create trigger reward_on_business after insert or update of status, monthly_limit on public.businesses for each row execute function public.reward_on_business();

-- Your own counted rewards: what step, when, and the amount only once show_amounts is on. Never who.
create or replace function public.my_rewards()
returns table (kind text, status text, amount integer, created_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select r.kind, r.status,
    case when (select s.show_amounts from public.reward_settings s limit 1) then r.amount end,
    r.created_at
  from public.early_rewards r
  where r.earner_id = (select auth.uid()) and r.status <> 'removed'
  order by r.created_at desc
  limit 500;
$$;
revoke all on function public.my_rewards() from public, anon;
grant execute on function public.my_rewards() to authenticated;

-- Public totals, so anyone can see how much has been promised in all. Amounts only once show_amounts is on.
create or replace function public.early_reward_totals()
returns table (kind text, counted bigint, amount bigint)
language sql stable security definer set search_path = ''
as $$
  select r.kind, count(*),
    case when (select s.show_amounts from public.reward_settings s limit 1) then sum(r.amount) end
  from public.early_rewards r where r.status <> 'removed' group by r.kind;
$$;
revoke all on function public.early_reward_totals() from public;
grant execute on function public.early_reward_totals() to anon, authenticated;

-- Is my phone checked?
create or replace function public.my_phone()
returns table (last4 text, verified_at timestamptz)
language sql stable security definer set search_path = ''
as $$ select right(p.phone, 4), p.verified_at from public.member_phones p where p.member_id = (select auth.uid()); $$;
revoke all on function public.my_phone() from public, anon;
grant execute on function public.my_phone() to authenticated;

-- Pay by phone number on the wallet page: wallet_find now also matches a checked phone.
create or replace function public.wallet_find(q text, net text default 'testnet')
returns table (username text, display_name text, company text, address text)
language plpgsql security definer set search_path = ''
as $$
declare me uuid := (select auth.uid()); t text := trim(both from coalesce(q, '')); who uuid; digits text;
begin
  if me is null or not public.is_verified() then return; end if;
  if (select count(*) from public.wallet_lookups w where w.member_id = me and w.at > now() - interval '1 hour') >= 60 then
    raise exception 'too_many_lookups';
  end if;
  insert into public.wallet_lookups (member_id) values (me);
  digits := regexp_replace(t, '[^0-9]', '', 'g');
  if upper(t) ~ '^G[A-Z2-7]{55}$' then
    select w.member_id into who from public.wallets w where w.address = upper(t) and w.network = net;
  elsif t like '%@%.%' then
    select u.id into who from auth.users u where lower(u.email) = lower(t) limit 1;
  elsif t ~ '^[0-9()+.\s-]+$' and (length(digits) = 10 or (length(digits) = 11 and left(digits, 1) = '1')) then
    select p.member_id into who from public.member_phones p where p.phone = '+1' || right(digits, 10);
  else
    select p.id into who from public.profiles p where p.username = lower(replace(t, '@', ''));
  end if;
  if who is null then return; end if;
  return query
    select l.username, l.display_name, l.company, w.address
    from public.wallets w left join lateral public.wallet_label(who) l on true
    where w.member_id = who and w.network = net;
end $$;
revoke all on function public.wallet_find(text, text) from public, anon;
grant execute on function public.wallet_find(text, text) to authenticated;

-- Fix: members with no profile row yet still get found and named (company alone, or just the address).
create or replace function public.wallet_label(m uuid)
returns table (username text, display_name text, company text)
language sql stable security definer set search_path = ''
as $$
  select p.username, p.display_name,
    coalesce(
      (select b.name from public.businesses b where b.owner_id = m and b.status = 'listed' limit 1),
      (select c.listing_name from public.listing_claims c where c.member_id = m and c.status = 'verified' order by c.verified_at limit 1)
    )
  from (select 1) one left join public.profiles p on p.id = m;
$$;
revoke all on function public.wallet_label(uuid) from public, anon, authenticated;
