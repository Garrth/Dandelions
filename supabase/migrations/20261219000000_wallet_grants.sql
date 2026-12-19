-- Wallet test fix: this project doesn't hand new tables to the server key automatically,
-- so the "wallet" function couldn't save a linked wallet (error 42501). Safe to run again.
grant select, insert, update, delete on public.wallets to service_role;
grant select on public.wallets to authenticated;
grant select, insert, delete on public.wallet_lookups to service_role;
