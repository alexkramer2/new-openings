-- Removed postings: the extension notices when a saved job's posting has been
-- taken down and sets removed_at; the website shows a red "Removed" banner.
-- "Keep" sets removed_kept so the card stays bright (the banner stays).
-- Run once in Supabase → SQL Editor. (Both are changed with the
-- "Update own saved jobs" rule from 02-applied-status.sql.)

alter table public.saved_jobs
  add column if not exists removed_at timestamptz,
  add column if not exists removed_kept boolean not null default false;
