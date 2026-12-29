-- Einmal im Supabase SQL-Editor in einem LEEREN Tab ausführen (für das erweiterte Anti-Nuke).
-- Bisherige Einstellungen übernimmt der Bot beim ersten Ändern selbst.
create table if not exists antinuke_config (
    guild_id text primary key,
    config jsonb not null,
    updated_at timestamptz not null default now()
);
alter table antinuke_config enable row level security;
