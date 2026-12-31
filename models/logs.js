const {
    ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SectionBuilder, ThumbnailBuilder,
    MessageFlags, AuditLogEvent, ChannelType, Events
} = require('discord.js');

const TYPES = ['all', 'message', 'member', 'voice', 'moderation', 'server'];
const RED = 0xED4245, GREEN = 0x57F287, YELLOW = 0xFEE75C, BLUE = 0x5865F2;

const logChannels = new Map(); // guildId -> { typ: channelId }
let botClient = null;

// ===================== UI =====================
const text = content => new TextDisplayBuilder().setContent(String(content).slice(0, 3800));

function card(color, title, body, { footer, thumbnail } = {}) {
    const box = new ContainerBuilder().setAccentColor(color);
    const head = text(`### ${title}\n${body}`);
    if (thumbnail) {
        box.addSectionComponents(new SectionBuilder().addTextDisplayComponents(head)
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnail)));
    } else {
        box.addTextDisplayComponents(head);
    }
    return box
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(text(`-# ${footer ? `${footer} • ` : ''}<t:${Math.floor(Date.now() / 1000)}:f>`));
}
// Logs dürfen niemanden pingen
const v2 = box => ({ components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
const reply = (message, color, title, body) => message.reply(v2(card(color, title, body)));

async function sendLog(guild, category, color, title, body, { userId, thumbnail } = {}) {
    if (!guild) return;
    const config = logChannels.get(guild.id);
    const id = config?.[category] || config?.all;
    // Invite-Events liefern nur eine Teil-Guild
    const channel = id && botClient?.channels.cache.get(id);
    if (!channel) return;
    await channel.send(v2(card(color, title, body, { footer: userId ? `User ID: ${userId}` : null, thumbnail })))
        .catch(error => console.error('Log send:', error.message));
}

const quote = value => (value ? value.slice(0, 1500).replace(/\n/g, '\n> ') : '*No content*');
const channelType = c => ({ [ChannelType.GuildText]: 'Text', [ChannelType.GuildVoice]: 'Voice', [ChannelType.GuildCategory]: 'Category' }[c.type] || 'Other');
const avatar = user => user.displayAvatarURL({ size: 128 });

// ===================== DATENBANK =====================
function init(client, supabase) {
    botClient = client;

    client.once(Events.ClientReady, async () => {
        const { data, error } = await supabase.from('log_channels').select('*');
        if (error) return console.error('Logs laden:', error.message);
        for (const row of data) {
            const config = logChannels.get(row.guild_id) || {};
            config[row.type] = row.channel_id;
            logChannels.set(row.guild_id, config);
        }
        console.log(`📋 ${data.length} Log-Channels geladen`);
    });

    // Kicks und Timeouts kommen nur über das Audit-Log
    client.on(Events.GuildAuditLogEntryCreate, async (entry, guild) => {
        try {
            const timeout = entry.action === AuditLogEvent.MemberUpdate &&
                entry.changes.find(c => c.key === 'communication_disabled_until');
            if (entry.action !== AuditLogEvent.MemberKick && !timeout) return;

            const user = await client.users.fetch(entry.targetId);
            const by = `**Moderator:** <@${entry.executorId}>\n**Reason:** ${entry.reason || 'No reason provided'}`;
            if (!timeout) return logEvent.memberKick(guild, user, `<@${entry.executorId}>`, entry.reason);
            await sendLog(guild, 'moderation', YELLOW, timeout.new ? '⏱️ Timeout Given' : '✅ Timeout Removed',
                `**User:** ${user.tag}\n${by}${timeout.new ? `\n**Until:** <t:${Math.floor(Date.parse(timeout.new) / 1000)}:f>` : ''}`,
                { userId: user.id });
        } catch (error) {
            console.error('Audit log:', error.message);
        }
    });
}

async function setChannel(supabase, guildId, type, channelId) {
    let query = supabase.from('log_channels').delete().eq('guild_id', guildId);
    if (type) query = query.eq('type', type);
    const { error } = await query;
    if (error) throw new Error(error.message);

    if (channelId) {
        const result = await supabase.from('log_channels').insert({ guild_id: guildId, type, channel_id: channelId });
        if (result.error) throw new Error(result.error.message);
    }
    if (!type) return logChannels.delete(guildId);
    const config = logChannels.get(guildId) || {};
    if (channelId) config[type] = channelId;
    else delete config[type];
    logChannels.set(guildId, config);
}

// ===================== COMMANDS =====================
const command = (description, aliases, execute) =>
    ({ description, aliases, permissions: 'Administrator', category: 'Logs', execute });

async function disable(message, type, supabase) {
    if (!TYPES.includes(type)) return reply(message, RED, '❌ Invalid Type', TYPES.map(t => `\`${t}\``).join(' '));
    await setChannel(supabase, message.guild.id, type);
    return reply(message, GREEN, '✅ Logging Disabled', `**${type}** disabled.`);
}
async function reset(message, supabase) {
    await setChannel(supabase, message.guild.id);
    return reply(message, GREEN, '✅ Logs Reset', 'All log settings deleted.');
}

const subCommands = {
    logs: command('Show or set log channels', ['log', 'logchannel'], async (message, args, { supabase }) => {
        const type = args[0]?.toLowerCase();
        if (type === 'disable') return disable(message, args[1]?.toLowerCase(), supabase);
        if (type === 'reset') return reset(message, supabase);

        const channel = message.mentions.channels.first();
        if (TYPES.includes(type) && channel?.isTextBased()) {
            await setChannel(supabase, message.guild.id, type, channel.id);
            return reply(message, GREEN, '✅ Log Channel Set', `${channel} → **${type}**`);
        }
        const config = logChannels.get(message.guild.id) || {};
        const list = TYPES.map(t => `**${t}:** ${config[t] ? `<#${config[t]}>` : (config.all ? '↪️ all' : '❌ off')}`);
        return reply(message, BLUE, '📋 Log Settings',
            `${list.join('\n')}\n\n\`!logs <type> #channel\`\n\`!logs disable <type>\`\n\`!logs reset\``);
    }),
    'logs-disable': command('Disable a log type', ['logsoff', 'disablelog'], (message, args, { supabase }) =>
        disable(message, args[0]?.toLowerCase(), supabase)),
    'logs-reset': command('Reset all logs', ['logreset', 'resetlogs'], (message, args, { supabase }) => reset(message, supabase))
};

// ===================== LOG EVENTS (von index.js aufgerufen) =====================
const logEvent = {
    messageDelete: async message => {
        if (!message.guild || message.author?.bot) return;
        const files = message.attachments?.map(a => `[${a.name}](${a.url})`).join('\n');
        await sendLog(message.guild, 'message', RED, '🗑️ Message Deleted',
            `**Author:** ${message.author?.tag || 'Unknown (old message)'}\n**Channel:** ${message.channel}\n> ${quote(message.content)}${files ? `\n**Attachments:**\n${files}` : ''}`,
            { userId: message.author?.id });
    },
    messageEdit: async (oldMessage, newMessage) => {
        const { author, guild } = newMessage;
        if (!guild || !author || author.bot || !newMessage.editedTimestamp || oldMessage.content === newMessage.content) return;
        await sendLog(guild, 'message', YELLOW, '✏️ Message Edited',
            `**Author:** ${author.tag}\n**Channel:** ${newMessage.channel} • [Jump](${newMessage.url})\n**Before:**\n> ${quote(oldMessage.content)}\n**After:**\n> ${quote(newMessage.content)}`,
            { userId: author.id });
    },
    messageDeleteBulk: (messages, channel) =>
        sendLog(channel.guild, 'message', RED, '🗑️ Bulk Delete', `**${messages.size}** messages deleted in ${channel}`),

    memberJoin: member => sendLog(member.guild, 'member', GREEN, '📥 Member Joined',
        `**User:** ${member} (${member.user.tag})\n**Account created:** <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>\n**Members:** ${member.guild.memberCount}`,
        { userId: member.id, thumbnail: avatar(member.user) }),
    memberLeave: member => sendLog(member.guild, 'member', RED, '📤 Member Left',
        `**User:** ${member.user.tag}\n**Roles:** ${member.roles.cache.filter(r => r.id !== member.guild.id).map(r => r.name).join(', ') || 'None'}\n**Members:** ${member.guild.memberCount}`,
        { userId: member.id, thumbnail: avatar(member.user) }),
    memberNicknameChange: async (oldMember, newMember) => {
        if (oldMember.partial || oldMember.nickname === newMember.nickname) return;
        await sendLog(newMember.guild, 'member', YELLOW, '📝 Nickname Changed',
            `**User:** ${newMember.user.tag}\n**Before:** ${oldMember.nickname || 'none'}\n**After:** ${newMember.nickname || 'none'}`,
            { userId: newMember.id });
    },
    memberRoleAdd: (member, role) => sendLog(member.guild, 'member', GREEN, '➕ Role Added',
        `**User:** ${member.user.tag}\n**Role:** ${role}`, { userId: member.id }),
    memberRoleRemove: (member, role) => sendLog(member.guild, 'member', RED, '➖ Role Removed',
        `**User:** ${member.user.tag}\n**Role:** ${role}`, { userId: member.id }),

    voiceJoin: state => sendLog(state.guild, 'voice', BLUE, '🔊 Voice Joined',
        `**User:** <@${state.id}>\n**Channel:** ${state.channel?.name}`, { userId: state.id }),
    voiceLeave: state => sendLog(state.guild, 'voice', BLUE, '🔇 Voice Left',
        `**User:** <@${state.id}>\n**Channel:** ${state.channel?.name || 'deleted'}`, { userId: state.id }),
    voiceMove: (oldState, newState) => sendLog(newState.guild, 'voice', BLUE, '🔄 Voice Moved',
        `**User:** <@${newState.id}>\n**From:** ${oldState.channel?.name || 'deleted'}\n**To:** ${newState.channel?.name}`, { userId: newState.id }),

    memberBan: (guild, user, moderator, reason) => sendLog(guild, 'moderation', RED, '🔨 Member Banned',
        `**User:** ${user.tag}\n**Moderator:** ${moderator?.tag || 'Unknown'}\n**Reason:** ${reason || 'No reason provided'}`, { userId: user.id }),
    memberUnban: (guild, user, moderator) => sendLog(guild, 'moderation', GREEN, '🔓 Member Unbanned',
        `**User:** ${user.tag}\n**Moderator:** ${moderator?.tag || 'Unknown'}`, { userId: user.id }),
    memberKick: (guild, user, moderator, reason) => sendLog(guild, 'moderation', RED, '👢 Member Kicked',
        `**User:** ${user.tag}\n**Moderator:** ${moderator?.tag || moderator || 'Unknown'}\n**Reason:** ${reason || 'No reason provided'}`, { userId: user.id }),
    memberTimeout: (guild, user, moderator, duration, reason) => sendLog(guild, 'moderation', YELLOW, '⏱️ Timeout Given',
        `**User:** ${user.tag}\n**Moderator:** ${moderator?.tag || 'Unknown'}\n**Duration:** ${duration} min\n**Reason:** ${reason || 'No reason provided'}`, { userId: user.id }),
    memberWarn: (guild, user, moderator, reason) => sendLog(guild, 'moderation', YELLOW, '⚠️ Warning',
        `**User:** ${user.tag}\n**Moderator:** ${moderator?.tag || 'Unknown'}\n**Reason:** ${reason || 'No reason provided'}`, { userId: user.id }),

    channelCreate: channel => sendLog(channel.guild, 'server', GREEN, '📁 Channel Created',
        `**Name:** ${channel}\n**Type:** ${channelType(channel)}`),
    channelDelete: channel => sendLog(channel.guild, 'server', RED, '🗑️ Channel Deleted',
        `**Name:** #${channel.name}\n**Type:** ${channelType(channel)}`),
    channelUpdate: async (oldChannel, newChannel) => {
        if (oldChannel.name === newChannel.name) return;
        await sendLog(newChannel.guild, 'server', YELLOW, '📝 Channel Renamed', `**Before:** ${oldChannel.name}\n**After:** ${newChannel.name}`);
    },
    roleCreate: role => sendLog(role.guild, 'server', GREEN, '📁 Role Created', `**Name:** ${role.name}`),
    roleDelete: role => sendLog(role.guild, 'server', RED, '🗑️ Role Deleted', `**Name:** ${role.name}`),
    roleUpdate: async (oldRole, newRole) => {
        if (oldRole.name === newRole.name) return;
        await sendLog(newRole.guild, 'server', YELLOW, '📝 Role Renamed', `**Before:** ${oldRole.name}\n**After:** ${newRole.name}`);
    },
    emojiCreate: emoji => sendLog(emoji.guild, 'server', GREEN, '😀 Emoji Created', `${emoji} \`${emoji.name}\``),
    emojiDelete: emoji => sendLog(emoji.guild, 'server', RED, '🗑️ Emoji Deleted', `\`${emoji.name}\``),
    inviteCreate: invite => sendLog(invite.guild, 'server', GREEN, '🔗 Invite Created',
        `**By:** ${invite.inviter?.tag || 'Unknown'}\n**Channel:** <#${invite.channelId}>\n**Code:** \`${invite.code}\`\n**Max uses:** ${invite.maxUses || '∞'}`),
    inviteDelete: invite => sendLog(invite.guild, 'server', RED, '🗑️ Invite Deleted', `\`${invite.code}\` in <#${invite.channelId}>`)
};

module.exports = { category: 'Logs', subCommands, logEvent, init, sendLog, setChannel, getLogs: guildId => logChannels.get(guildId) || {} };
