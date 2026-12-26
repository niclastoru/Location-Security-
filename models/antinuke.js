const {
    ContainerBuilder, TextDisplayBuilder, MessageFlags, AuditLogEvent, PermissionsBitField
} = require('discord.js');

// ===================== UI =====================
const THEME = { success: [0x57F287, '✅'], error: [0xED4245, '❌'], info: [0x5865F2, '🛡️'], warn: [0xFEE75C, '🚨'] };
const card = (type, title, body) => ({
    components: [new ContainerBuilder().setAccentColor(THEME[type][0]).addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## ${THEME[type][1]} ${title}\n${String(body).slice(0, 3800)}`))],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] }
});
const reply = (message, type, title, body) => message.reply(card(type, title, body));

// ===================== DATEN =====================
async function db(query) {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
}
const getRow = (supabase, table, guildId) =>
    db(supabase.from(table).select('*').eq('guild_id', guildId).maybeSingle());

async function save(supabase, table, guildId, values) {
    const updated = await db(supabase.from(table).update(values).eq('guild_id', guildId).select());
    if (!updated.length) await db(supabase.from(table).insert({ guild_id: guildId, ...values }));
}

const PROTECTIONS = ['bot', 'admin', 'channel', 'role', 'ban', 'kick', 'webhook', 'vanity'];
const LIMITS = {
    channelcreate: ['channel_create_limit', 5], channeldelete: ['channel_delete_limit', 5],
    rolecreate: ['role_create_limit', 5], roledelete: ['role_delete_limit', 5],
    ban: ['ban_limit', 3], kick: ['kick_limit', 5]
};

// ===================== ÜBERWACHUNG =====================
const WATCH = {
    [AuditLogEvent.ChannelCreate]: ['channel', 'channelcreate'],
    [AuditLogEvent.ChannelDelete]: ['channel', 'channeldelete'],
    [AuditLogEvent.RoleCreate]: ['role', 'rolecreate'],
    [AuditLogEvent.RoleDelete]: ['role', 'roledelete'],
    [AuditLogEvent.MemberBanAdd]: ['ban', 'ban'],
    [AuditLogEvent.MemberKick]: ['kick', 'kick'],
    [AuditLogEvent.WebhookCreate]: ['webhook'],
    [AuditLogEvent.BotAdd]: ['bot'],
    [AuditLogEvent.MemberRoleUpdate]: ['admin'],
    [AuditLogEvent.RoleUpdate]: ['admin'],
    [AuditLogEvent.GuildUpdate]: ['vanity']
};

const DANGEROUS = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks', 'BanMembers', 'KickMembers'];
const history = new Map();
const punished = new Set();

// Zählt Aktionen der letzten Minute
function count(key) {
    const now = Date.now();
    const times = (history.get(key) || []).filter(t => now - t < 60000);
    times.push(now);
    history.set(key, times);
    return times.length;
}

async function punish(guild, userId, type, minutes) {
    const member = await guild.members.fetch(userId).catch(() => null);
    const reason = 'Anti-Nuke';
    // Rechte sofort entziehen (Admins können nicht getimeoutet werden)
    if (member) {
        const roles = member.roles.cache.filter(r => r.editable && r.id !== guild.id && r.permissions.any(DANGEROUS));
        if (roles.size) await member.roles.remove(roles, reason).catch(() => {});
    }
    try {
        if (type === 'kick') await member.kick(reason);
        else if (type === 'timeout') await member.timeout(minutes * 60000, reason);
        else await guild.members.ban(userId, { reason });
        return `Punishment: **${type}**`;
    } catch (error) {
        return `⚠️ Punishment **${type}** failed: ${error.message}`;
    }
}

async function check(entry, guild, supabase) {
    const watch = WATCH[entry.action];
    const userId = entry.executorId;
    if (!watch || !userId || userId === guild.ownerId || userId === guild.client.user.id) return;
    const [protection, limitType] = watch;

    // Nur die gefährlichen Änderungen zählen
    let adminRoles = [];
    if (entry.action === AuditLogEvent.MemberRoleUpdate) {
        adminRoles = (entry.changes.find(c => c.key === '$add')?.new || [])
            .filter(r => guild.roles.cache.get(r.id)?.permissions.has('Administrator'));
        if (!adminRoles.length) return;
    }
    let oldPermissions = null;
    if (entry.action === AuditLogEvent.RoleUpdate) {
        const change = entry.changes.find(c => c.key === 'permissions');
        if (!change) return;
        const before = new PermissionsBitField(BigInt(change.old));
        const after = new PermissionsBitField(BigInt(change.new));
        if (before.has('Administrator', false) || !after.has('Administrator', false)) return;
        oldPermissions = before;
    }
    if (protection === 'vanity' && !entry.changes.some(c => c.key === 'vanity_url_code')) return;

    const main = await getRow(supabase, 'antinuke', guild.id);
    if (!main?.enabled) return;
    const settings = await getRow(supabase, 'antinuke_settings', guild.id) || {};
    if (settings[`${protection}_protection`] === false) return;

    const trusted = await db(supabase.from('antinuke_trusted').select('target_id').eq('guild_id', guild.id));
    const executor = await guild.members.fetch(userId).catch(() => null);
    if (trusted.some(t => t.target_id === userId || executor?.roles.cache.has(t.target_id))) return;

    if (limitType) {
        const [column, fallback] = LIMITS[limitType];
        if (count(`${guild.id}:${userId}:${limitType}`) <= (settings[column] || fallback)) return;
    }

    // Schaden zurücknehmen
    if (protection === 'bot') await guild.members.kick(entry.targetId, 'Anti-Nuke: unapproved bot').catch(() => {});
    if (adminRoles.length) {
        const target = await guild.members.fetch(entry.targetId).catch(() => null);
        await target?.roles.remove(adminRoles.map(r => r.id), 'Anti-Nuke').catch(() => {});
    }
    if (oldPermissions) {
        await guild.roles.cache.get(entry.targetId)?.setPermissions(oldPermissions, 'Anti-Nuke').catch(() => {});
    }

    const key = `${guild.id}:${userId}`;
    if (punished.has(key)) return;
    punished.add(key);
    setTimeout(() => punished.delete(key), 60000);

    const result = await punish(guild, userId, main.punish_action || 'ban', settings.timeout_duration || 60);
    const channel = guild.channels.cache.get(settings.log_channel_id);
    await channel?.send(card('warn', 'Anti-Nuke triggered',
        `User: <@${userId}> (\`${userId}\`)\nProtection: **${protection}**\n${result}`)).catch(() => {});
}

// wird einmal aus der index.js aufgerufen
function init(client, supabase) {
    client.on('guildAuditLogEntryCreate', (entry, guild) =>
        check(entry, guild, supabase).catch(error => console.error('Anti-Nuke:', error)));
    console.log('🛡️ Anti-Nuke aktiv');
}

// ===================== BEFEHLE =====================
const command = (aliases, description, execute, ownerOnly = true) => ({
    aliases, description, category: 'Server', permissions: 'Administrator',
    async execute(message, args, context) {
        if (ownerOnly && message.author.id !== message.guild.ownerId) {
            return reply(message, 'error', 'Owner only', 'Only the server owner can change Anti-Nuke.');
        }
        return execute(message, args, context);
    }
});

async function update(message, supabase, values, info) {
    await save(supabase, 'antinuke_settings', message.guild.id, values);
    return reply(message, 'success', 'Saved', info);
}

const subCommands = {
    antinukelog: command(['anlog', 'antinuke-log'], 'Set Anti-Nuke log channel', (message, args, { supabase }) => {
        const channel = message.mentions.channels.first();
        if (!channel?.isTextBased()) return reply(message, 'error', 'No Channel', '`!antinukelog #channel`');
        return update(message, supabase, { log_channel_id: channel.id }, `Log channel: ${channel}`);
    }),

    antinukepunishment: command(['anpunish', 'antinuke-punish'], 'Set punishment (ban/kick/timeout)', async (message, args, { supabase }) => {
        const type = args[0]?.toLowerCase();
        if (!['ban', 'kick', 'timeout'].includes(type)) return reply(message, 'error', 'Invalid', '`!antinukepunishment <ban|kick|timeout>`');
        await save(supabase, 'antinuke', message.guild.id, { punish_action: type });
        return reply(message, 'success', 'Saved', `Punishment: **${type}**`);
    }),

    antinuketimeout: command(['antimeout', 'an-timeout'], 'Set timeout duration (minutes)', (message, args, { supabase }) => {
        const minutes = Number(args[0]);
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 40320) return reply(message, 'error', 'Invalid', '`!antinuketimeout <1-40320>`');
        return update(message, supabase, { timeout_duration: minutes }, `Timeout: **${minutes} minutes**`);
    }),

    antinukeprotection: command(['anprotect', 'an-protection'], 'Toggle protections', (message, args, { supabase }) => {
        const type = args[0]?.toLowerCase();
        const state = args[1]?.toLowerCase();
        if (!PROTECTIONS.includes(type) || !['on', 'off'].includes(state)) {
            return reply(message, 'error', 'Invalid', `\`!antinukeprotection <${PROTECTIONS.join('|')}> <on|off>\``);
        }
        return update(message, supabase, { [`${type}_protection`]: state === 'on' }, `${type}: **${state}**`);
    }),

    antinukelimits: command(['anlimit', 'an-limits'], 'Show or set limits per minute', async (message, args, { supabase }) => {
        const type = args[0]?.toLowerCase();
        if (!type) {
            const settings = await getRow(supabase, 'antinuke_settings', message.guild.id);
            return reply(message, 'info', 'Limits per minute', Object.entries(LIMITS)
                .map(([name, [column, fallback]]) => `${name}: **${settings?.[column] || fallback}**`).join('\n'));
        }
        if (message.author.id !== message.guild.ownerId) return reply(message, 'error', 'Owner only', 'Only the owner can change limits.');
        const value = Number(args[1]);
        if (!Object.hasOwn(LIMITS, type) || !Number.isInteger(value) || value < 1 || value > 50) {
            return reply(message, 'error', 'Invalid', `\`!antinukelimits <${Object.keys(LIMITS).join('|')}> <1-50>\``);
        }
        return update(message, supabase, { [LIMITS[type][0]]: value }, `${type}: **${value}** per minute`);
    }, false),

    antinukewhitelist: command(['anwl'], 'Manage trusted users and roles', async (message, args, { supabase }) => {
        const action = args[0]?.toLowerCase();
        const guildId = message.guild.id;
        if (action === 'list') {
            const rows = await db(supabase.from('antinuke_trusted').select('*').eq('guild_id', guildId));
            return reply(message, 'info', 'Whitelist',
                rows.map(r => (r.is_role ? `<@&${r.target_id}>` : `<@${r.target_id}>`)).join('\n') || 'Empty.');
        }
        const match = args[1]?.match(/^(?:<@(!|&)?)?(\d{17,20})>?$/);
        if (!['add', 'remove'].includes(action) || !match) {
            return reply(message, 'error', 'Invalid', '`!antinukewhitelist <add|remove|list> @User/@Role`');
        }
        const id = match[2];
        await db(supabase.from('antinuke_trusted').delete().eq('guild_id', guildId).eq('target_id', id));
        if (action === 'add') {
            await db(supabase.from('antinuke_trusted').insert({ guild_id: guildId, target_id: id, is_role: match[1] === '&' }));
        }
        return reply(message, 'success', 'Whitelist', `${action === 'add' ? 'Added' : 'Removed'}: \`${id}\``);
    }),

    antinukestatus: command(['anstatus', 'an-status'], 'Show Anti-Nuke status', async (message, args, { supabase }) => {
        const main = await getRow(supabase, 'antinuke', message.guild.id);
        const s = await getRow(supabase, 'antinuke_settings', message.guild.id) || {};
        const me = message.guild.members.me;
        return reply(message, 'info', 'Anti-Nuke System', [
            `Status: **${main?.enabled ? 'ENABLED' : 'DISABLED'}**`,
            `Punishment: **${main?.punish_action || 'ban'}** • Timeout: ${s.timeout_duration || 60} min`,
            `Log: ${s.log_channel_id ? `<#${s.log_channel_id}>` : 'not set'}`,
            '',
            PROTECTIONS.map(p => `${s[`${p}_protection`] === false ? '🔴' : '🟢'} ${p}`).join('  '),
            '',
            me.permissions.has('ViewAuditLog') ? '✅ I can read the audit log' : '❌ I need **View Audit Log**',
            '-# My role must be above the roles of your admins.'
        ].join('\n'));
    }, false),

    antinukehelp: command(['anhelp', 'an-help'], 'Show Anti-Nuke commands', message =>
        reply(message, 'info', 'Anti-Nuke Commands', [
            '`!antinuke on [ban|kick|timeout]` / `!antinuke off`',
            '`!antinukelog #channel`', '`!antinukepunishment <ban|kick|timeout>`',
            '`!antinuketimeout <minutes>`', '`!antinukeprotection <type> <on|off>`',
            '`!antinukelimits [type] [number]`', '`!antinukewhitelist <add|remove|list>`',
            '`!antinukestatus`'
        ].join('\n')), false)
};

module.exports = { category: 'Server', subCommands, init };
