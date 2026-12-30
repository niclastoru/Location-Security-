// Prüft Texte, die der Bot anderen zeigt. Ergebnis: Fehlermeldung oder null.
const { db } = require('./db');

async function checkText(supabase, guildId, ...texts) {
    const all = texts.filter(Boolean).join(' ').toLowerCase();
    if (/https?:|www\.|discord(\.gg|\.com|app\.com)|\.gg\//.test(all)) return 'Links are not allowed here.';
    const words = all.split(/[^\p{L}\p{N}]+/u);
    const blocked = await db(supabase.from('wordfilter').select('word').eq('guild_id', guildId));
    return blocked.some(({ word }) => words.includes(word)) ? 'Your text contains a word that is not allowed on this server.' : null;
}

module.exports = { checkText };
