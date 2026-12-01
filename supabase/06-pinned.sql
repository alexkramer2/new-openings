-- Pinned jobs: pinned saved jobs show first on the Saved Jobs page.
-- Run once in Supabase → SQL Editor. (Changing them uses the
-- "Update own saved jobs" rule from 02-applied-status.sql.)

alter table public.saved_jobs
  add column if not exists pinned boolean not null default false,
  add column if not exists pinned_at timestamptz;
