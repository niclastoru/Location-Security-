// Modmail: Mitglieder schreiben dem Bot per DM, das Team antwortet im Channel mit !reply
const { ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits, MessageFlags, Events, escapeMarkdown } = require('discord.js');
const { db } = require('../lib/db');
const { getConfig, change } = require('../lib/mod-config');
const { card } = require('../lib/confirm');
const { reply, usage, parseId } = require('./moderation');

const BLUE = 0x5865F2, GREEN = 0x57F287, RED = 0xED4245;
const by = async (supabase, column, value) => (await db(supabase.from('modmail_sessions').select('*').eq(column, value).limit(1)))[0];
const drop = (supabase, userId) => db(supabase.from('modmail_sessions').delete().eq('user_id', userId));

// Dateien mitschicken; sind sie zu groß, nur den Link
async function sendWithFiles(target, content, attachments) {
    const files = [...attachments.values()].slice(0, 5).map(a => ({ attachment: a.url, name: a.name }));
    const payload = { content: content.slice(0, 2000), allowedMentions: { parse: [] } };
    try {
        return await target.send({ ...payload, files });
    } catch (error) {
        if (!files.length || error.code === 50007) throw error;
        return target.send({ ...payload, content: `${content}\n${files.map(f => f.attachment).join('\n')}`.slice(0, 2000) });
    }
}

// ===================== DM VOM MITGLIED =====================
const waiting = new Map(); // userId -> { message, until }: erste Nachricht, bis der Server gewählt ist
const opening = new Set();

async function handleDm(message, client, supabase) {
    const { author } = message;
    const session = await by(supabase, 'user_id', author.id);
    if (session) {
        const channel = client.guilds.cache.get(session.guild_id)?.channels.cache.get(session.channel_id);
        if (channel) {
            await sendWithFiles(channel, `**${escapeMarkdown(author.username)}:** ${message.content}`, message.attachments);
            return message.react('✅').catch(() => {});
        }
        await drop(supabase, author.id); // Channel wurde gelöscht
    }
    if (waiting.get(author.id)?.until > Date.now()) return; // Auswahl steht schon da
    const rows = await db(supabase.from('mod_config').select('guild_id').not('config->modmail', 'eq', 'null').limit(1000));
    const servers = [];
    for (const { guild_id: id } of rows) {
        const guild = client.guilds.cache.get(id);
        const settings = guild && (await getConfig(supabase, id)).modmail;
        if (!settings || settings.blocked.includes(author.id) || servers.length >= 25) continue;
        if (await guild.members.fetch(author.id).catch(() => null)) servers.push({ label: guild.name.slice(0, 100), value: id });
    }
    if (!servers.length) return;
    waiting.set(author.id, { message, until: Date.now() + 5 * 60000 });
    return message.reply(card(BLUE, '## 📬 Contact a server team\nChoose the server. I will then forward your message to its team.',
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('mm_open').setPlaceholder('Choose a server').addOptions(servers))));
}

const CLOSE = () => new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('mm_close').setLabel('Close').setEmoji('🔒').setStyle(ButtonStyle.Secondary));

async function open(interaction, client, supabase) {
    const { user } = interaction;
    const guild = client.guilds.cache.get(interaction.values[0]);
    const settings = guild && (await getConfig(supabase, guild.id)).modmail;
    const member = await guild?.members.fetch(user.id).catch(() => null);
    if (!settings || !member || settings.blocked.includes(user.id)) return interaction.editReply(card(RED, '❌ This server is not available.'));
    if (await by(supabase, 'user_id', user.id)) return interaction.editReply(card(BLUE, 'You already have an open conversation. Just write here.'));
    const channel = await guild.channels.create({
        name: `mail-${user.username}`.slice(0, 100), type: ChannelType.GuildText, parent: settings.category, // Rechte kommen von der Kategorie
        topic: `Modmail ${user.id}`, reason: 'Modmail'
    });
    try {
        await db(supabase.from('modmail_sessions').insert({ user_id: user.id, guild_id: guild.id, channel_id: channel.id }));
    } catch (error) {
        await channel.delete().catch(() => {});
        throw error;
    }
    await channel.send(card(BLUE, [
        `## 📬 ${escapeMarkdown(user.tag)}`, `${member} (\`${user.id}\`)`,
        `Account: <t:${Math.floor(user.createdTimestamp / 1000)}:R> • Joined: <t:${Math.floor(member.joinedTimestamp / 1000)}:R>`,
        '', 'Answer with `!reply <text>`. Everything else stays internal.', '`!modmail close` ends the conversation.'
    ].join('\n'), CLOSE()));
    const first = waiting.get(user.id)?.message;
    waiting.delete(user.id);
    if (first) await sendWithFiles(channel, `**${escapeMarkdown(user.username)}:** ${first.content}`, first.attachments);
    return interaction.editReply(card(GREEN, `✅ You are connected with the team of **${escapeMarkdown(guild.name)}**.\nWrite here, their answers appear here too. ✅ means your message was sent.`, CLOSE()));
}

// ===================== SCHLIESSEN =====================
async function transcript(channel) {
    const lines = [];
    let before;
    for (let i = 0; i < 10; i++) {
        const page = await channel.messages.fetch({ limit: 100, before });
        for (const m of page.values()) {
            const files = m.attachments.map(a => a.url).join(' ');
            if (m.content || files) lines.push(`[${m.createdAt.toISOString()}] ${m.author.tag}: ${m.content} ${files}`.trim());
        }
        if (page.size < 100) break;
        before = page.last().id;
    }
    return lines.reverse().join('\n');
}

async function close(session, client, supabase, closedBy) {
    await drop(supabase, session.user_id);
    const guild = client.guilds.cache.get(session.guild_id);
    const channel = guild?.channels.cache.get(session.channel_id);
    if (!channel) return;
    const settings = (await getConfig(supabase, guild.id)).modmail;
    const log = guild.channels.cache.get(settings?.log);
    const saved = await transcript(channel).then(text => log?.send({
        content: `🔒 Modmail with <@${session.user_id}> (\`${session.user_id}\`) closed by ${closedBy}`, allowedMentions: { parse: [] },
        files: [{ attachment: Buffer.from(text || 'empty'), name: `modmail-${session.user_id}.txt` }]
    })).catch(error => {
        console.error('Modmail Verlauf:', error.message);
        return null;
    });
    const user = await client.users.fetch(session.user_id).catch(() => null);
    await user?.send(card(BLUE, `🔒 The conversation with **${escapeMarkdown(guild.name)}** is closed. Write again to open a new one.`)).catch(() => {});
    // Ohne gespeicherten Verlauf bleibt der Channel lieber stehen
    if (saved) await channel.delete('Modmail closed');
    else await channel.send(card(RED, '⚠️ Closed, but I could not save the history in the log channel. Delete this channel yourself when you no longer need it.')).catch(() => {});
}

// ===================== EREIGNISSE =====================
function init(client, supabase) {
    client.on(Events.MessageCreate, async message => {
        if (message.guildId || message.author.bot || client.blacklist?.has(message.author.id)) return;
        try {
            await handleDm(message, client, supabase);
        } catch (error) {
            console.error('Modmail:', error.message);
            await message.react('⚠️').catch(() => {}); // Nachricht kam nicht an
        }
    });
    client.on(Events.InteractionCreate, async interaction => {
        if (!interaction.isMessageComponent() || !['mm_open', 'mm_close'].includes(interaction.customId)) return;
        const { user } = interaction;
        try {
            await interaction.deferUpdate();
            if (interaction.customId === 'mm_open') {
                if (opening.has(user.id)) return;
                opening.add(user.id);
                try {
                    await open(interaction, client, supabase);
                } finally {
                    opening.delete(user.id);
                }
            } else {
                const session = await by(supabase, ...(interaction.guildId ? ['channel_id', interaction.channelId] : ['user_id', user.id]));
                if (session) await close(session, client, supabase, `${user}`);
                if (!interaction.guildId) await interaction.editReply(card(BLUE, '🔒 Closed.'));
            }
        } catch (error) {
            console.error('Modmail:', error.message);
            await interaction.followUp({ content: '❌ Something went wrong. Please try again later.', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
    });
    client.on(Events.ChannelDelete, channel => {
        if (channel.topic?.startsWith('Modmail ')) db(supabase.from('modmail_sessions').delete().eq('channel_id', channel.id)).catch(() => {});
    });
}

// ===================== BEFEHLE =====================
// legt Kategorie und Log an, Ergebnis: Einstellungen für mod_config
async function createChannels(guild, role, old) {
    const { me } = guild.members;
    const rights = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles];
    const category = await guild.channels.create({
        name: 'Modmail', type: ChannelType.GuildCategory, reason: 'Modmail', permissionOverwrites: [
            { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] }, { id: role.id, allow: rights }, { id: me.id, allow: rights }]
    });
    const log = await guild.channels.create({ name: 'modmail-log', type: ChannelType.GuildText, parent: category.id, reason: 'Modmail' });
    return { category: category.id, log: log.id, blocked: old?.blocked || [] };
}

async function setup(message, role, supabase) {
    const { guild } = message;
    if (!guild.members.me.permissions.has(['ManageChannels', 'ManageRoles'])) return reply(message, 'error', 'Modmail', 'I need **Manage Channels** and **Manage Roles**.');
    const old = (await getConfig(supabase, guild.id)).modmail;
    if (guild.channels.cache.has(old?.category)) return reply(message, 'info', 'Modmail', 'Modmail is already on. Turn it off first: `!modmail off`');
    const settings = await createChannels(guild, role, old);
    return change(message, supabase, reply, 'Modmail', config => {
        config.modmail = settings;
        return `Modmail is on. ${role} can see the messages in **Modmail**.\nMembers just send me a DM. Your team answers with \`!reply <text>\`.`;
    });
}

async function modmail(message, args, { supabase, client }) {
    const action = args[0]?.toLowerCase();
    const { member, guild } = message;
    if (action === 'close') {
        const session = await by(supabase, 'channel_id', message.channel.id);
        return session ? close(session, client, supabase, `${message.author}`) : reply(message, 'error', 'Modmail', 'Use this inside a modmail channel.');
    }
    if (!member.permissions.has('Administrator')) return reply(message, 'error', 'Not Allowed', 'Only administrators can change modmail.');
    if (action === 'setup') {
        const role = message.mentions.roles.first();
        return role ? setup(message, role, supabase) : usage(message, '!modmail setup @TeamRole');
    }
    if (action === 'off') return change(message, supabase, reply, 'Modmail', config => { config.modmail = null; return 'Modmail is off. You can delete the category yourself.'; });
    if (action === 'block') {
        const id = parseId(args[1]);
        if (!id) return usage(message, '!modmail block @User  (again = unblock)');
        if (!(await getConfig(supabase, guild.id)).modmail) return reply(message, 'error', 'Modmail', 'Modmail is off.');
        return change(message, supabase, reply, 'Modmail', config => {
            const { modmail: m } = config;
            const known = m.blocked.includes(id);
            m.blocked = known ? m.blocked.filter(b => b !== id) : [...m.blocked, id];
            return `<@${id}> ${known ? 'can write again' : 'can no longer open modmail'}.`;
        });
    }
    const settings = (await getConfig(supabase, guild.id)).modmail;
    return reply(message, 'info', 'Modmail', `${settings ? `On, log: <#${settings.log}>` : 'Off.'}\n\`!modmail setup @TeamRole\` • \`!modmail off\`\n\`!modmail block @User\` • \`!modmail close\` • \`!reply <text>\``);
}

async function answer(message, args, { supabase, client }) {
    const session = await by(supabase, 'channel_id', message.channel.id);
    if (!session) return reply(message, 'error', 'Modmail', 'Use this inside a modmail channel.');
    // Text so übernehmen, wie er geschrieben wurde, mit Zeilenumbrüchen
    const text = message.content.replace(/^[\s\S]*?(?:reply|antwort)\b/i, '').trim();
    if (!text && !message.attachments.size) return usage(message, '!reply <text>');
    if (text.length > 1800) return reply(message, 'error', 'Modmail', 'Too long (max. 1800 characters).');
    try {
        const user = await client.users.fetch(session.user_id);
        await sendWithFiles(user, `**${escapeMarkdown(message.guild.name)} Team:** ${text}`, message.attachments);
    } catch (error) {
        console.error('Modmail:', error.message);
        return reply(message, 'error', 'Not Sent', 'The user closed their DMs or left the server.');
    }
    return message.react('✅').catch(() => {});
}

const safe = execute => async (message, args, context) => {
    try {
        return await execute(message, args, context);
    } catch (error) {
        console.error('Modmail:', error.message);
        return reply(message, 'error', 'Modmail', 'That did not work. Did an admin run `supabase/mod_tools.sql`?');
    }
};
const subCommands = {
    modmail: { aliases: ['mm'], category: 'Admin', description: 'Members can write to your team via DM', execute: safe(modmail) },
    reply: { aliases: ['antwort'], category: 'Moderation', description: 'Answer in a modmail channel', execute: safe(answer) }
};

module.exports = { category: 'Admin', subCommands, init, createChannels };
