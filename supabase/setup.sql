-- GigRadar accounts: run once in Supabase → SQL Editor → New query → Run.
-- One table holds every user's records; row-level security means each person can only
-- ever read or change their own rows (a friend using the same app can't see yours).

create table if not exists public.records (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text        not null check (kind in ('shift', 'delivery', 'event', 'settings', 'prefs')),
  uid        text        not null,
  data       jsonb       not null default '{}'::jsonb,
  deleted    boolean     not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind, uid)
);

create index if not exists records_user_updated on public.records (user_id, updated_at);

alter table public.records enable row level security;

drop policy if exists "Users manage their own records" on public.records;
create policy "Users manage their own records" on public.records
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Newer Supabase projects need explicit grants for the Data API.
revoke all on public.records from anon;
grant select, insert, update, delete on public.records to authenticated;
