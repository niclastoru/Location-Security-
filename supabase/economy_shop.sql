-- Einmal in einem LEEREN Tab im Supabase SQL-Editor ausführen (Bank, Shop, Angeln, Jagen, Klauen).
-- Vorher muss supabase/economy_cases.sql gelaufen sein. Vorhandene Münzen bleiben erhalten.
alter table economy add column if not exists bank bigint not null default 0 check (bank >= 0);
alter table economy add column if not exists total bigint generated always as (coins + bank) stored;

create table if not exists economy_cooldowns (
    guild_id text not null,
    user_id text not null,
    kind text not null,
    ready_at timestamptz not null,
    primary key (guild_id, user_id, kind)
);
create table if not exists economy_role_shop (
    guild_id text not null,
    role_id text not null,
    price bigint not null check (price > 0),
    primary key (guild_id, role_id)
);
alter table economy_cooldowns enable row level security;
alter table economy_role_shop enable row level security;

-- Positiver Betrag: einzahlen, negativer: abheben. Ergebnis: Münzen in der Tasche oder null, wenn es nicht reicht.
create or replace function move_to_bank(p_guild text, p_user text, p_amount bigint)
returns bigint language plpgsql set search_path = public as $$
declare result bigint;
begin
    update economy set coins = coins - p_amount, bank = bank + p_amount
        where guild_id = p_guild and user_id = p_user and coins - p_amount >= 0 and bank + p_amount >= 0
        returning coins into result;
    return result;
end $$;

-- Startet eine Wartezeit. Ergebnis: null, wenn es losgehen darf, sonst der Zeitpunkt, ab dem es wieder geht.
create or replace function start_cooldown(p_guild text, p_user text, p_kind text, p_seconds int)
returns timestamptz language plpgsql set search_path = public as $$
declare result timestamptz;
begin
    insert into economy_cooldowns as c (guild_id, user_id, kind, ready_at)
        values (p_guild, p_user, p_kind, now() + make_interval(secs => p_seconds))
        on conflict (guild_id, user_id, kind) do update set ready_at = excluded.ready_at where c.ready_at <= now();
    if found then return null; end if;
    select ready_at into result from economy_cooldowns where guild_id = p_guild and user_id = p_user and kind = p_kind;
    return result;
end $$;

revoke execute on function move_to_bank(text, text, bigint) from public, anon, authenticated;
revoke execute on function start_cooldown(text, text, text, int) from public, anon, authenticated;
grant execute on function move_to_bank(text, text, bigint) to service_role;
grant execute on function start_cooldown(text, text, text, int) to service_role;

notify pgrst, 'reload schema';
