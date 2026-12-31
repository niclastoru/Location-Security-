// Einstellungen der Mod-Werkzeuge. Tabelle: supabase/mod_tools.sql
const { createStore } = require('./config-store');

const defaults = () => ({
    warnSteps: [], // { count, action, ms }
    modules: { // AutoMod
        invites: { on: false }, links: { on: false, allow: ['tenor.com', 'giphy.com'] },
        caps: { on: false, percent: 70 }, emojis: { on: false, limit: 8 }
    },
    automodAction: 'delete', automodIgnore: [], automodLog: null,
    modroles: {}, // Rolle -> { Bereich: Tageslimit }
    modmail: null, // { category, log, role, blocked }
    appeals: null, // Channel
    backup: { auto: false },
    invites: { channel: null, coins: 0, minAge: 7, roles: [] }, // models/invites.js
    img: null, // Bild-Rechte, siehe models/img.js
    report: null, reportSent: null,
    webRoles: {} // Dashboard-Zugang fürs Team: Rolle -> [Bereiche], siehe lib/web-access.js
});
const store = createStore({ name: 'Mod-Werkzeuge', table: 'mod_config', defaults, fromOldTables: async () => defaults() });

// Speichert und antwortet verständlich, wenn die Tabelle fehlt. edit(config) gibt den Antworttext zurück.
async function change(message, supabase, reply, title, edit) {
    let text;
    try {
        text = await store.updateConfig(supabase, message.guild.id, edit);
    } catch (error) {
        console.error('Mod-Werkzeuge speichern:', error.message);
        return reply(message, 'error', 'Not Saved', error.missingTable
            ? 'Please run `supabase/mod_tools.sql` in Supabase first.' : 'The database is not answering. Nothing was changed.');
    }
    return reply(message, 'success', title, text);
}

module.exports = { getConfig: store.getConfig, updateConfig: store.updateConfig, change };
