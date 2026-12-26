const {
    ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SectionBuilder, ThumbnailBuilder,
    MediaGalleryBuilder, MediaGalleryItemBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    MessageFlags, version
} = require('discord.js');

// ===================== UI =====================
const COLORS = { success: 0x57F287, error: 0xED4245, info: 0x5865F2, boost: 0xFF73FA };

function card(message, title, body, { color = COLORS.info, thumbnail, image } = {}) {
    const box = new ContainerBuilder().setAccentColor(color);
    const head = new TextDisplayBuilder().setContent(`## ${title}\n${String(body).slice(0, 3600)}`);
    if (thumbnail) {
        box.addSectionComponents(new SectionBuilder().addTextDisplayComponents(head)
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnail)));
    } else {
        box.addTextDisplayComponents(head);
    }
    if (image) {
        box.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(image)));
        box.addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setLabel('Download').setStyle(ButtonStyle.Link).setURL(image)));
    }
    return box
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(new TextDisplayBuilder()
            .setContent(`-# ${message.author.tag} • <t:${Math.floor(Date.now() / 1000)}:f>`));
}
const v2 = box => ({ components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
const reply = (message, title, body, options) => message.reply(v2(card(message, title, body, options)));
const fail = (message, body) => reply(message, '❌ Error', body, { color: COLORS.error });
const ok = (message, title, body) => reply(message, `✅ ${title}`, body, { color: COLORS.success });

// ===================== HELPER =====================
const time = (ms, style = 'D') => `<t:${Math.floor(ms / 1000)}:${style}>`;
const parseId = arg => arg?.match(/^(?:<@!?)?(\d{17,20})>?$/)?.[1];
const STATUS = { online: '🟢 Online', idle: '🟡 Idle', dnd: '🔴 Do not disturb', offline: '⚫ Offline' };

async function getUser(message, arg) {
    const id = parseId(arg);
    return (id && await message.client.users.fetch(id).catch(() => null)) || message.author;
}
const getMember = (message, id) => message.guild.members.fetch(id).catch(() => null);

const command = (description, aliases, execute, permissions) =>
    ({ aliases, description, permissions, category: 'Utility', execute });

const guildImage = (title, getUrl) => message => {
    const image = getUrl(message.guild);
    return image ? reply(message, title, message.guild.name, { image }) : fail(message, `This server has no ${title.toLowerCase()}.`);
};

// ===================== COMMANDS =====================
const subCommands = {

    useravatar: command('Show a user\'s avatar', ['av', 'avatar'], async (message, args) => {
        const user = await getUser(message, args[0]);
        return reply(message, `${user.username}'s Avatar`, `${user}`, { image: user.displayAvatarURL({ size: 1024 }) });
    }),

    sav: command('Show a server avatar', ['serverav', 'serveravatar', 'myavatar'], async (message, args) => {
        const member = await getMember(message, parseId(args[0]) || message.author.id);
        if (!member) return fail(message, 'User is not on this server.');
        return reply(message, `${member.displayName}'s Server Avatar`, `${member}`,
            { image: member.displayAvatarURL({ size: 1024 }) });
    }),

    userbanner: command('Show a user\'s banner', ['ub', 'banner', 'ubanner'], async (message, args) => {
        const user = await (await getUser(message, args[0])).fetch(true);
        const image = user.bannerURL({ size: 1024 });
        return image ? reply(message, `${user.username}'s Banner`, `${user}`, { image }) : fail(message, `${user.username} has no banner.`);
    }),

    guildbanner: command('Show the server banner', ['serverbanner', 'gbanner'], guildImage('Banner', g => g.bannerURL({ size: 1024 }))),
    guildicon: command('Show the server icon', ['servericon', 'gicon'], guildImage('Icon', g => g.iconURL({ size: 1024 }))),
    guildsplash: command('Show the server splash', ['serversplash', 'gsplash'], guildImage('Splash', g => g.splashURL({ size: 1024 }))),

    base64: command('Encode or decode Base64', ['b64'], (message, args) => {
        const action = args[0]?.toLowerCase();
        const input = args.slice(1).join(' ');
        const encode = ['encode', 'e'].includes(action);
        if (!input || (!encode && !['decode', 'd'].includes(action))) return fail(message, '`!base64 <encode|decode> <text>`');
        if (!encode && !/^[A-Za-z0-9+/_-]+={0,2}$/.test(input)) return fail(message, 'Invalid Base64 string.');
        const output = Buffer.from(input, encode ? 'utf-8' : 'base64').toString(encode ? 'base64' : 'utf-8');
        return ok(message, encode ? 'Encoded' : 'Decoded', `\`\`\`\n${output.replaceAll('```', "'''").slice(0, 3500)}\n\`\`\``);
    }),

    boosters: command('Show server boosters', ['boosts', 'booster'], async (message) => {
        await message.guild.members.fetch();
        const list = message.guild.members.cache.filter(m => m.premiumSince)
            .map(m => `• ${m} since ${time(m.premiumSinceTimestamp)}`).join('\n');
        return reply(message, '🚀 Server Boosts',
            `**${message.guild.premiumSubscriptionCount || 0}** boosts • Level ${message.guild.premiumTier}\n\n${list || 'No boosters yet!'}`,
            { color: COLORS.boost, thumbnail: message.guild.iconURL() });
    }),

    botinfo: command('Show bot information', ['bs', 'bot'], (message) => {
        const { client } = message;
        const members = client.guilds.cache.reduce((sum, g) => sum + g.memberCount, 0);
        return reply(message, '🤖 Bot Status', [
            `**Name:** ${client.user.tag}`,
            `**Servers:** ${client.guilds.cache.size} • **Members:** ${members}`,
            `**Channels:** ${client.channels.cache.size}`,
            `**Online since:** ${time(Date.now() - client.uptime, 'R')}`,
            `**Created:** ${time(client.user.createdTimestamp)}`,
            `**discord.js:** v${version} • **Node:** ${process.version}`,
            `**Memory:** ${(process.memoryUsage().heapUsed / 1048576).toFixed(1)} MB`
        ].join('\n'), { thumbnail: client.user.displayAvatarURL({ size: 256 }) });
    }),

    chat: command('Chat with the bot (simulation)', ['talk'], (message, args) => {
        if (!args.length) return fail(message, '`!chat <message>`');
        const answers = ['Interesting! Tell me more.', 'I see, understood.', '🤔 That\'s a good question!',
            'I need to think about that...', 'Really? I didn\'t know that!'];
        return reply(message, '💬 Chat', answers[Math.floor(Math.random() * answers.length)]);
    }),

    ping: command('Check bot latency', ['ms', 'latency'], async (message) => {
        const sent = await reply(message, '🏓 Pinging…', 'One moment.');
        const ping = sent.createdTimestamp - message.createdTimestamp;
        const color = ping < 150 ? 0x57F287 : ping < 300 ? 0xFEE75C : 0xED4245;
        await sent.edit(v2(card(message, '🏓 Pong!',
            `**took ${ping}ms to ping Ur mother**\n\n📡 API: ${Math.round(message.client.ws.ping)}ms\n🖥️ Bot: ${ping}ms`, { color })));
    }),

    snipe: command('Show the last deleted message', [], (message) => {
        const snipe = message.client.snipes.get(message.channel.id);
        if (!snipe) return reply(message, 'Snipe', 'Nothing was deleted here recently.');
        const links = snipe.attachments?.map((url, i) => `[Attachment ${i + 1}](${url})`).join(' • ') || '';
        const picture = snipe.attachments?.find(url => /\.(jpe?g|png|gif|webp)(\?|$)/i.test(url));
        return reply(message, `🗑️ ${snipe.author}`, `${snipe.content || '*No text*'}\n\n${links}\n-# Deleted at ${snipe.time}`,
            { image: picture, thumbnail: snipe.avatar });
    }),

    clearsnipe: command('Clear the snipe cache', ['cs'], (message) => {
        message.client.snipes.delete(message.channel.id);
        return ok(message, 'Snipe Cleared', `${message.channel}`);
    }, 'ManageMessages'),

    dump: command('Export channel messages', ['export'], async (message, args) => {
        const limit = Math.min(Math.max(parseInt(args[0], 10) || 50, 1), 100);
        const messages = await message.channel.messages.fetch({ limit });
        const lines = [...messages.values()].reverse().map(m =>
            `[${m.createdAt.toISOString()}] ${m.author.tag}: ${m.content} ${m.attachments.map(a => a.url).join(' ')}`);
        return message.reply({
            content: '📄 Channel dump:',
            files: [{ attachment: Buffer.from(lines.join('\n') || 'No messages'), name: `dump-${message.channel.name}.txt` }]
        });
    }, 'ManageMessages'),

    stealemoji: command('Add an emoji to this server', ['steal', 'addemoji'], async (message, args) => {
        const custom = message.content.match(/<(a?):(\w{2,32}):(\d{17,20})>/);
        const url = custom
            ? `https://cdn.discordapp.com/emojis/${custom[3]}.${custom[1] ? 'gif' : 'png'}`
            : args.find(a => a.startsWith('https://')) || message.attachments.first()?.url;
        const name = (args[0] && /^\w{2,32}$/.test(args[0]) ? args[0] : custom?.[2]);
        if (!url || !name) return fail(message, '`!steal <emoji>` or `!steal <name> <url/image>`');
        const emoji = await message.guild.emojis.create({ name, attachment: url }).catch(() => null);
        return emoji ? ok(message, 'Emoji Added', `${emoji} \`:${emoji.name}:\``)
            : fail(message, 'Could not add the emoji (no free slot, file too big or missing permission).');
    }, 'ManageGuildExpressions'),

    userinfo: command('Detailed user information', ['ui'], async (message, args) => {
        const member = await getMember(message, parseId(args[0]) || message.author.id);
        if (!member) return fail(message, 'User is not on this server. Use `!whois`.');
        const roles = member.roles.cache.filter(r => r.id !== message.guild.id).sort((a, b) => b.position - a.position);
        return reply(message, member.user.tag, [
            `**ID:** ${member.id}`,
            `**Status:** ${STATUS[member.presence?.status] || STATUS.offline}`,
            `**Nickname:** ${member.nickname || 'None'}`,
            `**Account:** ${time(member.user.createdTimestamp)}`,
            `**Joined:** ${time(member.joinedTimestamp)}`,
            `**Booster:** ${member.premiumSince ? `since ${time(member.premiumSinceTimestamp)}` : 'No'}`,
            '', `**Roles (${roles.size}):** ${[...roles.values()].slice(0, 40).join(' ') || 'None'}`
        ].join('\n'), { color: member.displayColor || COLORS.info, thumbnail: member.displayAvatarURL({ size: 256 }) });
    }),

    whois: command('Quick user information', ['who'], async (message, args) => {
        const user = await getUser(message, args[0]);
        const member = await getMember(message, user.id);
        return reply(message, user.tag, [
            `**ID:** ${user.id}`,
            `**Status:** ${STATUS[member?.presence?.status] || STATUS.offline}`,
            `**Account:** ${time(user.createdTimestamp)}`,
            `**Joined:** ${member ? time(member.joinedTimestamp) : 'Not on this server'}`
        ].join('\n'), { thumbnail: user.displayAvatarURL({ size: 256 }) });
    }),

    serverinfo: command('Show server information', ['si', 'guildinfo'], (message) => {
        const g = message.guild;
        return reply(message, g.name, [
            `👑 **Owner:** <@${g.ownerId}>`,
            `🆔 **ID:** ${g.id}`,
            `📅 **Created:** ${time(g.createdTimestamp)}`,
            `👥 **Members:** ${g.memberCount}`,
            `💬 **Channels:** ${g.channels.cache.size}`,
            `🎭 **Roles:** ${g.roles.cache.size - 1}`,
            `🚀 **Boosts:** ${g.premiumSubscriptionCount || 0} (Level ${g.premiumTier})`,
            `🌍 **Language:** ${g.preferredLocale}`
        ].join('\n'), { thumbnail: g.iconURL({ size: 256 }) });
    }),

    membercount: command('Show member count', ['mc', 'members'], async (message) => {
        const members = await message.guild.members.fetch();
        const bots = members.filter(m => m.user.bot).size;
        const online = members.filter(m => m.presence && m.presence.status !== 'offline').size;
        return reply(message, `Members of ${message.guild.name}`,
            `**Total:** ${message.guild.memberCount}\n👤 Humans: **${message.guild.memberCount - bots}**\n🤖 Bots: **${bots}**\n🟢 Online: **${online}**`,
            { thumbnail: message.guild.iconURL() });
    }),

    vc: command('Voice channel information', ['voice', 'voiceinfo'], (message) => {
        const channel = message.member.voice.channel;
        if (!channel) return fail(message, 'You are not in a voice channel!');
        const list = channel.members.map(m => `• ${m}`).join('\n');
        return reply(message, `🔊 ${channel.name}`,
            `**Users:** ${channel.members.size}${channel.userLimit ? `/${channel.userLimit}` : ''}\n**Bitrate:** ${channel.bitrate / 1000} kbps\n\n${list}`);
    })
};

module.exports = { category: 'Utility', subCommands };
