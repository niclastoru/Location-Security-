-- Einmal im Supabase SQL-Editor ausführen (für !hardban).
create table if not exists hard_bans (
    guild_id text not null,
    user_id text not null,
    moderator_id text not null,
    reason text not null,
    created_at timestamptz not null default now(),
    primary key (guild_id, user_id)
);
alter table hard_bans enable row level security;
