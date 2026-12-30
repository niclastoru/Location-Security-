const {
    ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SectionBuilder, ThumbnailBuilder,
    MessageFlags, ChannelType, Events
} = require('discord.js');

// ===================== UI =====================
const THEME = {
    success: [0x57F287, '✅'], error: [0xED4245, '❌'],
    warn: [0xFEE75C, '⚠️'], info: [0x5865F2, 'ℹ️']
};

function ui(message, type, title, body, thumbnail) {
    const [color, icon] = THEME[type];
    const box = new ContainerBuilder().setAccentColor(color);
    const head = new TextDisplayBuilder().setContent(`## ${icon} ${title}\n${String(body).slice(0, 3600)}`);
    if (thumbnail) {
        box.addSectionComponents(new SectionBuilder().addTextDisplayComponents(head)
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnail)));
    } else {
        box.addTextDisplayComponents(head);
    }
    return box
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(new TextDisplayBuilder()
            .setContent(`-# ${message.author.tag} • <t:${Math.floor(Date.now() / 1000)}:f>`));
}
const v2 = box => ({ components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
const reply = (message, type, title, body, thumbnail) => message.reply(v2(ui(message, type, title, body, thumbnail)));
const usage = (message, text) => reply(message, 'error', 'Invalid Usage', `\`${text}\``);

// ===================== HELPER =====================
const { db, saveRow } = require('../lib/db');
const { outranks } = require('../lib/permissions');
const { banUser, clearTemp } = require('../lib/bans');
const { addWarn } = require('../lib/warns');
const { parseDuration } = require('../lib/duration');

async function logModAction(supabase, message, targetId, action, reason = 'N/A', extra = {}) {
    const { error } = await supabase.from('mod_logs').insert({
        guild_id: message.guild.id, moderator_id: message.author.id,
        target_id: targetId, action, reason, extra_data: extra
    });
    if (error) console.error('Mod log error:', error.message);
}

const WEEK = 7 * 24 * 60 * 60; // so weit löscht Discord Nachrichten höchstens zurück
const parseId = arg => arg?.match(/^(?:<@!?)?(\d{17,20})>?$/)?.[1];

async function getMember(message, arg) {
    const id = parseId(arg);
    return id ? message.guild.members.fetch(id).catch(() => null) : null;
}

// Gibt das Ziel zurück oder antwortet mit dem Fehler
async function getTarget(message, arg, help) {
    const target = await getMember(message, arg);
    if (!target) { await usage(message, help); return null; }
    if (target.id === message.author.id || target.id === message.client.user.id || !outranks(message, target)) {
        await reply(message, 'error', 'Not allowed', 'You cannot moderate this user (yourself, the bot, or same/higher role).');
        return null;
    }
    return target;
}

const getJailSettings = (supabase, guildId) =>
    db(supabase.from('jail_settings').select('*').eq('guild_id', guildId).maybeSingle());
// eingestellte Rolle (!jail-settings role), sonst eine Rolle namens "Jail"
const findJail = (guild, settings) => guild.roles.cache.get(settings?.jail_role) ||
    guild.roles.cache.find(r => r.name.toLowerCase() === 'jail');
const jailLog = (message, settings, title, body) =>
    message.guild.channels.cache.get(settings?.jail_channel)?.send(v2(ui(message, 'info', title, body))).catch(() => {});
const reasonFrom = (args, start = 1) => args.slice(start).join(' ').slice(0, 400) || 'No reason provided';
const mod = (permissions, description, execute, aliases = []) =>
    ({ aliases, permissions, description, category: 'Moderation', execute });

// ===================== HARDBAN =====================
// Tabelle: supabase/hard_bans.sql
const getHardBan = async (supabase, guildId, userId) =>
    (await db(supabase.from('hard_bans').select('*').eq('guild_id', guildId).eq('user_id', userId).limit(1)))[0];

// wird von index.js beim Laden aufgerufen: hebt jemand einen Hardban auf, bannt der Bot sofort wieder
function init(client, supabase) {
    client.on(Events.GuildBanRemove, async ban => {
        try {
            const hardBan = await getHardBan(supabase, ban.guild.id, ban.user.id);
            if (hardBan) await ban.guild.members.ban(ban.user.id, { reason: `Hardban: ${hardBan.reason}`.slice(0, 500) });
        } catch (error) {
            console.error('Hardban:', error.message);
        }
    });
}

// ===================== PURGE =====================
const PURGE = {
    bots: m => m.author.bot, humans: m => !m.author.bot, links: m => /https?:\/\//i.test(m.content),
    images: m => m.attachments.size > 0, embeds: m => m.embeds.length > 0, invites: m => /discord(\.gg|(app)?\.com\/invite)\//i.test(m.content)
};
// sucht in den letzten 500 Nachrichten
async function findMessages(channel, filter, amount) {
    const found = [];
    let before;
    for (let i = 0; i < 5 && found.length < amount; i++) {
        const page = await channel.messages.fetch({ limit: 100, before });
        found.push(...page.filter(m => !m.pinned && filter(m)).values());
        if (page.size < 100) break;
        before = page.last().id;
    }
    return found.slice(0, amount);
}

// ===================== COMMANDS =====================
const subCommands = {

    ban: mod('BanMembers', 'Ban a user permanently', async (message, args, { supabase }) => {
        const id = parseId(args[0]);
        if (!id) return usage(message, '!ban @User|ID [Reason]');
        const member = await getMember(message, args[0]);
        if (id === message.author.id || id === message.client.user.id || (member && (!member.bannable || !outranks(message, member)))) {
            return reply(message, 'error', 'Cannot Ban', 'This user cannot be banned (role too high or invalid target).');
        }
        const reason = reasonFrom(args);
        const user = await message.client.users.fetch(id);
        await banUser(supabase, message.guild, id, { reason, by: message.author.tag });
        await clearTemp(supabase, message.guild.id, id, 'ban').catch(() => {}); // ab jetzt gilt der Bann für immer
        await logModAction(supabase, message, id, 'ban', reason, { target_tag: user.tag });
        return reply(message, 'success', 'User Banned', `**${user.tag}** (\`${id}\`)\n**Reason:** ${reason}`, user.displayAvatarURL());
    }),

    unban: mod('BanMembers', 'Unban a user by ID', async (message, args, { supabase }) => {
        const id = parseId(args[0]);
        if (!id) return usage(message, '!unban <UserID>');
        const ban = await message.guild.bans.fetch(id).catch(() => null);
        if (!ban) return reply(message, 'error', 'Not Banned', 'This user is not banned.');
        // ohne die Tabelle hard_bans muss !unban trotzdem funktionieren
        if (await getHardBan(supabase, message.guild.id, id).catch(() => null)) {
            return reply(message, 'error', 'Hardbanned', 'This user is hardbanned. An admin can use `!unhardban <UserID>`.');
        }
        await message.guild.members.unban(id, `Unbanned by ${message.author.tag}`);
        await logModAction(supabase, message, id, 'unban', 'N/A', { target_tag: ban.user.tag });
        return reply(message, 'success', 'User Unbanned', `**${ban.user.tag}**`);
    }),

    softban: mod('BanMembers', 'Kick a user and delete their messages of the last 7 days', async (message, args, { supabase }) => {
        const target = await getTarget(message, args[0], '!softban @User [Reason]');
        if (!target) return;
        if (!target.bannable) return reply(message, 'error', 'Cannot Softban', 'My role is too low.');
        if (await getHardBan(supabase, message.guild.id, target.id).catch(() => null)) {
            return reply(message, 'error', 'Hardbanned', 'This user is hardbanned. An admin can use `!unhardban <UserID>`.');
        }
        const reason = reasonFrom(args);
        await target.ban({ reason: `Softban by ${message.author.tag}: ${reason}`, deleteMessageSeconds: WEEK });
        await logModAction(supabase, message, target.id, 'softban', reason, { target_tag: target.user.tag });
        try {
            await message.guild.members.unban(target.id, 'Softban');
        } catch (error) {
            console.error('Softban:', error.message);
            return reply(message, 'warn', 'Still Banned', `**${target.user.tag}** was banned, but I could not unban them. Use \`!unban ${target.id}\`.`);
        }
        return reply(message, 'success', 'User Softbanned',
            `**${target.user.tag}** was kicked and their messages of the last 7 days were deleted. They can join again.\n**Reason:** ${reason}`);
    }, ['sban']),

    hardban: mod('Administrator', 'Ban a user so that a normal unban does not work', async (message, args, { supabase }) => {
        const id = parseId(args[0]);
        if (!id) return usage(message, '!hardban @User|ID [Reason]');
        const member = await getMember(message, args[0]);
        if (id === message.author.id || id === message.client.user.id || id === message.guild.ownerId ||
            (member && (!member.bannable || !outranks(message, member)))) {
            return reply(message, 'error', 'Cannot Ban', 'This user cannot be banned (role too high or invalid target).');
        }
        const user = await message.client.users.fetch(id).catch(() => null);
        if (!user) return reply(message, 'error', 'Not Found', 'This user does not exist.');
        const reason = reasonFrom(args);
        // erst bannen: schlägt das fehl, bleibt kein Eintrag zurück
        await message.guild.members.ban(id, { reason: `Hardban by ${message.author.tag}: ${reason}`, deleteMessageSeconds: WEEK });
        await clearTemp(supabase, message.guild.id, id, 'ban').catch(() => {});
        await logModAction(supabase, message, id, 'hardban', reason, { target_tag: user.tag });
        try {
            await saveRow(supabase, 'hard_bans', ['guild_id', 'user_id'],
                { guild_id: message.guild.id, user_id: id, moderator_id: message.author.id, reason });
        } catch (error) {
            console.error('Hardban:', error.message);
            return reply(message, 'warn', 'Only Normal Ban',
                `**${user.tag}** is banned, but the hardban could not be saved. Run \`supabase/hard_bans.sql\` in Supabase and try again.`);
        }
        return reply(message, 'success', 'User Hardbanned',
            `**${user.tag}** (\`${id}\`)\n**Reason:** ${reason}\n-# If someone unbans them, I ban them again. Undo: \`!unhardban ${id}\``, user.displayAvatarURL());
    }, ['hban']),

    unhardban: mod('Administrator', 'Remove a hardban', async (message, args, { supabase }) => {
        const id = parseId(args[0]);
        if (!id) return usage(message, '!unhardban <UserID>');
        if (!await getHardBan(supabase, message.guild.id, id)) return reply(message, 'error', 'Not Hardbanned', 'This user is not hardbanned.');
        // erst den Eintrag löschen, sonst bannt der Bot sofort wieder
        await db(supabase.from('hard_bans').delete().eq('guild_id', message.guild.id).eq('user_id', id));
        const ban = await message.guild.bans.fetch(id).catch(() => null);
        if (ban) await message.guild.members.unban(id, `Unhardban by ${message.author.tag}`);
        await logModAction(supabase, message, id, 'unhardban', 'N/A', { target_tag: ban?.user.tag });
        return reply(message, 'success', 'Hardban Removed', `**${ban?.user.tag || id}** can join again.`);
    }, ['unhban']),

    kick: mod('KickMembers', 'Kick a user', async (message, args, { supabase }) => {
        const target = await getTarget(message, args[0], '!kick @User [Reason]');
        if (!target) return;
        if (!target.kickable) return reply(message, 'error', 'Cannot Kick', 'My role is too low.');
        const reason = reasonFrom(args);
        await target.kick(`${message.author.tag}: ${reason}`);
        await logModAction(supabase, message, target.id, 'kick', reason, { target_tag: target.user.tag });
        return reply(message, 'success', 'User Kicked', `**${target.user.tag}**\n**Reason:** ${reason}`);
    }),

    timeout: mod('ModerateMembers', 'Timeout a user (minutes or 1h, 7d)', async (message, args, { supabase }) => {
        const target = await getTarget(message, args[0], '!timeout @User <Minutes> [Reason]');
        if (!target) return;
        if (!target.moderatable) return reply(message, 'error', 'Cannot Timeout', 'I cannot timeout this user.');
        const length = parseDuration(args[1]);
        const minutes = length ? length / 60000 : Number(args[1]);
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 40320) return usage(message, '!timeout @User <minutes|1h|7d> [Reason]  (max. 28d)');
        const reason = reasonFrom(args, 2);
        await target.timeout(minutes * 60000, reason);
        await logModAction(supabase, message, target.id, 'timeout', reason, { duration_minutes: minutes, target_tag: target.user.tag });
        return reply(message, 'success', 'Timeout Set',
            `**${target.user.tag}** until <t:${Math.floor(Date.now() / 1000) + minutes * 60}:f>\n**Reason:** ${reason}`);
    }, ['mute']),

    untimeout: mod('ModerateMembers', 'Remove a timeout', async (message, args, { supabase }) => {
        const target = await getTarget(message, args[0], '!untimeout @User');
        if (!target) return;
        if (!target.isCommunicationDisabled()) return reply(message, 'info', 'No Timeout', `${target.user.tag} has no active timeout.`);
        await target.timeout(null);
        await logModAction(supabase, message, target.id, 'untimeout');
        return reply(message, 'success', 'Timeout Removed', `**${target.user.tag}**`);
    }, ['unmute']),

    warn: mod('ModerateMembers', 'Warn a user', async (message, args, { supabase }) => {
        const target = await getTarget(message, args[0], '!warn @User [Reason]');
        if (!target) return;
        const reason = reasonFrom(args);
        const { total, result } = await addWarn(supabase, {
            guild: message.guild, member: target, by: message.author, reason,
            log: (action, why) => logModAction(supabase, message, target.id, action, why, { target_tag: target.user.tag })
        });

        const { data } = await supabase.from('settings').select('history_channel')
            .eq('guild_id', message.guild.id).maybeSingle();
        await message.guild.channels.cache.get(data?.history_channel)
            ?.send(v2(ui(message, 'warn', 'Warning', `${target} (${target.user.tag})\n**Reason:** ${reason}`)))
            .catch(() => {});

        return reply(message, 'warn', 'User Warned', `**${target.user.tag}** • Warning **${total}**\n**Reason:** ${reason}${result ? `\n${result}` : ''}`);
    }),

    history: mod('ModerateMembers', 'Show warnings of a user', async (message, args, { supabase }) => {
        const target = await getMember(message, args[0]) || message.member;
        const data = await db(supabase.from('warns').select('*')
            .eq('user_id', target.id).eq('guild_id', message.guild.id)
            .order('created_at', { ascending: false }));
        const list = data.slice(0, 15).map((w, i) =>
            `**${i + 1}.** ${w.reason}\n> <@${w.moderator_id}> • <t:${Math.floor(new Date(w.created_at) / 1000)}:R>`).join('\n');
        return reply(message, 'info', `Warnings of ${target.user.username} (${data.length})`,
            list || 'No warnings.', target.displayAvatarURL());
    }),

    clearwarns: mod('ModerateMembers', 'Delete all warnings of a user', async (message, args, { supabase }) => {
        const target = await getTarget(message, args[0], '!clearwarns @User');
        if (!target) return;
        const deleted = await db(supabase.from('warns').delete()
            .eq('user_id', target.id).eq('guild_id', message.guild.id).select());
        await logModAction(supabase, message, target.id, 'clearwarns');
        return reply(message, 'success', 'Warnings Cleared', `${deleted.length} removed from ${target.user.tag}.`);
    }),

    historychannel: mod('ManageChannels', 'Set the warning log channel', async (message, args, { supabase }) => {
        const channel = message.mentions.channels.first() || message.channel;
        await saveRow(supabase, 'settings', ['guild_id'], { guild_id: message.guild.id, history_channel: channel.id });
        await logModAction(supabase, message, null, 'historychannel_set', 'N/A', { channel_id: channel.id });
        return reply(message, 'success', 'History Channel Set', `${channel}`);
    }),

    purge: mod('ManageMessages', 'Delete messages, also only of a user, bots, links …', async (message, args, { supabase }) => {
        const amount = Number(args.find(a => /^\d{1,3}$/.test(a)));
        const filterArg = args.find(a => !/^\d{1,3}$/.test(a))?.toLowerCase();
        const userId = parseId(filterArg);
        const filter = userId ? m => m.author.id === userId : Object.hasOwn(PURGE, filterArg || '') ? PURGE[filterArg] : null;
        if (args.length > 2 || !Number.isInteger(amount) || amount < 1 || amount > 100 || (filterArg && !filter)) {
            return usage(message, `!purge <1-100> [@User|${Object.keys(PURGE).join('|')}]`);
        }
        await message.delete().catch(() => {}); // Befehl zählt nicht mit
        const deleted = await message.channel.bulkDelete(filter ? await findMessages(message.channel, filter, amount) : amount, true);
        await logModAction(supabase, message, null, 'purge', 'N/A', { channel_id: message.channel.id, amount: deleted.size });
        const info = await message.channel.send(v2(ui(message, 'success', 'Purged',
            `${deleted.size} messages deleted.\n-# Messages older than 14 days cannot be bulk deleted.`)));
        setTimeout(() => info.delete().catch(() => {}), 4000);
    }, ['clear']),

    role: mod('ManageRoles', 'Add or remove a role, also for everyone', async (message, args, { supabase }) => {
        if (args[0]?.toLowerCase() === 'all') return require('./server_tools').roleAll(message, args.slice(1), supabase);
        const target = await getMember(message, args[0]);
        const query = args.slice(1).join(' ');
        if (!target || !query) return usage(message, '!role @User <Role name or ID>  •  !role all @Role [humans|bots]');
        const id = query.match(/^(?:<@&)?(\d{17,20})>?$/)?.[1];
        const role = message.guild.roles.cache.find(r => r.id === id || r.name.toLowerCase() === query.toLowerCase());
        if (!role || role.id === message.guild.id) return reply(message, 'error', 'Role Not Found', query);
        const allowed = role.editable && (message.author.id === message.guild.ownerId ||
            message.member.roles.highest.comparePositionTo(role) > 0);
        if (!allowed) return reply(message, 'error', 'Not allowed', 'This role is managed or too high.');

        const had = target.roles.cache.has(role.id);
        await target.roles[had ? 'remove' : 'add'](role);
        await logModAction(supabase, message, target.id, had ? 'role_remove' : 'role_add', role.name);
        return reply(message, 'success', had ? 'Role Removed' : 'Role Added', `${role} • ${target.user.tag}`);
    }, ['r']),

    roles: mod('ManageRoles', 'Show roles of a user', async (message, args) => {
        const target = await getMember(message, args[0]) || message.member;
        const roles = target.roles.cache.filter(r => r.id !== message.guild.id).sort((a, b) => b.position - a.position);
        return reply(message, 'info', `Roles of ${target.user.username} (${roles.size})`,
            roles.map(String).join(' ') || 'No roles', target.displayAvatarURL());
    }),

    nickname: mod('ManageNicknames', 'Change a nickname', async (message, args, { supabase }) => {
        const target = await getTarget(message, args[0], '!nickname @User <Name>');
        if (!target) return;
        if (!target.manageable) return reply(message, 'error', 'Cannot Change', 'My role is too low.');
        const nick = args.slice(1).join(' ').slice(0, 32) || null;
        await target.setNickname(nick);
        await logModAction(supabase, message, target.id, 'nickname', nick || 'reset');
        return reply(message, 'success', 'Nickname Changed', nick ? `${target} → **${nick}**` : `${target} reset.`);
    }, ['nick']),

    clearnick: mod('ManageNicknames', 'Reset a nickname', async (message, args, { supabase }) => {
        const target = args[0] ? await getTarget(message, args[0], '!clearnick [@User]') : message.member;
        if (!target) return;
        if (!target.manageable) return reply(message, 'error', 'Cannot Change', 'My role is too low.');
        await target.setNickname(null);
        await logModAction(supabase, message, target.id, 'clearnick', 'reset');
        return reply(message, 'success', 'Nickname Removed', `${target}`);
    }),

    jail: mod('ManageRoles', 'Jail a user', async (message, args, { supabase }) => {
        const target = await getTarget(message, args[0], '!jail @User [Reason]');
        if (!target) return;
        const settings = await getJailSettings(supabase, message.guild.id);
        const role = findJail(message.guild, settings) ||
            await message.guild.roles.create({ name: 'Jail', color: 0x808080, reason: 'Jail command' });
        if (!role.editable) return reply(message, 'error', 'Cannot Jail', 'The Jail role is above my highest role.');

        // auch neue Channels bekommen die Sperre
        for (const channel of message.guild.channels.cache.values()) {
            if (!channel.permissionOverwrites || channel.permissionOverwrites.cache.has(role.id)) continue;
            await channel.permissionOverwrites.create(role, {
                SendMessages: false, SendMessagesInThreads: false, AddReactions: false, Speak: false
            }).catch(() => {});
        }
        const reason = reasonFrom(args);
        await target.roles.add(role, reason);
        await logModAction(supabase, message, target.id, 'jail', reason, { target_tag: target.user.tag });
        const values = { user: target.user.username, server: message.guild.name, reason };
        const text = (settings?.jail_message || 'You are in jail!').replace(/\{(user|server|reason)\}/g, (all, key) => values[key]);
        await target.send({ content: text.slice(0, 2000), allowedMentions: { parse: [] } }).catch(() => {}); // DMs können zu sein
        await jailLog(message, settings, 'User Jailed', `${target} (${target.user.tag})\n**Reason:** ${reason}`);
        return reply(message, 'success', 'User Jailed', `**${target.user.tag}**\n**Reason:** ${reason}`);
    }),

    unjail: mod('ManageRoles', 'Release from jail', async (message, args, { supabase }) => {
        const target = await getTarget(message, args[0], '!unjail @User');
        if (!target) return;
        const settings = await getJailSettings(supabase, message.guild.id);
        const role = findJail(message.guild, settings);
        if (!role || !target.roles.cache.has(role.id)) return reply(message, 'info', 'Not Jailed', `${target} is not in jail.`);
        await target.roles.remove(role);
        await logModAction(supabase, message, target.id, 'unjail');
        await jailLog(message, settings, 'User Released', `${target} (${target.user.tag})`);
        return reply(message, 'success', 'User Released', `**${target.user.tag}**`);
    }),

    'jail-list': mod('ManageRoles', 'Show jailed users', async (message, args, { supabase }) => {
        await message.guild.members.fetch();
        const members = findJail(message.guild, await getJailSettings(supabase, message.guild.id))?.members;
        return reply(message, 'info', `Users in Jail (${members?.size || 0})`,
            members?.map(m => `• ${m.user.tag} (\`${m.id}\`)`).join('\n') || 'No users in jail.');
    }),

    drag: mod('MoveMembers', 'Drag a user to your VC', async (message, args, { supabase }) => {
        const target = await getTarget(message, args[0], '!drag @User');
        if (!target) return;
        const mine = message.member.voice.channel;
        if (!mine || !target.voice.channel) return reply(message, 'error', 'Not in VC', 'You both need to be in a voice channel.');
        await target.voice.setChannel(mine);
        await logModAction(supabase, message, target.id, 'drag', 'N/A', { to_channel: mine.id });
        return reply(message, 'success', 'User Dragged', `${target} → ${mine}`);
    }),

    moveall: mod('MoveMembers', 'Move everyone to your VC', async (message, args, { supabase }) => {
        const mine = message.member.voice.channel;
        if (!mine) return reply(message, 'error', 'Not in VC', 'You are not in a voice channel!');
        let count = 0;
        const sources = message.guild.channels.cache.filter(c => c.type === ChannelType.GuildVoice && c.id !== mine.id);
        for (const channel of sources.values()) {
            for (const member of channel.members.values()) {
                await member.voice.setChannel(mine).then(() => count++).catch(() => {});
            }
        }
        await logModAction(supabase, message, null, 'moveall', 'N/A', { moved_count: count, to_channel: mine.id });
        return reply(message, 'success', 'Moved', `${count} users moved to ${mine}.`);
    }),

    wordfilter: mod('ManageMessages', 'Manage word filter', async (message, args, { client, supabase }) => {
        const action = args[0]?.toLowerCase();
        const word = args[1]?.toLowerCase();
        const guildId = message.guild.id;

        if (action === 'list') {
            const data = await db(supabase.from('wordfilter').select('word').eq('guild_id', guildId));
            return reply(message, 'info', `Filtered Words (${data.length})`,
                data.map(w => `||${w.word}||`).join(', ') || 'No words filtered.');
        }
        if (!['add', 'remove'].includes(action) || !word) return usage(message, '!wordfilter <add|remove|list> [Word]');

        await db(supabase.from('wordfilter').delete().eq('guild_id', guildId).eq('word', word));
        if (action === 'add') await db(supabase.from('wordfilter').insert({ guild_id: guildId, word }));
        client.wordfilters?.delete(guildId); // Cache neu laden
        await logModAction(supabase, message, null, `wordfilter_${action}`, word);
        return reply(message, 'success', action === 'add' ? 'Word Added' : 'Word Removed', `||${word}||`);
    })
};

module.exports = {
    category: 'Moderation', subCommands, init, findJail, getJailSettings,
    mod, reply, usage, parseId, getTarget, reasonFrom, logModAction, getHardBan
};
