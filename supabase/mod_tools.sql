-- Einmal in einem LEEREN Tab im Supabase SQL-Editor ausführen (Mod-, Admin- und Owner-Werkzeuge).
create table if not exists mod_config (
    guild_id text primary key,
    config jsonb not null,
    updated_at timestamptz not null default now()
);
create table if not exists temp_actions (
    guild_id text not null,
    user_id text not null,
    kind text not null check (kind in ('ban', 'role')),
    role_id text not null default '',
    ends_at timestamptz not null,
    primary key (guild_id, user_id, kind, role_id)
);
create table if not exists mod_quota (
    guild_id text not null,
    user_id text not null,
    kind text not null,
    day date not null,
    used int not null default 0,
    primary key (guild_id, user_id, kind, day)
);
create table if not exists modmail_sessions (
    user_id text primary key,
    guild_id text not null,
    channel_id text not null,
    created_at timestamptz not null default now()
);
create table if not exists ban_appeals (
    guild_id text not null,
    user_id text not null,
    status text not null check (status in ('pending', 'accepted', 'denied')),
    invite text,
    updated_at timestamptz not null default now(),
    primary key (guild_id, user_id)
);
create table if not exists server_lockdowns (
    guild_id text primary key,
    changes jsonb not null,
    created_at timestamptz not null default now()
);
create table if not exists server_backups (
    id bigint generated always as identity primary key,
    guild_id text not null,
    created_by text not null,
    automatic boolean not null default false,
    summary text not null,
    data jsonb not null,
    created_at timestamptz not null default now()
);
create index if not exists server_backups_guild on server_backups (guild_id, id desc);

alter table mod_config enable row level security;
alter table temp_actions enable row level security;
alter table mod_quota enable row level security;
alter table modmail_sessions enable row level security;
alter table ban_appeals enable row level security;
alter table server_lockdowns enable row level security;
alter table server_backups enable row level security;

-- Zählt eine Aktion. Ergebnis: false, wenn das Tageslimit schon erreicht ist.
create or replace function use_mod_quota(p_guild text, p_user text, p_kind text, p_limit int)
returns boolean language plpgsql set search_path = public as $$
begin
    if p_limit < 1 then return false; end if;
    insert into mod_quota as q (guild_id, user_id, kind, day, used)
        values (p_guild, p_user, p_kind, (now() at time zone 'utc')::date, 1)
        on conflict (guild_id, user_id, kind, day) do update set used = q.used + 1 where q.used < p_limit;
    return found;
end $$;
revoke execute on function use_mod_quota(text, text, text, int) from public, anon, authenticated;
grant execute on function use_mod_quota(text, text, text, int) to service_role;

notify pgrst, 'reload schema';
