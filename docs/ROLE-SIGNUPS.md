# Role sign-ups

Members tap **Count me in** on any Work form (Work > Projects > Start this project).
That saves one row in `work_lineup`: who, which role, and when. No pay, no promise.

## See who signed up

Paste this in the Supabase SQL Editor:

```sql
select l.position as role, m.county_fips as county, u.email, l.created_at as signed_up
from public.work_lineup l
join public.members m on m.id = l.member_id
join auth.users u on u.id = l.member_id
order by l.position, m.county_fips, l.created_at;
```

Counts only:

```sql
select position as role, count(*) from public.work_lineup group by 1 order by 2 desc;
```

Role keys: spread, organizer, checker, jury, signer, moderator, support,
host, keeper, auditor, filings, bounty, coder, course.
