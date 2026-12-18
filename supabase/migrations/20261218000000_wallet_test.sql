-- Wallet test (Stellar TESTNET only). Usernames, linked wallets, and lookups so people can pay
-- each other by username, email or wallet address without ever seeing anyone's email.
-- Run once in the Supabase SQL Editor. Safe to run again.

-- 1. Usernames: lowercase letters, numbers and _, 3 to 20 long, one per member, shown on payments.
alter table public.profiles add column if not exists username text;
do $$ begin
  alter table public.profiles add constraint profiles_username_format check (username is null or username ~ '^[a-z0-9_]{3,20}$');
exception when duplicate_object then null; end $$;
create unique index if not exists profiles_username_key on public.profiles (username);

-- 2. Linked wallets. Written only by the "wallet" function after the member proves the wallet is
-- theirs by signing a message with it. Members can read only their own row.
create table if not exists public.wallets (
  member_id uuid not null references public.members (id) on delete cascade,
  network text not null check (network in ('testnet', 'public')),
  address text not null check (address ~ '^G[A-Z2-7]{55}$'),
  linked_at timestamptz not null default now(),
  primary key (member_id, network),
  unique (network, address)
);
alter table public.wallets enable row level security;
drop policy if exists "Members can read their own wallets" on public.wallets;
create policy "Members can read their own wallets" on public.wallets for select to authenticated
  using ((select auth.uid()) = member_id);

-- 3. Lookup log, only to stop anyone testing thousands of emails to see who is a member.
create table if not exists public.wallet_lookups (
  member_id uuid not null references public.members (id) on delete cascade,
  at timestamptz not null default now()
);
create index if not exists wallet_lookups_member_at on public.wallet_lookups (member_id, at);
alter table public.wallet_lookups enable row level security;

-- The name and company shown for a member on payments. Company = their listed business,
-- else a directory listing they claimed. Never the email.
create or replace function public.wallet_label(m uuid)
returns table (username text, display_name text, company text)
language sql stable security definer set search_path = ''
as $$
  select p.username, p.display_name,
    coalesce(
      (select b.name from public.businesses b where b.owner_id = m and b.status = 'listed' limit 1),
      (select c.listing_name from public.listing_claims c where c.member_id = m and c.status = 'verified' order by c.verified_at limit 1)
    )
  from public.profiles p where p.id = m;
$$;
revoke all on function public.wallet_label(uuid) from public, anon, authenticated;

-- Your own wallet info.
create or replace function public.my_wallet(net text default 'testnet')
returns table (verified boolean, username text, display_name text, company text, address text)
language sql stable security definer set search_path = ''
as $$
  select public.is_verified(), l.username, l.display_name, l.company,
    (select w.address from public.wallets w where w.member_id = (select auth.uid()) and w.network = net)
  from (select 1) one
  left join lateral public.wallet_label((select auth.uid())) l on true;
$$;
revoke all on function public.my_wallet(text) from public, anon;
grant execute on function public.my_wallet(text) to authenticated;

-- Pick or change your username.
create or replace function public.set_username(u text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare clean text := lower(trim(both from replace(coalesce(u, ''), '@', '')));
begin
  if (select auth.uid()) is null then return 'not_signed_in'; end if;
  if clean !~ '^[a-z0-9_]{3,20}$' then return 'bad_format'; end if;
  if clean in ('dandelions', 'dandelion', 'admin', 'support', 'rai', 'raindy', 'help', 'official', 'equitide') then return 'taken'; end if;
  if exists (select 1 from public.profiles where username = clean and id <> (select auth.uid())) then return 'taken'; end if;
  insert into public.profiles (id, username) values ((select auth.uid()), clean)
    on conflict (id) do update set username = excluded.username, updated_at = now();
  return 'ok';
end $$;
revoke all on function public.set_username(text) from public, anon;
grant execute on function public.set_username(text) to authenticated;

-- Find who to pay: username, email or wallet address. Only ID-checked members can look up,
-- only members with a linked wallet are found, and the email is never returned.
-- 60 lookups an hour per member.
create or replace function public.wallet_find(q text, net text default 'testnet')
returns table (username text, display_name text, company text, address text)
language plpgsql security definer set search_path = ''
as $$
declare me uuid := (select auth.uid()); t text := trim(both from coalesce(q, '')); who uuid;
begin
  if me is null or not public.is_verified() then return; end if;
  if (select count(*) from public.wallet_lookups w where w.member_id = me and w.at > now() - interval '1 hour') >= 60 then
    raise exception 'too_many_lookups';
  end if;
  insert into public.wallet_lookups (member_id) values (me);
  if upper(t) ~ '^G[A-Z2-7]{55}$' then
    select w.member_id into who from public.wallets w where w.address = upper(t) and w.network = net;
  elsif t like '%@%.%' then
    select u.id into who from auth.users u where lower(u.email) = lower(t) limit 1;
  else
    select p.id into who from public.profiles p where p.username = lower(replace(t, '@', ''));
  end if;
  if who is null then return; end if;
  return query
    select l.username, l.display_name, l.company, w.address
    from public.wallets w, lateral public.wallet_label(who) l
    where w.member_id = who and w.network = net;
end $$;
revoke all on function public.wallet_find(text, text) from public, anon;
grant execute on function public.wallet_find(text, text) to authenticated;

-- Names for a list of wallet addresses, for the transaction list. Up to 100 at a time.
create or replace function public.wallet_names(addrs text[], net text default 'testnet')
returns table (address text, username text, company text)
language sql stable security definer set search_path = ''
as $$
  select w.address, l.username, l.company
  from public.wallets w, lateral public.wallet_label(w.member_id) l
  where (select auth.uid()) is not null and w.network = net and w.address = any (addrs[1:100]);
$$;
revoke all on function public.wallet_names(text[], text) from public, anon;
grant execute on function public.wallet_names(text[], text) to authenticated;
