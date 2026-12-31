-- Prüft nur, ändert nichts: Welche Tabellen des Bots fehlen, und welche sind ungeschützt (RLS aus)?
select t.name as tabelle, case when p.tablename is null then 'FEHLT' else 'UNGESCHÜTZT' end as problem
from unnest(array[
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
]) as t(name)
left join pg_tables p on p.schemaname = 'public' and p.tablename = t.name
where p.tablename is null or not p.rowsecurity
order by problem, tabelle;
