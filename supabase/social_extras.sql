-- Einmal in einem LEEREN Tab im Supabase SQL-Editor ausführen (Profilkarte, Zitate, Matching).
create table if not exists profile_cards (
    guild_id text not null,
    user_id text not null,
    bio text,
    song text,
    color text,
    background text, -- verkleinertes Bild als Base64
    primary key (guild_id, user_id)
);

create table if not exists quote_gallery (
    id bigint generated always as identity primary key,
    guild_id text not null,
    channel_id text not null,
    message_id text not null,
    user_id text not null,
    content text not null,
    quoted_by text not null,
    likes int not null default 0,
    created_at timestamptz not null default now(),
    unique (guild_id, message_id)
);
create table if not exists quote_likes (
    quote_id bigint not null references quote_gallery (id) on delete cascade,
    user_id text not null,
    primary key (quote_id, user_id)
);

create table if not exists match_config (
    guild_id text primary key,
    channel_id text not null,
    log_id text not null
);
create table if not exists match_profiles (
    guild_id text not null,
    user_id text not null,
    age_group text, -- bleibt nach dem ersten Speichern fest
    looking text[] not null default '{}',
    interests text[] not null default '{}',
    about text not null default '',
    active boolean not null default false,
    banned boolean not null default false,
    updated_at timestamptz not null default now(),
    primary key (guild_id, user_id)
);
create table if not exists match_choices (
    guild_id text not null,
    user_id text not null,
    target_id text not null,
    choice text not null check (choice in ('yes', 'no', 'block')),
    primary key (guild_id, user_id, target_id)
);
create table if not exists match_pairs (
    guild_id text not null,
    user_a text not null,
    user_b text not null,
    thread_id text not null,
    created_at timestamptz not null default now(),
    primary key (guild_id, user_a, user_b)
);

alter table profile_cards enable row level security;
alter table quote_gallery enable row level security;
alter table quote_likes enable row level security;
alter table match_config enable row level security;
alter table match_profiles enable row level security;
alter table match_choices enable row level security;
alter table match_pairs enable row level security;

-- Herz geben oder zurücknehmen. Ergebnis: neue Anzahl oder null, wenn es das Zitat nicht mehr gibt.
create or replace function toggle_quote_like(p_quote bigint, p_user text)
returns int language plpgsql set search_path = public as $$
declare result int;
begin
    perform 1 from quote_gallery where id = p_quote for update;
    if not found then return null; end if;
    insert into quote_likes (quote_id, user_id) values (p_quote, p_user) on conflict do nothing;
    if not found then delete from quote_likes where quote_id = p_quote and user_id = p_user; end if;
    update quote_gallery set likes = (select count(*) from quote_likes where quote_id = p_quote)
        where id = p_quote returning likes into result;
    return result;
end $$;
revoke execute on function toggle_quote_like(bigint, text) from public, anon, authenticated;
grant execute on function toggle_quote_like(bigint, text) to service_role;

notify pgrst, 'reload schema';
