-- Einmal im Supabase SQL-Editor ausführen (für Casino und nummerierte Moderations-Fälle).
-- Gibt es schon eine andere Tabelle namens economy, wird sie umbenannt statt gelöscht.
do $$
begin
    if to_regclass('public.economy') is not null and not exists (
        select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'economy' and column_name = 'daily_at'
    ) then
        alter table public.economy rename to economy_old;
    end if;
end $$;

create table if not exists economy (
    guild_id text not null,
    user_id text not null,
    coins bigint not null default 0 check (coins >= 0),
    daily_at timestamptz,
    work_at timestamptz,
    primary key (guild_id, user_id)
);
alter table economy enable row level security;

-- Bucht Münzen in einem Schritt. Ergebnis: neuer Kontostand oder null, wenn das Geld nicht reicht.
create or replace function change_coins(p_guild text, p_user text, p_delta bigint)
returns bigint language plpgsql set search_path = public as $$
declare result bigint;
begin
    insert into economy (guild_id, user_id) values (p_guild, p_user) on conflict do nothing;
    update economy set coins = coins + p_delta
        where guild_id = p_guild and user_id = p_user and coins + p_delta >= 0
        returning coins into result;
    return result;
end $$;

-- Überweisung: entweder beide Buchungen oder keine.
create or replace function pay_coins(p_guild text, p_from text, p_to text, p_amount bigint)
returns bigint language plpgsql set search_path = public as $$
declare result bigint;
begin
    if p_amount <= 0 or p_from = p_to then return null; end if;
    result := change_coins(p_guild, p_from, -p_amount);
    if result is not null then perform change_coins(p_guild, p_to, p_amount); end if;
    return result;
end $$;

-- Tagesbonus und Arbeit. Ergebnis: neuer Kontostand oder null, wenn die Wartezeit noch läuft.
create or replace function claim_coins(p_guild text, p_user text, p_kind text, p_amount bigint, p_seconds int)
returns bigint language plpgsql set search_path = public as $$
declare result bigint;
begin
    insert into economy (guild_id, user_id) values (p_guild, p_user) on conflict do nothing;
    update economy set coins = coins + p_amount,
            daily_at = case when p_kind = 'daily' then now() else daily_at end,
            work_at = case when p_kind = 'work' then now() else work_at end
        where guild_id = p_guild and user_id = p_user
            and coalesce(case when p_kind = 'daily' then daily_at else work_at end, '-infinity') <= now() - make_interval(secs => p_seconds)
        returning coins into result;
    return result;
end $$;

-- nur der Bot (service_role) darf buchen
revoke execute on function change_coins(text, text, bigint) from public, anon, authenticated;
revoke execute on function pay_coins(text, text, text, bigint) from public, anon, authenticated;
revoke execute on function claim_coins(text, text, text, bigint, int) from public, anon, authenticated;
grant execute on function change_coins(text, text, bigint) to service_role;
grant execute on function pay_coins(text, text, text, bigint) to service_role;
grant execute on function claim_coins(text, text, text, bigint, int) to service_role;

-- Moderations-Fälle. Gibt es die Tabelle schon, werden nur fehlende Spalten ergänzt.
create table if not exists mod_logs (
    guild_id text not null,
    moderator_id text not null,
    target_id text,
    action text not null,
    reason text,
    extra_data jsonb
);
alter table mod_logs add column if not exists case_id bigint generated always as identity;
alter table mod_logs add column if not exists created_at timestamptz default now();
alter table mod_logs enable row level security;

-- Supabase soll die neuen Tabellen sofort kennen
notify pgrst, 'reload schema';
