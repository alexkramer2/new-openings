-- Contacts: people you save to a job from the "People at [Company]" panel.
-- Run once in Supabase → SQL Editor.

create table if not exists public.contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  job_id text not null,
  name text not null,
  title text,
  url text,
  created_at timestamptz not null default now()
);

create index if not exists contacts_user_job on public.contacts (user_id, job_id);

alter table public.contacts enable row level security;

create policy "Read own contacts" on public.contacts
  for select using (auth.uid() = user_id);
create policy "Save own contacts" on public.contacts
  for insert with check (auth.uid() = user_id);
create policy "Remove own contacts" on public.contacts
  for delete using (auth.uid() = user_id);
