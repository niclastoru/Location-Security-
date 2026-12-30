-- Einmal im Supabase SQL-Editor in einem LEEREN Tab ausführen (für !blacklist).
create table if not exists blacklist (
    user_id text primary key,
    reason text,
    blacklisted_by text,
    blacklisted_at timestamptz not null default now()
);
alter table blacklist enable row level security;
