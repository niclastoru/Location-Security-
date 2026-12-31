-- ERST ausführen, wenn !daily funktioniert (dann nutzt der Bot den richtigen Schlüssel).
-- Schaltet den Zugriffsschutz (RLS) für alle Tabellen des Bots ein. Daten bleiben unverändert.
do $$
declare name text;
begin
    foreach name in array array[
'afk_users', 'antinuke_config', 'antinuke_settings', 'antinuke_trusted', 'antiraid', 'antiraid_config', 'autoresponder', 'autorole',
'blacklist', 'booster_roles', 'booster_settings', 'booster_shares', 'channel_names', 'counting_channels',
'counting_settings', 'counting_stats', 'custom_prefixes', 'derank_history', 'disabled_commands', 'economy', 'economy_cooldowns', 'economy_role_shop',
'giveaways', 'guild_whitelist', 'hard_bans', 'jail_settings', 'level_roles', 'leveling_settings',
'log_channels', 'match_choices', 'match_config', 'match_pairs', 'match_profiles', 'profile_cards', 'quote_gallery', 'quote_likes', 'marriages', 'invite_bonus', 'invite_joins', 'mod_config', 'mod_quota', 'modmail_sessions', 'ban_appeals', 'server_backups', 'server_lockdowns', 'temp_actions', 'message_stats', 'mod_logs', 'reaction_roles', 'reminders', 'server_languages',
'settings', 'staff_roles', 'staff_whitelist', 'starboard_settings', 'sticky_messages', 'team_hierarchy',
'team_join', 'team_log_channels', 'ticket_counter', 'ticket_notes', 'ticket_panel_config', 'ticket_panels',
'ticket_settings', 'ticket_snippets', 'tickets', 'uprank_history', 'user_levels', 'vanity_protect',
'vanity_role', 'voice_stats', 'voicemaster_channels', 'voicemaster_config', 'warns', 'welcome_messages',
'welcome_scripts', 'wordfilter'
    ] loop
        if to_regclass('public.' || name) is not null then
            execute format('alter table public.%I enable row level security', name);
        end if;
    end loop;
end $$;

-- Kontrolle: Es sollte keine Zeile erscheinen
select tablename as tabelle, 'ohne Schutz' as problem from pg_tables where schemaname = 'public' and not rowsecurity
union all
select tablename, 'offene Regel: ' || policyname from pg_policies where schemaname = 'public'
order by tabelle;
