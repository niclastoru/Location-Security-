const {
    ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SectionBuilder, ThumbnailBuilder,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits, ChannelType
} = require('discord.js');

// ===================== UI (Components V2) =====================
const THEME = {
    success: { color: 0x57F287, icon: '✅' },
    error: { color: 0xED4245, icon: '❌' },
    warn: { color: 0xFEE75C, icon: '⚠️' },
    info: { color: 0x5865F2, icon: 'ℹ️' }
};

const cut = (text, max = 3500) => {
    const s = String(text);
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const txt = content => new TextDisplayBuilder().setContent(content);

function card({ color = THEME.info.color, title, body, footer, thumbnail, buttons }) {
    const box = new ContainerBuilder().setAccentColor(color);
    const head = `## ${title}\n${cut(body)}`;

    if (thumbnail) {
        box.addSectionComponents(new SectionBuilder()
            .addTextDisplayComponents(txt(head))
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnail)));
    } else {
        box.addTextDisplayComponents(txt(head));
    }
    if (buttons) box.addActionRowComponents(new ActionRowBuilder().addComponents(buttons));
    if (footer) {
        box.addSeparatorComponents(new SeparatorBuilder());
        box.addTextDisplayComponents(txt(`-# ${footer} • <t:${Math.floor(Date.now() / 1000)}:f>`));
    }
    return box;
}

// Keine ungewollten @everyone-/Rollen-Pings
const v2 = (box, mentions = { parse: [] }) => ({
    components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: mentions
});

const ui = (message, type, title, body, extra = {}) => card({
    color: THEME[type].color,
    title: `${THEME[type].icon} ${title}`,
    body,
    footer: message.author.tag,
    ...extra
});

const reply = (message, type, title, body, extra) => message.reply(v2(ui(message, type, title, body, extra)));

// ===================== HELPER =====================
// Supabase wirft keine Fehler von selbst
async function db(query) {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
}

async function isBotOwner(message) {
    if (process.env.OWNER_ID) return message.author.id === process.env.OWNER_ID;
    const { owner } = await message.client.application.fetch();
    return owner?.members ? owner.members.has(message.author.id) : owner?.id === message.author.id;
}

const isGuildOwner = message => message.author.id === message.guild.ownerId;

// Rolle muss unter der höchsten Rolle von Nutzer UND Bot liegen
const canManageRole = (message, role) =>
    role.editable && (isGuildOwner(message) || message.member.roles.highest.comparePositionTo(role) > 0);

function getChannel(message, arg) {
    const id = arg?.match(/^<#(\d+)>$/)?.[1];
    return id ? message.guild.channels.cache.get(id) : null;
}

// Bestätigung per Button statt "!confirm"
async function confirm(message, title, body) {
    const buttons = [
        new ButtonBuilder().setCustomId('yes').setLabel('Bestätigen / Confirm').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('no').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
    ];
    const msg = await message.reply(v2(ui(message, 'warn', title, body, { buttons })));
    try {
        const click = await msg.awaitMessageComponent({
            filter: i => i.user.id === message.author.id, time: 15000
        });
        const ok = click.customId === 'yes';
        await click.update(v2(ui(message, ok ? 'info' : 'error', title, ok ? 'Working…' : 'Cancelled.')));
        return ok ? msg : null;
    } catch {
        await msg.edit(v2(ui(message, 'error', title, 'Timed out.'))).catch(() => {});
        return null;
    }
}

// ===================== STICKY =====================
function initSticky(client) {
    if (client.stickies) return;
    client.stickies = new Map();
    client.on('messageCreate', msg => {
        const sticky = client.stickies.get(msg.channelId);
        if (!sticky || msg.author.id === client.user.id) return;
        clearTimeout(sticky.timer);
        sticky.timer = setTimeout(async () => {
            if (sticky.lastId) await msg.channel.messages.delete(sticky.lastId).catch(() => {});
            const sent = await msg.channel.send(v2(card({ title: '📌 Sticky', body: sticky.text }))).catch(() => null);
            sticky.lastId = sent?.id;
        }, 3000);
    });
}

// ===================== CUSTOMIZE =====================
async function changeProfile(message, type, value) {
    if (!await isBotOwner(message)) {
        return reply(message, 'error', 'Owner only', 'This changes the bot on **all** servers.');
    }
    if (type === 'bio') {
        if (!value) return reply(message, 'error', 'No Text', '`!customize bio <Text>`');
        await message.client.application.edit({ description: value.slice(0, 400) });
    } else {
        const url = value || message.attachments.first()?.url;
        if (!url) return reply(message, 'error', 'No Image', `\`!customize ${type} <URL>\` or attach an image`);
        if (type === 'avatar') await message.client.user.setAvatar(url);
        else await message.client.user.setBanner(url);
    }
    return reply(message, 'success', 'Updated', `Bot ${type} updated!`);
}

// ===================== LOCK =====================
async function setLock(message, locked) {
    const channel = message.mentions.channels.first() || message.channel;
    await channel.permissionOverwrites.edit(message.guild.roles.everyone, { SendMessages: locked ? false : null });
    return reply(message, 'success', locked ? '🔒 Locked' : '🔓 Unlocked', `${channel}`);
}

const admin = (description, execute, aliases = []) =>
    ({ aliases, permissions: 'Administrator', description, category: 'Admin', execute });

// ===================== COMMANDS =====================
const subCommands = {

    activity: admin('Start an activity in VC', async (message, args) => {
        const channel = message.member.voice.channel;
        if (!channel) return reply(message, 'error', 'No VC', 'You must be in a voice channel!');

        const activities = {
            youtube: '880218394199220334',
            poker: '755827207812677713',
            chess: '832012774040141894'
        };
        const name = args[0]?.toLowerCase();
        if (!activities[name]) {
            return reply(message, 'error', 'No Activity', `Available: ${Object.keys(activities).join(', ')}`);
        }
        const invite = await channel.createInvite({
            targetApplication: activities[name], targetType: 2, maxAge: 300
        });
        const button = new ButtonBuilder().setLabel(`Join ${name}`).setStyle(ButtonStyle.Link)
            .setURL(`https://discord.gg/${invite.code}`);
        return reply(message, 'success', 'Activity Ready', `In ${channel}`, { buttons: [button] });
    }, ['act']),

    announce: admin('Send an announcement', async (message, args) => {
        const channel = getChannel(message, args[0]);
        const text = args.slice(1).join(' ');
        if (!channel?.isTextBased() || !text) {
            return reply(message, 'error', 'Invalid Usage', '`!announce #channel <Text>`');
        }
        await channel.send(v2(card({
            color: 0xFFA500, title: '📢 Announcement', body: text, footer: `By ${message.author.tag}`
        })));
        return reply(message, 'success', 'Announcement Sent', `Sent in ${channel}!`);
    }, ['say']),

    antinuke: admin('Anti-Nuke settings', async (message, args, { supabase }) => {
        const action = args[0]?.toLowerCase();
        const on = ['on', 'enable'].includes(action);
        const off = ['off', 'disable'].includes(action);

        if (on || off) {
            if (!isGuildOwner(message)) return reply(message, 'error', 'Owner only', 'Only the server owner can change this.');
            const row = { guild_id: message.guild.id, enabled: on };
            const punish = args[1]?.toLowerCase();
            if (on) row.punish_action = ['ban', 'kick', 'timeout'].includes(punish) ? punish : 'ban';
            await db(supabase.from('antinuke').upsert(row));
            return reply(message, 'success', `Antinuke ${on ? 'Enabled' : 'Disabled'}`,
                on ? `Punishment: **${row.punish_action}**` : 'Protection is off.');
        }
        const data = await db(supabase.from('antinuke').select('enabled, punish_action')
            .eq('guild_id', message.guild.id).maybeSingle());
        return reply(message, 'info', 'Antinuke Status',
            `Status: ${data?.enabled ? '🟢 ACTIVE' : '🔴 INACTIVE'}\nPunishment: **${data?.punish_action || 'ban'}**\n\n\`!antinuke on [ban/kick/timeout]\`\n\`!antinuke off\``);
    }, ['an']),

    antiraid: admin('Anti-Raid settings', async (message, args, { supabase }) => {
        const action = args[0]?.toLowerCase();

        if (['on', 'enable'].includes(action)) {
            const limit = Math.min(Math.max(parseInt(args[1], 10) || 5, 2), 100);
            const seconds = Math.min(Math.max(parseInt(args[2], 10) || 10, 1), 3600);
            await db(supabase.from('antiraid').upsert({
                guild_id: message.guild.id, enabled: true, join_limit: limit, time_window: seconds
            }));
            return reply(message, 'success', 'Antiraid Enabled', `🛡️ **${limit}** joins in **${seconds}s**`);
        }
        if (['off', 'disable'].includes(action)) {
            await db(supabase.from('antiraid').upsert({ guild_id: message.guild.id, enabled: false }));
            return reply(message, 'success', 'Antiraid Disabled', 'Protection is off.');
        }
        const data = await db(supabase.from('antiraid').select('enabled, join_limit, time_window')
            .eq('guild_id', message.guild.id).maybeSingle());
        return reply(message, 'info', 'Antiraid Status',
            `Status: ${data?.enabled ? '🟢 ACTIVE' : '🔴 INACTIVE'}\nLimit: **${data?.join_limit || 5}** joins in **${data?.time_window || 10}s**\n\n\`!antiraid on [limit] [seconds]\`\n\`!antiraid off\``);
    }, ['ar']),

    autoresponder: admin('Manage auto-responder', async (message, args, { supabase }) => {
        const action = args[0]?.toLowerCase();
        const trigger = args[1]?.toLowerCase();
        const response = args.slice(2).join(' ');
        const guildId = message.guild.id;
        const remove = () => supabase.from('autoresponder').delete()
            .eq('guild_id', guildId).eq('trigger', trigger).select();

        if (action === 'add' && trigger && response) {
            await db(remove());
            await db(supabase.from('autoresponder').insert({ guild_id: guildId, trigger, response }));
            return reply(message, 'success', 'Added', `**${trigger}** → ${response}`);
        }
        if ((action === 'remove' || action === 'delete') && trigger) {
            const deleted = await db(remove());
            return deleted.length
                ? reply(message, 'success', 'Removed', `**${trigger}** removed.`)
                : reply(message, 'error', 'Not Found', 'Trigger not found!');
        }
        if (action === 'list') {
            const data = await db(supabase.from('autoresponder').select('trigger, response').eq('guild_id', guildId));
            return reply(message, 'info', '🤖 Auto-Responder',
                data.map(a => `**${a.trigger}** → ${a.response}`).join('\n') || 'No entries found.');
        }
        return reply(message, 'error', 'Invalid Usage',
            '`!autoresponder add <Trigger> <Response>`\n`!autoresponder remove <Trigger>`\n`!autoresponder list`');
    }, ['arsp', 'autoreply']),

    'customize avatar': admin('Change bot avatar', (m, args) => changeProfile(m, 'avatar', args[0]), ['setavatar', 'botavatar']),
    'customize banner': admin('Change bot banner', (m, args) => changeProfile(m, 'banner', args[0]), ['setbanner', 'botbanner']),
    'customize bio': admin('Change bot bio', (m, args) => changeProfile(m, 'bio', args.join(' ')), ['setbio', 'botbio']),

    customize: admin('Bot customization', (message, args) => {
        const type = args[0]?.toLowerCase();
        if (['avatar', 'banner', 'bio'].includes(type)) {
            return changeProfile(message, type, args.slice(1).join(' '));
        }
        return reply(message, 'info', 'Customize', '`!customize avatar <URL>`\n`!customize banner <URL>`\n`!customize bio <Text>`');
    }, ['custom']),

    disablecommand: admin('Disable a command', (message, args) => {
        const cmd = args[0]?.toLowerCase();
        const locked = ['enablecommand', 'enable', 'cmdon', 'disablecommand', 'disable', 'cmdoff'];
        if (!cmd || locked.includes(cmd)) return reply(message, 'error', 'Invalid Command', '`!disablecommand <Command>`');
        if (!message.client.commands.has(cmd)) return reply(message, 'error', 'Not Found', `\`${cmd}\` does not exist!`);
        const disabled = message.client.disabledCommands;
        if (!disabled.has(message.guild.id)) disabled.set(message.guild.id, new Set());
        disabled.get(message.guild.id).add(message.client.commands.get(cmd));
        return reply(message, 'success', 'Deactivated', `\`${cmd}\` has been deactivated.`);
    }, ['disable', 'cmdoff']),

    enablecommand: admin('Enable a command', (message, args) => {
        const cmd = args[0]?.toLowerCase();
        if (!cmd) return reply(message, 'error', 'No Command', '`!enablecommand <Command>`');
        message.client.disabledCommands.get(message.guild.id)?.delete(message.client.commands.get(cmd));
        return reply(message, 'success', 'Activated', `\`${cmd}\` has been activated.`);
    }, ['enable', 'cmdon']),

    dmall: admin('Mass DM (disabled)', message =>
        reply(message, 'warn', 'Disabled', 'Mass DMs break Discord rules and can get the bot banned. Use `!announce`.'), ['massdm']),

    // Name bleibt wegen Kompatibilität, zeigt die echten Rechte
    fakepermissions: admin('Show permissions of a member', (message) => {
        const target = message.mentions.members.first() || message.member;
        const perms = target.permissions.toArray().map(p => `\`${p.replace(/([a-z])([A-Z])/g, '$1 $2')}\``).join(' ');
        return reply(message, 'info', `Permissions of ${target.user.username}`, perms || 'None',
            { thumbnail: target.displayAvatarURL() });
    }, ['fakeperm']),

    listpermissions: admin('List all permissions', message =>
        reply(message, 'info', 'Permissions', Object.keys(PermissionFlagsBits).map(p => `\`${p}\``).join(' ')),
        ['listperm', 'perms']),

    nuke: admin('Nuke a channel', async (message) => {
        const channel = message.mentions.channels.first() || message.channel;
        if (channel.isThread() || !channel.deletable) return reply(message, 'error', 'Error', 'I cannot nuke this channel.');

        const msg = await confirm(message, 'Nuke', `Delete **all messages** in ${channel}?`);
        if (!msg) return;

        const clone = await channel.clone({ position: channel.rawPosition });
        try {
            await channel.delete();
        } catch (error) {
            await clone.delete().catch(() => {});
            throw error;
        }
        await clone.send(v2(ui(message, 'success', 'Nuked', '💥 Channel has been nuked!')));
        if (channel.id !== message.channel.id) {
            await msg.edit(v2(ui(message, 'success', 'Nuke', `New channel: ${clone}`)));
        }
    }, ['nukechannel', 'reset']),

    'reaction-setup': admin('Reaction-Role setup', message =>
        reply(message, 'info', 'Reaction Setup', '`!reactionroles add <Message-ID> <Emoji> @Role`\nRun it in the channel of that message.'),
        ['reactsetup']),

    reactionroles: admin('Manage reaction roles', async (message, args, { supabase }) => {
        const [rawAction, msgId, emoji] = args;
        const action = rawAction?.toLowerCase();
        const guildId = message.guild.id;
        const remove = () => supabase.from('reaction_roles').delete()
            .eq('guild_id', guildId).eq('message_id', msgId).eq('emoji', emoji).select();

        if (action === 'add') {
            const role = message.mentions.roles.first();
            if (!msgId || !emoji || !role) {
                return reply(message, 'error', 'Invalid Usage', '`!reactionroles add <Message-ID> <Emoji> @Role`');
            }
            if (!canManageRole(message, role)) return reply(message, 'error', 'Not allowed', 'This role is too high or managed.');

            const target = await message.channel.messages.fetch(msgId).catch(() => null);
            if (!target) return reply(message, 'error', 'Not Found', 'No message with this ID in this channel.');
            await target.react(emoji);

            await db(remove());
            await db(supabase.from('reaction_roles').insert({
                guild_id: guildId, message_id: msgId, channel_id: message.channel.id, emoji, role_id: role.id
            }));
            return reply(message, 'success', 'Reaction Role Added', `${emoji} → ${role}`);
        }
        if (action === 'remove' && msgId && emoji) {
            const deleted = await db(remove());
            return deleted.length
                ? reply(message, 'success', 'Removed', `${emoji} has been removed.`)
                : reply(message, 'error', 'Not Found', 'No such reaction role.');
        }
        if (action === 'list') {
            const data = await db(supabase.from('reaction_roles').select('message_id, emoji, role_id').eq('guild_id', guildId));
            return reply(message, 'info', '🎭 Reaction Roles',
                data.map(r => `${r.message_id}: ${r.emoji} → <@&${r.role_id}>`).join('\n') || 'No entries found.');
        }
        return reply(message, 'error', 'Invalid Usage', '`!reactionroles add/remove/list`');
    }, ['rr', 'reactrole']),

    serverrules: admin('Post server rules', (message) => {
        const rules = message.content.replace(/^\S+\s*/, ''); // Zeilenumbrüche bleiben erhalten
        if (!rules) return reply(message, 'info', 'Server Rules', '`!serverrules <Rules>`');
        return message.channel.send(v2(card({
            color: 0xFFA500, title: '📜 Server Rules', body: rules,
            footer: `Set by ${message.author.tag}`, thumbnail: message.guild.iconURL()
        })));
    }, ['rules']),

    settings: admin('Bot settings', async (message, args, { supabase }) => {
        const key = args[0]?.toLowerCase();
        const valid = ['prefix', 'log_channel', 'welcome_channel', 'welcome_message', 'leave_channel', 'leave_message'];
        const guildId = message.guild.id;

        if (key) {
            if (!valid.includes(key)) return reply(message, 'error', 'Unknown Setting', valid.map(v => `\`${v}\``).join(' '));
            const isChannel = key.endsWith('_channel');
            const value = isChannel ? getChannel(message, args[1])?.id : args.slice(1).join(' ');
            if (!value || (key === 'prefix' && value.length > 5)) {
                return reply(message, 'error', 'Invalid Value',
                    isChannel ? 'Mention a channel!' : 'Enter a value (prefix max. 5 characters).');
            }
            if (key === 'prefix') {
                if (/\s/.test(value)) return reply(message, 'error', 'Invalid Value', 'No spaces in the prefix.');
                await db(supabase.from('custom_prefixes').upsert({ guild_id: guildId, prefix: value }));
                message.client.prefixes.set(guildId, value);
            } else {
                await db(supabase.from('bot_settings').upsert({ guild_id: guildId, [key]: value }));
            }
            return reply(message, 'success', 'Settings Saved', `${key} = ${isChannel ? `<#${value}>` : value}`);
        }

        const get = (table, columns) => db(supabase.from(table).select(columns).eq('guild_id', guildId).maybeSingle());
        const [data, an, ar] = await Promise.all([get('bot_settings', '*'), get('antinuke', 'enabled'), get('antiraid', 'enabled')]);
        const ch = id => (id ? `<#${id}>` : '*not set*');
        return reply(message, 'info', '⚙️ Bot Settings', [
            `**Prefix:** \`${message.client.prefixes.get(guildId) || '!'}\``,
            `**Log:** ${ch(data?.log_channel)}`,
            `**Welcome:** ${ch(data?.welcome_channel)}`,
            `**Leave:** ${ch(data?.leave_channel)}`,
            `**Antinuke:** ${an?.enabled ? '🟢 On' : '🔴 Off'}`,
            `**Antiraid:** ${ar?.enabled ? '🟢 On' : '🔴 Off'}`,
            '', '-# !settings <option> <value>'
        ].join('\n'), { thumbnail: message.guild.iconURL() });
    }, ['config']),

    status: admin('Change bot status', async (message, args) => {
        if (!await isBotOwner(message)) return reply(message, 'error', 'Owner only', 'This changes the bot on all servers.');
        const types = { playing: 0, play: 0, game: 0, streaming: 1, stream: 1, listening: 2, listen: 2, watching: 3, watch: 3, competing: 5, comp: 5 };
        const type = args[0]?.toLowerCase();
        const text = args.slice(1).join(' ');
        if (!Object.hasOwn(types, type) || !text) {
            return reply(message, 'error', 'Invalid Usage', '`!status <playing|streaming|listening|watching|competing> <Text>`');
        }
        const options = { type: types[type] };
        if (types[type] === 1) options.url = 'https://twitch.tv/discord'; // eigene Twitch-URL eintragen
        message.client.user.setActivity(text.slice(0, 128), options);
        return reply(message, 'success', 'Status Changed', `${type}: ${text}`);
    }, ['setstatus', 'botstatus']),

    stickymessage: admin('Set sticky message', (message, args) => {
        initSticky(message.client);
        const target = getChannel(message, args[0]);
        const channel = target || message.channel;
        const text = args.slice(target ? 1 : 0).join(' ');
        if (!text) return reply(message, 'error', 'No Text', '`!sticky [#channel] <Text>` or `!sticky [#channel] off`');

        clearTimeout(message.client.stickies.get(channel.id)?.timer);
        if (text.toLowerCase() === 'off') {
            message.client.stickies.delete(channel.id);
            return reply(message, 'success', 'Sticky Removed', `${channel}`);
        }
        message.client.stickies.set(channel.id, { text });
        return reply(message, 'success', 'Sticky Set', `Will stay at the bottom of ${channel}.`);
    }, ['sticky']),

    stripstaff: admin('Remove staff roles', async (message, args, { supabase }) => {
        const action = args[0]?.toLowerCase();
        const guildId = message.guild.id;
        const role = message.mentions.roles.first();

        if ((action === 'add' || action === 'remove') && role) {
            await db(supabase.from('staff_roles').delete().eq('guild_id', guildId).eq('role_id', role.id));
            if (action === 'add') {
                await db(supabase.from('staff_roles').insert({ guild_id: guildId, role_id: role.id, role_name: role.name }));
            }
            return reply(message, 'success', 'Staff Roles Updated', `${role} ${action === 'add' ? 'added' : 'removed'}.`);
        }

        const data = await db(supabase.from('staff_roles').select('role_id').eq('guild_id', guildId));
        if (action === 'list') {
            return reply(message, 'info', '👮 Staff Roles', data.map(r => `<@&${r.role_id}>`).join('\n') || 'No staff roles saved.');
        }

        const target = message.mentions.members.first();
        if (!target) {
            return reply(message, 'error', 'Invalid Usage', '`!stripstaff @User`\n`!stripstaff add @Role`\n`!stripstaff remove @Role`\n`!stripstaff list`');
        }
        const ids = new Set(data.map(r => r.role_id));
        const staff = target.roles.cache.filter(r => r.id !== guildId && canManageRole(message, r) && (ids.size
            ? ids.has(r.id)
            : r.permissions.any(['Administrator', 'BanMembers', 'KickMembers', 'ManageMessages'])));
        if (!staff.size) return reply(message, 'info', 'Nothing to remove', `No removable staff roles on ${target}.`);

        await target.roles.remove(staff);
        return reply(message, 'success', 'Staff Removed', `${staff.size} role(s) removed from ${target}.`);
    }, ['removestaff']),

    unbanall: admin('Unban all users', async (message) => {
        const msg = await confirm(message, 'Unban All', 'Unban **every** banned user?');
        if (!msg) return;
        let count = 0, failed = 0, after;
        while (true) {
            const bans = await message.guild.bans.fetch({ limit: 1000, after, cache: false });
            for (const ban of bans.values()) {
                await message.guild.members.unban(ban.user.id).then(() => count++).catch(() => failed++);
            }
            if (bans.size < 1000) break;
            after = bans.lastKey();
        }
        await msg.edit(v2(ui(message, 'success', 'Done', `${count} unbanned, ${failed} failed.`)));
    }, ['unbannall']),

    unjailall: admin('Release all from jail', async (message) => {
        const jail = message.guild.roles.cache.find(r => r.name.toLowerCase() === 'jail');
        if (!jail) return reply(message, 'error', 'Error', 'No jail role exists!');
        await message.guild.members.fetch();
        let count = 0;
        for (const member of jail.members.values()) {
            await member.roles.remove(jail).then(() => count++).catch(() => {});
        }
        return reply(message, 'success', 'All Released', `${count} users released from jail.`);
    }),

    'vanity-url': admin('Show vanity URL', async (message) => {
        if (!message.guild.vanityURLCode) return reply(message, 'error', 'No Vanity URL', 'This server has no vanity URL.');
        const invite = await message.guild.fetchVanityData();
        return reply(message, 'info', 'Vanity URL', `discord.gg/${invite.code}\nUses: **${invite.uses}**`);
    }, ['vanity', 'vurl']),

    remind: {
        aliases: ['reminder', 'rw'],
        description: 'Set a reminder',
        category: 'Admin',
        async execute(message, args) {
            const match = args[0]?.match(/^(\d+)([smhd])?$/i);
            const text = args.slice(1).join(' ');
            const units = { s: 1e3, m: 6e4, h: 36e5, d: 864e5 };
            const ms = match ? Number(match[1]) * units[(match[2] || 's').toLowerCase()] : 0;
            if (!text || ms <= 0 || ms > 24 * units.d) {
                return reply(message, 'error', 'Invalid Usage', '`!remind <10s|5m|2h|1d> <Message>` (max. 24d)');
            }
            await reply(message, 'success', 'Reminder Set', `<t:${Math.floor((Date.now() + ms) / 1000)}:R>: **${text}**`);

            setTimeout(() => {
                const box = body => v2(card({ title: '⏰ Reminder', body }), { users: [message.author.id] });
                message.author.send(box(`**${text}**\nFrom: ${message.channel}`))
                    .catch(() => message.channel.send(box(`${message.author} **${text}**`)))
                    .catch(() => {});
            }, ms);
        }
    },

    // ========== NEU ==========
    lock: admin('Lock a channel', message => setLock(message, true)),
    unlock: admin('Unlock a channel', message => setLock(message, false)),

    slowmode: admin('Set slowmode', async (message, args) => {
        const seconds = Number(args[0]);
        if (!Number.isInteger(seconds) || seconds < 0 || seconds > 21600) {
            return reply(message, 'error', 'Invalid Usage', '`!slowmode <0-21600>`');
        }
        await message.channel.setRateLimitPerUser(seconds);
        return reply(message, 'success', 'Slowmode', seconds ? `${seconds}s` : 'Disabled');
    }, ['slow']),

    serverinfo: admin('Server overview', message => {
        const g = message.guild;
        return reply(message, 'info', g.name, [
            `👑 <@${g.ownerId}>`,
            `👥 **${g.memberCount}** members`,
            `💬 **${g.channels.cache.filter(c => c.type === ChannelType.GuildText).size}** text channels`,
            `🎭 **${g.roles.cache.size - 1}** roles`,
            `🚀 **${g.premiumSubscriptionCount ?? 0}** boosts`,
            `📅 <t:${Math.floor(g.createdTimestamp / 1000)}:D>`
        ].join('\n'), { thumbnail: g.iconURL() });
    }, ['si'])
};

// Zentrales Error-Handling für alle Befehle
for (const [name, command] of Object.entries(subCommands)) {
    const run = command.execute;
    command.execute = async (message, ...rest) => {
        try {
            await run(message, ...rest);
        } catch (error) {
            console.error(`[${name}]`, error);
            await message.channel.send(v2(ui(message, 'error', 'Error', 'Something went wrong. Check my permissions and the console.')))
                .catch(() => {});
        }
    };
}

module.exports = { category: 'Admin', subCommands };
