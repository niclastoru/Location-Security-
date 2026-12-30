-- Einmal in einem LEEREN Tab im Supabase SQL-Editor ausführen (für das erweiterte Anti-Raid).
-- Bisherige Einstellungen übernimmt der Bot beim ersten Ändern selbst.
create table if not exists antiraid_config (
    guild_id text primary key,
    config jsonb not null,
    updated_at timestamptz not null default now()
);
alter table antiraid_config enable row level security;
notify pgrst, 'reload schema';
