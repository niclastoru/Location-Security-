-- Einmal im Supabase SQL-Editor ausführen.
-- Damit überleben deaktivierte Befehle, Sticky-Nachrichten und Erinnerungen einen Neustart.
create table if not exists disabled_commands (
    guild_id text not null,
    command text not null,
    primary key (guild_id, command)
);
create table if not exists sticky_messages (
    channel_id text primary key,
    guild_id text not null,
    content text not null
);
create table if not exists reminders (
    id uuid primary key,
    user_id text not null,
    channel_id text not null,
    content text not null,
    due_at timestamptz not null
);

-- Zugriff nur mit dem service_role-Key (der gehört in SUPABASE_KEY, nie ins Frontend).
alter table disabled_commands enable row level security;
alter table sticky_messages enable row level security;
alter table reminders enable row level security;
