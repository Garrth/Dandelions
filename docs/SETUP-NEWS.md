# News emails

People tick "Email me Dandelions news" when they sign up, or turn it on and off on their profile.
The choice is saved on their account (user metadata `news`), so no database change is needed.

## Get the list before sending

In the Supabase SQL Editor:

```sql
select email
from auth.users
where raw_user_meta_data ->> 'news' = 'true'
  and email_confirmed_at is not null
order by created_at;
```

Download the result as CSV and import it into a Resend audience (Resend > Audiences > Add contacts > Import CSV).

## Send

Use a Resend Broadcast to that audience. Broadcasts add an unsubscribe link and handle opt-outs on their own.
Keep it to about once a month, and include the mailing address line CAN-SPAM needs.
Before each send, import a fresh list so new sign-ups are included. Anyone who unsubscribed in Resend stays unsubscribed there.
