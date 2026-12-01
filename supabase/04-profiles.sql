-- Profiles: details from the quiz the website needs (for now, your school,
-- for the alumni link in "People at [Company]"). One row per person.
-- Run once in Supabase → SQL Editor.

create table if not exists public.profiles (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  school text,
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "Read own profile" on public.profiles
  for select using (auth.uid() = user_id);
create policy "Create own profile" on public.profiles
  for insert with check (auth.uid() = user_id);
create policy "Update own profile" on public.profiles
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
