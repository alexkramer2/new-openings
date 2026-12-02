-- Trash: the ✕ on a saved job moves it to the trash instead of deleting it.
-- Run once in Supabase → SQL Editor. (Moving and restoring use the
-- "Update own saved jobs" rule; deleting forever uses "Remove own saved jobs".)

alter table public.saved_jobs
  add column if not exists trashed_at timestamptz;
