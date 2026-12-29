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
const FRESH = 60000;

const defaults = () => ({
    enabled: false, log: null, timeout: 60, restore: true, commands: false,
    watched: ['Administrator'], admins: [], trusted: [],
    modules: Object.fromEntries(Object.entries(MODULES).map(([name, [threshold]]) => [name, { on: true, threshold, do: 'ban' }]))
});

async function read(query) {
    const { data, error } = await query;
    if (!error) return data;
    if (['42P01', 'PGRST205'].includes(error.code)) return null; // Tabelle fehlt
    throw new Error(error.message);
}

// Früher galt ein Limit als erlaubt (5 = die 6. Aktion löst aus), jetzt löst die Schwelle selbst aus
function fromOldTables(main, old, trusted) {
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

async function load(supabase, guildId) {
    const row = await read(supabase.from('antinuke_config').select('config').eq('guild_id', guildId).maybeSingle());
    if (row) {
        const base = defaults();
        return { ...base, ...row.config, modules: { ...base.modules, ...row.config.modules } };
    }
    const [main, old, trusted] = await Promise.all([
        read(supabase.from('antinuke').select('*').eq('guild_id', guildId).maybeSingle()),
        read(supabase.from('antinuke_settings').select('*').eq('guild_id', guildId).maybeSingle()),
        read(supabase.from('antinuke_trusted').select('*').eq('guild_id', guildId))
    ]);
    return fromOldTables(main, old, trusted);
}

const cache = new Map(); // guildId -> { config, until }

// Bei einer Störung der Datenbank schützt der Bot mit dem letzten bekannten Stand weiter
async function getConfig(supabase, guildId) {
    const cached = cache.get(guildId);
    if (cached && cached.until > Date.now()) return cached.config;
    try {
        const config = await load(supabase, guildId);
        cache.set(guildId, { config, until: Date.now() + FRESH });
        return config;
    } catch (error) {
        if (!cached) throw error;
        console.error('Anti-Nuke: Datenbank antwortet nicht, nutze letzten Stand:', error.message);
        cached.until = Date.now() + FRESH;
        return cached.config;
    }
}

// change(config) ändert eine Kopie; erst nach dem Speichern gilt sie. Änderungen laufen nacheinander.
const writing = new Map();
function updateConfig(supabase, guildId, change) {
    const job = (writing.get(guildId) || Promise.resolve()).catch(() => {}).then(async () => {
        const config = structuredClone(await load(supabase, guildId));
        const result = change(config);
        const { error } = await supabase.from('antinuke_config')
            .upsert({ guild_id: guildId, config, updated_at: new Date().toISOString() }, { onConflict: 'guild_id' });
        if (error) throw Object.assign(new Error(error.message), { missingTable: ['42P01', 'PGRST205'].includes(error.code) });
        cache.set(guildId, { config, until: Date.now() + FRESH });
        return result;
    });
    writing.set(guildId, job);
    return job;
}

module.exports = { MODULES, PUNISHMENTS, getConfig, updateConfig };
