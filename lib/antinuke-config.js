const { read, createStore } = require('./config-store');

// Einstellungen des Anti-Nuke. Tabelle: supabase/antinuke_config.sql
// Gibt es dort noch keinen Eintrag, gelten die Einstellungen aus den alten Tabellen weiter.

// Schutz -> [Schwelle, Beschreibung]. Ab "Schwelle" Aktionen in 60 Sekunden wird bestraft.
const MODULES = {
    ban: [3, 'Mass bans'],
    kick: [3, 'Mass kicks and prune'],
    role: [3, 'Creating or deleting roles'],
    channel: [3, 'Creating or deleting channels'],
    emoji: [5, 'Deleting emojis and stickers'],
    webhook: [3, 'Creating webhooks'],
    botadd: [1, 'Adding bots'],
    permissions: [1, 'Giving out dangerous permissions'],
    vanity: [1, 'Changing the vanity URL']
};
const PUNISHMENTS = ['ban', 'kick', 'stripstaff', 'timeout', 'warn'];

const defaults = () => ({
    enabled: false, log: null, timeout: 60, restore: true, commands: false,
    watched: ['Administrator'], admins: [], trusted: [],
    modules: Object.fromEntries(Object.entries(MODULES).map(([name, [threshold]]) => [name, { on: true, threshold, do: 'ban' }]))
});

// Früher galt ein Limit als erlaubt (5 = die 6. Aktion löst aus), jetzt löst die Schwelle selbst aus
function convert(main, old, trusted) {
    const config = defaults();
    config.enabled = Boolean(main?.enabled);
    config.log = old?.log_channel_id || null;
    config.timeout = old?.timeout_duration || 60;
    config.trusted = (trusted || []).map(t => ({ id: t.target_id, role: Boolean(t.is_role) }));
    const { modules } = config;
    for (const m of Object.values(modules)) m.do = PUNISHMENTS.includes(main?.punish_action) ? main.punish_action : 'ban';
    if (!main) return config; // nie eingerichtet

    modules.emoji.on = false; // gab es noch nicht, soll nicht ungefragt bestrafen
    modules.webhook.threshold = 1;
    const names = { bot: 'botadd', admin: 'permissions' };
    for (const name of ['bot', 'admin', 'channel', 'role', 'ban', 'kick', 'webhook', 'vanity']) {
        modules[names[name] || name].on = old?.[`${name}_protection`] !== false;
    }
    modules.ban.threshold = (old?.ban_limit || 3) + 1;
    modules.kick.threshold = (old?.kick_limit || 5) + 1;
    modules.channel.threshold = Math.min(old?.channel_create_limit || 5, old?.channel_delete_limit || 5) + 1;
    modules.role.threshold = Math.min(old?.role_create_limit || 5, old?.role_delete_limit || 5) + 1;
    return config;
}

async function fromOldTables(supabase, guildId) {
    const [main, old, trusted] = await Promise.all([
        read(supabase.from('antinuke').select('*').eq('guild_id', guildId).maybeSingle()),
        read(supabase.from('antinuke_settings').select('*').eq('guild_id', guildId).maybeSingle()),
        read(supabase.from('antinuke_trusted').select('*').eq('guild_id', guildId))
    ]);
    return convert(main, old, trusted);
}

module.exports = {
    MODULES, PUNISHMENTS, ...createStore({ name: 'Anti-Nuke', table: 'antinuke_config', defaults, fromOldTables })
};
