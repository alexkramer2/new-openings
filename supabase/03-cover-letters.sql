-- Cover letters: one saved letter per person.
-- Run once in Supabase → SQL Editor.

create table if not exists public.cover_letters (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  body text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.cover_letters enable row level security;

create policy "Read own cover letter" on public.cover_letters
  for select using (auth.uid() = user_id);
create policy "Save own cover letter" on public.cover_letters
  for insert with check (auth.uid() = user_id);
create policy "Update own cover letter" on public.cover_letters
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
