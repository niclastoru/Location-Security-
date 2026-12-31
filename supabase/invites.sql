-- Einmal in einem LEEREN Tab im Supabase SQL-Editor ausführen (Einladungs-Tracker).
create table if not exists invite_joins (
    guild_id text not null,
    user_id text not null,
    inviter_id text, -- leer: nicht feststellbar
    code text,
    fake boolean not null default false,
    has_left boolean not null default false,
    confirmed boolean not null default false, -- nach einem Tag, dann gibt es die Belohnung
    joined_at timestamptz not null default now(),
    primary key (guild_id, user_id)
);
create index if not exists invite_joins_inviter on invite_joins (guild_id, inviter_id);
create index if not exists invite_joins_open on invite_joins (joined_at) where not confirmed;
create table if not exists invite_bonus (
    guild_id text not null,
    user_id text not null,
    amount int not null default 0,
    primary key (guild_id, user_id)
);
alter table invite_joins enable row level security;
alter table invite_bonus enable row level security;

-- Rangliste oder nur ein Nutzer: [{ user_id, total, active, gone, fake, bonus, confirmed }]
create or replace function invite_stats(p_guild text, p_user text, p_limit int)
returns jsonb language sql stable set search_path = public as $$
    select coalesce(jsonb_agg(s order by s.total desc, s.user_id), '[]'::jsonb) from (
        select coalesce(j.inviter_id, b.user_id) as user_id, coalesce(j.active, 0) + coalesce(b.amount, 0) as total,
            coalesce(j.active, 0) as active, coalesce(j.gone, 0) as gone, coalesce(j.fake, 0) as fake,
            coalesce(b.amount, 0) as bonus, coalesce(j.confirmed, 0) + coalesce(b.amount, 0) as confirmed
        from (
            select inviter_id, count(*) filter (where not fake and not has_left) as active, count(*) filter (where not fake and has_left) as gone,
                count(*) filter (where fake) as fake, count(*) filter (where confirmed and not fake and not has_left) as confirmed
            from invite_joins where guild_id = p_guild and inviter_id is not null and (p_user is null or inviter_id = p_user) group by inviter_id
        ) j full join (
            select user_id, amount from invite_bonus where guild_id = p_guild and (p_user is null or user_id = p_user)
        ) b on b.user_id = j.inviter_id
        order by total desc, user_id limit p_limit
    ) s
$$;
create or replace function add_invite_bonus(p_guild text, p_user text, p_amount int)
returns void language sql set search_path = public as $$
    insert into invite_bonus as b (guild_id, user_id, amount) values (p_guild, p_user, p_amount)
        on conflict (guild_id, user_id) do update set amount = b.amount + excluded.amount
$$;
revoke execute on function invite_stats(text, text, int) from public, anon, authenticated;
revoke execute on function add_invite_bonus(text, text, int) from public, anon, authenticated;
grant execute on function invite_stats(text, text, int) to service_role;
grant execute on function add_invite_bonus(text, text, int) to service_role;

notify pgrst, 'reload schema';
