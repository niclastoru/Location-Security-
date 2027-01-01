// Begrüßung auf einem neuen Server: wer Akhi ist und wie es losgeht (Vorschau: !setup intro)
const {
    ContainerBuilder, TextDisplayBuilder, SectionBuilder, ThumbnailBuilder, SeparatorBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    StringSelectMenuBuilder, ChannelType, AuditLogEvent, MessageFlags, Events
} = require('discord.js');

const SITE = 'https://akhibot.com';
const WAIT = 5000; // so lange hat die Server-Whitelist Zeit, den Server wieder zu verlassen
const CHAT = /general|chat|allgemein|lounge|main|talk/i;
const NEEDED = {
    ManageChannels: 'Manage Channels', ManageRoles: 'Manage Roles', ManageMessages: 'Manage Messages', KickMembers: 'Kick Members',
    BanMembers: 'Ban Members', ModerateMembers: 'Timeout Members', ViewAuditLog: 'View Audit Log'
};
// Befehle, die es nicht (mehr) gibt, werden beim Anzeigen weggelassen
const TOPICS = {
    protect: { title: 'Protection', emoji: '🛡️', about: 'I stop raids, nukes, spam and bad links on my own.', commands: ['antinuke', 'antiraid', 'automod', 'warn', 'timeout', 'ban'] },
    fun: { title: 'Fun', emoji: '💘', about: 'Cards and small games for your chat.', commands: ['profile', 'ship', 'aura', 'rizz', 'quote'] },
    casino: { title: 'Casino and coins', emoji: '🎰', about: 'Earn coins, spend them and risk them.', commands: ['daily', 'work', 'slots', 'blackjack', 'roulette', 'shop'] },
    music: { title: 'Music', emoji: '🎵', about: 'Songs, radio and lyrics in your voice channel.', commands: ['play', 'lyrics', 'radio', 'queue', 'skip'] },
    levels: { title: 'Levels and giveaways', emoji: '🎉', about: 'Reward active members and give things away.', commands: ['level', 'leaderboard', 'gstart'] },
    team: { title: 'Tickets and voice', emoji: '🎫', about: 'Help your members and let them create their own voice channels.', commands: ['ticketpanel', 'voicemaster', 'modmail'] }
};

const text = content => new TextDisplayBuilder().setContent(content.slice(0, 3800));
const row = (...parts) => new ActionRowBuilder().addComponents(parts);
const link = (label, emoji, path) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setEmoji(emoji).setURL(`${SITE}/${path}`);
const payload = (box, extra = 0, users = []) => ({ components: [box], flags: MessageFlags.IsComponentsV2 | extra, allowedMentions: { parse: [], users } });
const prefixOf = (client, guildId) => client.prefixes.get(guildId) || '!';

// user: wer den Bot hinzugefügt hat (oder null). dm: Nachricht geht privat raus, dort gehen nur Links
function greeting(client, guild, user, dm = false) {
    const prefix = prefixOf(client, guild.id);
    const mine = guild.members.me?.permissions;
    const missing = mine ? Object.keys(NEEDED).filter(name => !mine.has(name)).map(name => NEEDED[name]) : [];
    const box = new ContainerBuilder().setAccentColor(0x7C3AED)
        .addSectionComponents(new SectionBuilder()
            .addTextDisplayComponents(text(`## 👋 Hi, I'm ${client.user.displayName}!\nThanks for adding me${user ? `, ${user}` : ''}${dm ? ` to **${guild.name}**` : ''}. I do protection, music, levels, games, giveaways, tickets and more. All of it is free.`))
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(client.user.displayAvatarURL({ size: 256 }))))
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(text([
            '### Ready in 3 steps',
            `**1.** ${dm ? `Type \`/setup\` on your server` : `Press **Set me up** or type \`/setup\``}, then choose **Quick start**.`,
            '**2.** In the server settings, move my role to the top. Otherwise I cannot protect you from everyone.',
            `**3.** Try it: \`${prefix}profile\`, \`${prefix}daily\` or \`${prefix}play\` with a song.`
        ].join('\n')));
    if (missing.length) box.addTextDisplayComponents(text(`⚠️ I am missing permissions: **${missing.join(', ')}**. Some features will not work without them.`));
    if (!dm) {
        box.addActionRowComponents(row(
            new ButtonBuilder().setCustomId('hi_setup').setLabel('Set me up').setEmoji('⚙️').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId('hi_tour').setLabel('What can you do?').setEmoji('✨').setStyle(ButtonStyle.Primary)));
    }
    return payload(box
        .addActionRowComponents(row(link('Dashboard', '💻', 'dashboard.html'), link('All commands', '📚', 'commands.html')))
        .addTextDisplayComponents(text(`-# My prefix here is \`${prefix}\`, and many commands also work with \`/\` • Help: \`/help\``)), 0, user ? [user.id] : []);
}

function tour(client, guildId, name) {
    const prefix = prefixOf(client, guildId);
    const topic = TOPICS[name];
    const lines = topic
        ? topic.commands.filter(c => client.commands.has(c)).map(c => `\`${prefix}${c}\` – ${client.commands.get(c).description}`)
        : Object.values(TOPICS).map(t => `${t.emoji} **${t.title}** – ${t.about}`);
    return payload(new ContainerBuilder().setAccentColor(0x7C3AED)
        .addTextDisplayComponents(text(topic
            ? `## ${topic.emoji} ${topic.title}\n${topic.about}\n\n${lines.join('\n')}`
            : `## ✨ What I can do\n${lines.join('\n')}\n\nChoose something below to see the commands.`))
        .addActionRowComponents(row(new StringSelectMenuBuilder().setCustomId('hi_topic').setPlaceholder('Choose a topic')
            .addOptions(Object.entries(TOPICS).map(([value, t]) => ({ label: t.title, value, emoji: { name: t.emoji }, description: t.about, default: value === name })))))
        .addActionRowComponents(row(link('All commands', '📚', 'commands.html'))));
}

// System-Kanal, sonst ein Chat, den alle sehen, sonst irgendein Kanal, in den der Bot schreiben darf
function findChannel(guild) {
    const canWrite = c => c?.permissionsFor(guild.members.me)?.has(['ViewChannel', 'SendMessages']);
    if (canWrite(guild.systemChannel)) return guild.systemChannel;
    const open = [...guild.channels.cache.filter(c => c.type === ChannelType.GuildText && canWrite(c)).values()].sort((a, b) => a.rawPosition - b.rawPosition);
    const everyone = open.filter(c => c.permissionsFor(guild.roles.everyone)?.has(['ViewChannel', 'SendMessages']));
    return everyone.find(c => CHAT.test(c.name)) || everyone[0] || open[0] || null;
}

async function whoAdded(guild) {
    if (!guild.members.me?.permissions.has('ViewAuditLog')) return null;
    const entries = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 5 }).then(log => log.entries, () => null);
    const entry = entries?.find(e => e.targetId === guild.client.user.id && Date.now() - e.createdTimestamp < 120000);
    return entry?.executor || null;
}

async function greet(client, guild) {
    if (!client.guilds.cache.has(guild.id)) return; // schon wieder weg (Whitelist)
    const user = await whoAdded(guild);
    const channel = findChannel(guild);
    if (channel && await channel.send(greeting(client, guild, user)).then(() => true, () => false)) return;
    // kein Kanal frei: privat an die Person, die den Bot hinzugefügt hat, sonst an den Besitzer
    const target = user || await guild.fetchOwner().catch(() => null);
    await target?.send(greeting(client, guild, null, true)).catch(() => {});
}

function init(client, supabase) {
    client.on(Events.GuildCreate, guild => {
        setTimeout(() => greet(client, guild).catch(error => console.error('Begrüßung:', error.message)), WAIT).unref();
    });
    client.on(Events.InteractionCreate, async interaction => {
        if (!interaction.isMessageComponent() || !interaction.inCachedGuild() || !interaction.customId.startsWith('hi_')) return;
        if (client.blacklist?.has(interaction.user.id)) return;
        try {
            if (interaction.customId === 'hi_topic') return await interaction.update(tour(client, interaction.guild.id, interaction.values[0]));
            if (interaction.customId === 'hi_tour') {
                const view = tour(client, interaction.guild.id);
                return await interaction.reply({ ...view, flags: view.flags | MessageFlags.Ephemeral });
            }
            if (!interaction.memberPermissions.has('Administrator')) {
                return await interaction.reply({ content: '❌ Only administrators can set me up. Press **What can you do?** to look around.', flags: MessageFlags.Ephemeral });
            }
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const { guild, member, user } = interaction;
            await interaction.editReply(await require('./setup').home({ guild, member, user, supabase, interaction, prefix: prefixOf(client, guild.id) }));
        } catch (error) {
            console.error('Begrüßung:', error);
            const answer = { content: '❌ Something went wrong. Please try again.', flags: MessageFlags.Ephemeral };
            await (interaction.replied || interaction.deferred ? interaction.followUp(answer) : interaction.reply(answer)).catch(() => {});
        }
    });
}

module.exports = { init, greeting, TOPICS };
