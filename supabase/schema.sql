create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in (
    'Pothole',
    'Power pole',
    'Street light',
    'Water issue',
    'Road damage',
    'Garbage',
    'Other'
  )),
  location text not null check (char_length(btrim(location)) between 1 and 500),
  description text not null check (char_length(description) between 1 and 5000),
  severity text not null check (severity in ('Low', 'Medium', 'High')),
  created_at timestamptz not null default now(),
  status text not null default 'open',
  resolved_at timestamptz,
  media_path text,
  media_type text,
  check ((media_path is null) = (media_type is null)),
  check (
    media_path is null
    or (
      media_path like 'reports/' || id::text || '.%'
      and (media_type like 'image/%' or media_type like 'video/%')
    )
  )
);

alter table public.reports add column if not exists status text not null default 'open';
alter table public.reports add column if not exists resolved_at timestamptz;
alter table public.reports drop constraint if exists reports_status_check;
alter table public.reports
  add constraint reports_status_check check (status in ('open', 'resolved'));

alter table public.reports enable row level security;

grant usage on schema public to anon;
grant insert on public.reports to anon;
grant insert on public.reports to authenticated;

drop policy if exists "Anyone can submit reports" on public.reports;
create policy "Anyone can submit reports"
  on public.reports
  for insert
  to anon, authenticated
  with check (true);

create table if not exists public.staff_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.staff_users enable row level security;
revoke all on public.staff_users from anon, authenticated;

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.staff_users
    where user_id = auth.uid()
  );
$$;

revoke all on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated;

grant usage on schema public to authenticated;
grant select, update, delete on public.reports to authenticated;

drop policy if exists "Staff can view reports" on public.reports;
create policy "Staff can view reports"
  on public.reports
  for select
  to authenticated
  using (public.is_staff());

drop policy if exists "Staff can update reports" on public.reports;
create policy "Staff can update reports"
  on public.reports
  for update
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

drop policy if exists "Staff can delete reports" on public.reports;
create policy "Staff can delete reports"
  on public.reports
  for delete
  to authenticated
  using (public.is_staff());

insert into storage.buckets (id, name, public, file_size_limit)
values ('report-media', 'report-media', false, 52428800)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit;

grant usage on schema storage to anon;
grant insert on storage.objects to anon;
grant usage on schema storage to authenticated;
grant insert on storage.objects to authenticated;
grant select, delete on storage.objects to authenticated;

drop policy if exists "Anyone can upload report media" on storage.objects;
create policy "Anyone can upload report media"
  on storage.objects
  for insert
  to anon, authenticated
  with check (
    bucket_id = 'report-media'
    and (storage.foldername(name))[1] = 'reports'
  );

drop policy if exists "Staff can view report media" on storage.objects;
create policy "Staff can view report media"
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'report-media' and public.is_staff());

drop policy if exists "Staff can delete report media" on storage.objects;
create policy "Staff can delete report media"
  on storage.objects
  for delete
  to authenticated
  using (bucket_id = 'report-media' and public.is_staff());
