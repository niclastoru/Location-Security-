// Einstellungen eines Servers als JSON in einer Tabelle (guild_id, config, updated_at), mit Zwischenspeicher
const FRESH = 60000;
const MISSING = ['42P01', 'PGRST205']; // Tabelle fehlt

async function read(query) {
    const { data, error } = await query;
    if (!error) return data;
    if (MISSING.includes(error.code)) return null;
    throw new Error(error.message);
}

// defaults(): Vorgaben; fromOldTables(supabase, guildId): gilt, solange nichts Neues gespeichert ist
function createStore({ name, table, defaults, fromOldTables }) {
    async function load(supabase, guildId) {
        const row = await read(supabase.from(table).select('config').eq('guild_id', guildId).maybeSingle());
        if (!row) return fromOldTables(supabase, guildId);
        const base = defaults();
        return { ...base, ...row.config, modules: { ...base.modules, ...row.config.modules } };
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
            console.error(`${name}: Datenbank antwortet nicht, nutze letzten Stand:`, error.message);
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
            const { error } = await supabase.from(table)
                .upsert({ guild_id: guildId, config, updated_at: new Date().toISOString() }, { onConflict: 'guild_id' });
            if (error) throw Object.assign(new Error(error.message), { missingTable: MISSING.includes(error.code) });
            cache.set(guildId, { config, until: Date.now() + FRESH });
            return result;
        });
        writing.set(guildId, job);
        return job;
    }

    return { getConfig, updateConfig };
}

module.exports = { read, createStore };
