-- In einem LEEREN Tab im Supabase SQL-Editor ausführen.
-- Für !antiraid, !autoresponder und !reactionroles.
create table if not exists antiraid (
    guild_id text primary key,
    enabled boolean not null default false,
    join_limit int not null default 5,
    time_window int not null default 10
);
create table if not exists autoresponder (
    guild_id text not null,
    trigger text not null,
    response text not null,
    primary key (guild_id, trigger)
);
create table if not exists reaction_roles (
    guild_id text not null,
    message_id text not null,
    channel_id text not null,
    emoji text not null,
    role_id text not null,
    primary key (message_id, emoji)
);
alter table antiraid enable row level security;
alter table autoresponder enable row level security;
alter table reaction_roles enable row level security;
