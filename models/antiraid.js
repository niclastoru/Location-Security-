const { Events } = require('discord.js');
const { db } = require('../lib/db');

const joins = new Map(); // guildId -> [{ id, at }]
const settings = new Map(); // guildId -> { row, until }

async function getSettings(supabase, guildId) {
    const cached = settings.get(guildId);
    if (cached && cached.until > Date.now()) return cached.row;
    const row = await db(supabase.from('antiraid').select('enabled, join_limit, time_window')
        .eq('guild_id', guildId).maybeSingle());
    settings.set(guildId, { row, until: Date.now() + 60000 });
    return row;
}

// Treten mehr als join_limit Nutzer in time_window Sekunden bei, werden alle aus dieser Welle gekickt
async function handleJoin(member, supabase) {
    if (member.user.bot) return; // Bots prüft Anti-Nuke
    const { guild } = member;
    const now = Date.now();
    // vor dem Datenbankzugriff eintragen, damit gleichzeitige Beitritte zählen
    const all = [...(joins.get(guild.id) || []).filter(j => now - j.at < 3600000), { id: member.id, at: now }];
    joins.set(guild.id, all);

    const config = await getSettings(supabase, guild.id);
    if (!config?.enabled) return;
    const limit = config.join_limit || 5;
    const windowMs = (config.time_window || 10) * 1000;
    const wave = (joins.get(guild.id) || []).filter(j => now - j.at < windowMs);
    if (wave.length <= limit) return;

    for (const join of wave) {
        if (join.kicked) continue;
        join.kicked = true;
        await guild.members.kick(join.id, 'Anti-Raid').catch(error => console.error('Anti-Raid:', error.message));
    }
}

function init(client, supabase) {
    client.on(Events.GuildMemberAdd, member =>
        handleJoin(member, supabase).catch(error => console.error('Anti-Raid:', error.message)));
}

module.exports = { init, handleJoin, clearCache: guildId => settings.delete(guildId) };
