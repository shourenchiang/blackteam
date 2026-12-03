-- =====================================================================
-- BLACK TEAM: lock down Supabase access (GitHub issues #1, #2, #3-1)
--
-- * public.blackteam_store (id text pk, payload jsonb, updated_at timestamptz)
--   holds the whole app state in the row id = 'main'.
--   -> everyone may READ (schedule stays public), only admins may WRITE.
-- * public.blackteam_admins : auth user ids that are admins.
-- * public.is_blackteam_admin() : SECURITY DEFINER helper used by policies
--   and by the frontend (supabase.rpc('is_blackteam_admin')).
-- * public.blackteam_requests : volunteers' blackout / support-claim
--   requests; anyone may INSERT a 'pending' request, only admins may
--   read / review / delete them.
-- * Removes the legacy admin password key from the stored JSON.
--
-- Apply once in the Supabase SQL editor (see SECURITY_MIGRATION.md).
-- Safe to re-run.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 0. State table (normally already exists; created here only if missing)
-- ---------------------------------------------------------------------
create table if not exists public.blackteam_store (
  id text primary key,
  payload jsonb not null,
  updated_at timestamptz default now()
);

-- ---------------------------------------------------------------------
-- 1. Admin registry
-- ---------------------------------------------------------------------
create table if not exists public.blackteam_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. Admin check helper (SECURITY DEFINER, fixed search_path)
-- ---------------------------------------------------------------------
create or replace function public.is_blackteam_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.blackteam_admins a
    where a.user_id = auth.uid()
  );
$$;

revoke all on function public.is_blackteam_admin() from public;
grant execute on function public.is_blackteam_admin() to anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Volunteer request queue
-- ---------------------------------------------------------------------
create table if not exists public.blackteam_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  request_type text not null
    constraint blackteam_requests_type_chk
    check (request_type in ('blackout', 'support', 'special_support')),
  volunteer_id text not null
    constraint blackteam_requests_volunteer_len_chk
    check (char_length(volunteer_id) between 1 and 100),
  slot_key text not null
    constraint blackteam_requests_slot_len_chk
    check (char_length(slot_key) between 1 and 200),
  action text not null
    constraint blackteam_requests_action_chk
    check (action in ('add', 'remove', 'claim', 'unclaim')),
  note text
    constraint blackteam_requests_note_len_chk
    check (note is null or char_length(note) <= 500),
  status text not null default 'pending'
    constraint blackteam_requests_status_chk
    check (status in ('pending', 'approved', 'rejected')),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users (id) on delete set null
);

create index if not exists blackteam_requests_status_created_idx
  on public.blackteam_requests (status, created_at);

-- ---------------------------------------------------------------------
-- 4. Enable RLS everywhere
-- ---------------------------------------------------------------------
alter table public.blackteam_store    enable row level security;
alter table public.blackteam_admins   enable row level security;
alter table public.blackteam_requests enable row level security;

-- ---------------------------------------------------------------------
-- 5. Drop ALL existing policies on these tables.
--    The old setup used a permissive "for all using (true) with check (true)"
--    policy (possibly under a different name), so drop generically by
--    looking them up in pg_policies instead of guessing names.
-- ---------------------------------------------------------------------
do $$
declare
  pol record;
begin
  for pol in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('blackteam_store', 'blackteam_admins', 'blackteam_requests')
  loop
    execute format('drop policy if exists %I on %I.%I',
                   pol.policyname, pol.schemaname, pol.tablename);
  end loop;
end
$$;

-- ---------------------------------------------------------------------
-- 6. Policies: blackteam_store
-- ---------------------------------------------------------------------
create policy blackteam_store_select_public
  on public.blackteam_store
  for select
  to anon, authenticated
  using (true);

create policy blackteam_store_insert_admin
  on public.blackteam_store
  for insert
  to authenticated
  with check ((select public.is_blackteam_admin()));

create policy blackteam_store_update_admin
  on public.blackteam_store
  for update
  to authenticated
  using ((select public.is_blackteam_admin()))
  with check ((select public.is_blackteam_admin()));

create policy blackteam_store_delete_admin
  on public.blackteam_store
  for delete
  to authenticated
  using ((select public.is_blackteam_admin()));

-- ---------------------------------------------------------------------
-- 7. Policies: blackteam_admins (read own row only, no client writes)
-- ---------------------------------------------------------------------
create policy blackteam_admins_select_self
  on public.blackteam_admins
  for select
  to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- 8. Policies: blackteam_requests
-- ---------------------------------------------------------------------
create policy blackteam_requests_insert_pending
  on public.blackteam_requests
  for insert
  to anon, authenticated
  with check (
    status = 'pending'
    and reviewed_at is null
    and reviewed_by is null
  );

create policy blackteam_requests_select_admin
  on public.blackteam_requests
  for select
  to authenticated
  using ((select public.is_blackteam_admin()));

create policy blackteam_requests_update_admin
  on public.blackteam_requests
  for update
  to authenticated
  using ((select public.is_blackteam_admin()))
  with check ((select public.is_blackteam_admin()));

create policy blackteam_requests_delete_admin
  on public.blackteam_requests
  for delete
  to authenticated
  using ((select public.is_blackteam_admin()));

-- ---------------------------------------------------------------------
-- 9. Table privileges (defence in depth; RLS still applies on top)
-- ---------------------------------------------------------------------
revoke all on table public.blackteam_store    from anon, authenticated;
revoke all on table public.blackteam_admins   from anon, authenticated;
revoke all on table public.blackteam_requests from anon, authenticated;

grant select on table public.blackteam_store to anon, authenticated;
grant insert, update, delete on table public.blackteam_store to authenticated;

grant select on table public.blackteam_admins to authenticated;

-- Visitors may only supply these columns; id / created_at / status /
-- reviewed_* always come from defaults.
grant insert (request_type, volunteer_id, slot_key, action, note)
  on table public.blackteam_requests to anon, authenticated;
grant select, delete on table public.blackteam_requests to authenticated;
grant update (status, reviewed_at, reviewed_by)
  on table public.blackteam_requests to authenticated;

-- ---------------------------------------------------------------------
-- 10. Remove the legacy admin password from the stored state JSON
-- ---------------------------------------------------------------------
update public.blackteam_store
set payload = payload - 'adminPassword',
    updated_at = now()
where payload ? 'adminPassword';

commit;

-- =====================================================================
-- STORAGE BUCKET REVIEW CHECKLIST (manual; this app does not use Storage)
-- ---------------------------------------------------------------------
-- [ ] Dashboard > Storage: list every bucket in this project.
-- [ ] For each bucket, confirm whether it must be "Public". Turn off
--     "Public bucket" unless files are meant to be world-readable.
-- [ ] Review policies on storage.objects:
--       select policyname, cmd, roles, qual, with_check
--       from pg_policies where schemaname = 'storage' and tablename = 'objects';
--     Remove any INSERT / UPDATE / DELETE policy granted to anon or with
--     "using (true)" / "with check (true)".
-- [ ] Restrict uploads to admins, e.g.
--       with check (bucket_id = '<bucket>' and (select public.is_blackteam_admin()))
-- [ ] Set file size limits and allowed MIME types on each bucket.
-- [ ] Delete buckets that are no longer used.
-- =====================================================================
