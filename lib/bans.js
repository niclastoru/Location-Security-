// Bannen mit Hinweis auf den Entbannungsantrag und Aktionen auf Zeit
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { db } = require('./db');
const { getConfig } = require('./mod-config');

const within = (promise, ms) => Promise.race([promise, new Promise(resolve => setTimeout(resolve, ms, null))]);

// Nach dem Bann kann der Bot keine DM mehr schicken, der Knopf darin funktioniert aber weiter
async function sendNotice(supabase, guild, userId, reason, until) {
    const config = await getConfig(supabase, guild.id).catch(() => null);
    if (!config?.appeals || !guild.channels.cache.has(config.appeals)) return null;
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member || member.user.bot) return null;
    // ein neuer Bann darf neu beantragt werden
    await db(supabase.from('ban_appeals').delete().eq('guild_id', guild.id).eq('user_id', userId));
    return member.send({
        content: `🔨 You were banned from **${guild.name}**${until ? ` until <t:${Math.floor(until / 1000)}:f>` : ''}.\n**Reason:** ${reason}\n` +
            'If you think this is wrong, you can send **one** appeal.',
        components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ap_open_${guild.id}`)
            .setLabel('Appeal / check status').setEmoji('📨').setStyle(ButtonStyle.Primary))],
        allowedMentions: { parse: [] }
    });
}

async function banUser(supabase, guild, userId, { reason, by, until, options }) {
    const sending = sendNotice(supabase, guild, userId, reason, until).catch(() => null); // DMs können zu sein
    await within(sending, 3000);
    try {
        await guild.members.ban(userId, { reason: `${by}: ${reason}`.slice(0, 500), ...options });
    } catch (error) {
        sending.then(sent => sent?.delete()).catch(() => {}); // doch nicht gebannt
        throw error;
    }
}

// ===================== AUF ZEIT =====================
const saveTemp = (supabase, guildId, userId, kind, endsAt, roleId = '') => db(supabase.from('temp_actions').upsert(
    { guild_id: guildId, user_id: userId, kind, role_id: roleId, ends_at: new Date(endsAt).toISOString() },
    { onConflict: 'guild_id,user_id,kind,role_id' }));
const clearTemp = (supabase, guildId, userId, kind, roleId = '') => db(supabase.from('temp_actions').delete()
    .eq('guild_id', guildId).eq('user_id', userId).eq('kind', kind).eq('role_id', roleId));

// Erst merken, dann bannen: Sonst bliebe jemand bei einer Störung für immer gebannt
async function tempBan(supabase, guild, userId, until, options) {
    await saveTemp(supabase, guild.id, userId, 'ban', until);
    try {
        await banUser(supabase, guild, userId, { ...options, until });
    } catch (error) {
        await clearTemp(supabase, guild.id, userId, 'ban').catch(() => {});
        throw error;
    }
}

module.exports = { banUser, tempBan, saveTemp, clearTemp };
