# Civic Report

A responsive React and TypeScript form for submitting community issue reports.
Reports and optional photo/video attachments are stored in Supabase. The public
form can submit reports but cannot read or manage submitted reports.

## Supabase setup

1. Create a Supabase project.
2. In the Supabase SQL Editor, run [`supabase/schema.sql`](./supabase/schema.sql).
   It creates the reports table, anonymous submission access, a private media
   bucket, and staff-only read/management policies. If you already ran an older
   version, run the updated script again to add the staff dashboard setup.
3. Copy `.env.example` to `.env.local` and fill in the project URL and the
   project's publishable key (or legacy anon key).
4. Install dependencies and start the app:

   ```sh
   npm install
   npm run dev
   ```

Never put a Supabase `service_role` key in this frontend or commit it to Git.
The public form receives confirmation only after Supabase accepts the report
and cannot read submitted reports.

## Staff dashboard

1. Create a staff account in **Supabase Dashboard → Authentication → Users**.
   There is no public account registration in the app.
2. Copy that user's UUID and add it to the private allowlist in the SQL Editor:

   ```sql
   insert into public.staff_users (user_id)
   values ('STAFF_USER_UUID')
   on conflict (user_id) do nothing;
   ```

3. Open `/staff` in the app and sign in with that account. Only allowlisted
   accounts can read reports or attachments, resolve reports, or restore them.
   Resolved reports remain in the recycle bin for 30 days and are purged the
   next time a staff member opens the dashboard after that period.

## Development

```sh
npm run build
npm run lint
```

Camera access requires browser permission and a secure context (HTTPS or
localhost). Images are limited to 2 MB; videos must be at least 5 seconds and
no larger than 50 MB.
