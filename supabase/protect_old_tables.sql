-- Schützt alte Tabellen, die der Bot nicht mehr benutzt, und entfernt die offene Regel. Daten bleiben unverändert.
do $$
declare name text;
begin
    foreach name in array array[
        'bodycount', 'embed_fields', 'embed_templates', 'inventory', 'level_notifications', 'log_settings', 'logged_events',
        'martyr_status', 'playlists', 'shop_items', 'starboard', 'ticket_panels_v2', 'tictactoe_games', 'users'
    ] loop
        if to_regclass('public.' || name) is not null then
            execute format('alter table public.%I enable row level security', name);
        end if;
    end loop;
end $$;
drop policy if exists "Allow all" on public.custom_prefixes;

-- Kontrolle: Es sollte keine Zeile erscheinen
select tablename as tabelle, 'ohne Schutz' as problem from pg_tables where schemaname = 'public' and not rowsecurity
union all
select tablename, 'offene Regel: ' || policyname from pg_policies where schemaname = 'public'
order by tabelle;
