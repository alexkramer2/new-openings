-- Email updates: after you connect Gmail on the website, your browser looks for
-- replies from companies you applied to and saves only the result here:
-- what kind of update ("call" or "interview"), its date, and the Gmail
-- conversation id (to open it in Gmail). No email text is stored.
-- Run once in Supabase → SQL Editor. (Changed with the
-- "Update own saved jobs" rule from 02-applied-status.sql.)

alter table public.saved_jobs
  add column if not exists email_update text check (email_update in ('call', 'interview')),
  add column if not exists email_update_at timestamptz,
  add column if not exists email_thread text;
