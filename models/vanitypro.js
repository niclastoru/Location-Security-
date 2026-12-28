const { ContainerBuilder, TextDisplayBuilder, MessageFlags, AuditLogEvent, PermissionFlagsBits: P, Events } = require('discord.js');

// ===================== UI =====================
const card = (color, content) => ({
    components: [new ContainerBuilder().setAccentColor(color)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(content.slice(0, 3800)))],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] }
});
const reply = (message, ok, content) => message.reply(card(ok ? 0x57F287 : 0xED4245, content));

// ===================== DATEN =====================
async function getConfig(supabase, guildId) {
    const { data, error } = await supabase.from('vanity_protect').select('*').eq('guild_id', guildId).limit(1);
    if (error) throw new Error(error.message);
    return { guild_id: guildId, enabled: false, whitelist: [], log_channel_id: null, ...data[0] };
}
async function saveConfig(supabase, config) {
    const { error } = await supabase.from('vanity_protect').upsert(config, { onConflict: 'guild_id' });
    if (error) throw new Error(error.message);
}

// ===================== SCHUTZ =====================
async function protect(entry, guild, supabase) {
    if (entry.action !== AuditLogEvent.GuildUpdate) return;
    const change = entry.changes.find(c => c.key === 'vanity_url_code');
    const userId = entry.executorId;
    if (!change || !userId || userId === guild.ownerId || userId === guild.client.user.id) return;

    const config = await getConfig(supabase, guild.id);
    if (!config.enabled) return;
    const member = await guild.members.fetch(userId).catch(() => null);
    if (config.whitelist.some(id => id === userId || member?.roles.cache.has(id))) return;

    let action = '🔨 Banned';
    try {
        await guild.members.ban(userId, { reason: 'VanityPro: unauthorized vanity change' });
    } catch {
        // Ban nicht möglich: wenigstens alle erreichbaren Rollen entziehen
        const roles = member?.roles.cache.filter(r => r.editable && r.id !== guild.id);
        const removed = roles?.size ? await member.roles.remove(roles).then(() => roles.size).catch(() => 0) : 0;
        action = `⚠️ Ban failed (my role is too low). Removed ${removed} role(s).`;
    }

    const alert = card(0xED4245, `## 🚨 Vanity changed\n**By:** <@${userId}> (\`${userId}\`)\n**Old:** \`discord.gg/${change.old || '-'}\`\n**New:** \`discord.gg/${change.new || '-'}\`\n${action}\n\n**Restore it now:** Server Settings → Custom Invite Link → \`${change.old || '-'}\``);
    const owner = await guild.fetchOwner();
    await Promise.allSettled([owner.send(alert), guild.channels.cache.get(config.log_channel_id)?.send(alert)]);
}

// wird von index.js beim Laden aufgerufen
function init(client, supabase) {
    client.on(Events.GuildAuditLogEntryCreate, (entry, guild) =>
        protect(entry, guild, supabase).catch(error => console.error('VanityPro:', error.message)));
}

// ===================== COMMAND =====================
// Rollen, die die Vanity ändern dürfen
const riskyRoles = guild => guild.roles.cache
    .filter(r => !r.managed && r.permissions.any([P.Administrator, P.ManageGuild]))
    .map(String).join(' ') || 'none';

async function execute(message, args, { supabase }) {
    const { guild, author } = message;
    if (author.id !== guild.ownerId) return reply(message, false, '❌ Only the server owner can use VanityPro.');

    const config = await getConfig(supabase, guild.id);
    const action = args[0]?.toLowerCase() || 'on';

    if (action === 'on') {
        if (!guild.members.me.permissions.has([P.ViewAuditLog, P.BanMembers])) {
            return reply(message, false, '❌ I need **View Audit Log** and **Ban Members**.');
        }
        config.enabled = true;
        config.log_channel_id = message.channel.id;
        await saveConfig(supabase, config);
        return reply(message, true, `## 🛡️ VanityPro enabled\nAlerts go to ${message.channel} and your DMs.\n\n**Roles that can change the vanity:** ${riskyRoles(guild)}\n-# Move my role above them, otherwise I cannot ban.\n-# Whitelist: \`vanitypro wl add @User\``);
    }
    if (action === 'off') {
        config.enabled = false;
        await saveConfig(supabase, config);
        return reply(message, true, '✅ VanityPro disabled.');
    }
    if (action === 'wl') {
        const sub = args[1]?.toLowerCase();
        const id = args[2]?.match(/^(?:<@[!&]?)?(\d{17,20})>?$/)?.[1];
        if (['add', 'remove'].includes(sub) && id) {
            config.whitelist = config.whitelist.filter(x => x !== id);
            if (sub === 'add') config.whitelist.push(id);
            await saveConfig(supabase, config);
            return reply(message, true, `✅ Whitelist ${sub === 'add' ? 'added' : 'removed'}: \`${id}\``);
        }
        const list = config.whitelist.map(x => (guild.roles.cache.has(x) ? `<@&${x}>` : `<@${x}>`)).join('\n');
        return reply(message, true, `## Whitelist\n${list || 'Empty.'}\n-# vanitypro wl add/remove @User or @Role`);
    }
    return reply(message, true, `## 🛡️ VanityPro\nStatus: **${config.enabled ? 'ON' : 'OFF'}**\n\n\`vanitypro\` • \`vanitypro off\` • \`vanitypro wl add/remove/list\``);
}

module.exports = {
    category: 'Server',
    init,
    subCommands: {
        vanitypro: { aliases: ['vpro'], description: 'Protect the vanity URL', category: 'Server', execute }
    }
};
