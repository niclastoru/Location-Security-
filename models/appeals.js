// Entbannungsanträge: Der Knopf steckt in der DM, die vor dem Bann verschickt wird (lib/bans.js)
const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, ChannelType,
    MessageFlags, Events, escapeMarkdown
} = require('discord.js');
const { db } = require('../lib/db');
const { getConfig, change } = require('../lib/mod-config');
const { clearTemp } = require('../lib/bans');
const { card } = require('../lib/confirm');
const { hasArea } = require('./modrole');
const { reply, usage, logModAction, getHardBan } = require('./moderation');

const WAIT = 30 * 864e5; // nach einer Ablehnung
const getAppeal = async (supabase, guildId, userId) =>
    (await db(supabase.from('ban_appeals').select('*').eq('guild_id', guildId).eq('user_id', userId).limit(1)))[0];

// Ergebnis: Text, wenn gerade kein Antrag möglich ist, sonst null
async function blockedText(guild, supabase, userId) {
    const appeal = await getAppeal(supabase, guild.id, userId);
    if (appeal?.status === 'accepted') return `✅ You are unbanned from **${guild.name}**.${appeal.invite ? `\n${appeal.invite}` : ''}`;
    if (appeal?.status === 'pending') return '⏳ Your appeal is still open. Press the button again later to see the answer.';
    if (!await guild.bans.fetch(userId).catch(() => null)) return `✅ You are not banned from **${guild.name}** anymore.`;
    const next = appeal ? new Date(appeal.updated_at).getTime() + WAIT : 0;
    return next > Date.now() ? `❌ Your appeal was denied. You can try again <t:${Math.floor(next / 1000)}:R>.` : null;
}

async function handleUser(interaction, supabase, client) {
    const [, action, guildId] = interaction.customId.split('_');
    const { user } = interaction;
    const guild = client.guilds.cache.get(guildId);
    const config = guild && await getConfig(supabase, guild.id);
    const channel = guild?.channels.cache.get(config?.appeals);
    const whisper = content => (interaction.deferred ? interaction.editReply({ content }) : interaction.reply({ content, flags: MessageFlags.Ephemeral }));
    if (action === 'send') await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!channel) return whisper('This server does not accept appeals.');
    const blocked = await blockedText(guild, supabase, user.id);
    if (blocked) return whisper(blocked);
    if (action === 'open') {
        return interaction.showModal(new ModalBuilder().setCustomId(`ap_send_${guild.id}`).setTitle('Ban appeal').addLabelComponents(
            new LabelBuilder().setLabel('Why should you be unbanned?').setTextInputComponent(new TextInputBuilder().setCustomId('text')
                .setStyle(TextInputStyle.Paragraph).setMinLength(20).setMaxLength(1500).setRequired(true))));
    }
    const ban = await guild.bans.fetch(user.id).catch(() => null);
    // Nach einer Ablehnung wird die alte Zeile ersetzt. Zwei Anträge gleichzeitig verhindert der Schlüssel.
    await db(supabase.from('ban_appeals').delete().eq('guild_id', guild.id).eq('user_id', user.id).eq('status', 'denied'));
    await db(supabase.from('ban_appeals').insert({ guild_id: guild.id, user_id: user.id, status: 'pending' }));
    try {
        await channel.send(card(0x5865F2, [
            '## 📨 Ban appeal', `**User:** ${escapeMarkdown(user.tag)} (\`${user.id}\`)`, `**Banned for:** ${escapeMarkdown(ban?.reason || 'unknown')}`,
            '', escapeMarkdown(interaction.fields.getTextInputValue('text'))
        ].join('\n'), new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`ap_yes_${user.id}`).setLabel('Unban').setEmoji('✅').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`ap_no_${user.id}`).setLabel('Deny').setEmoji('❌').setStyle(ButtonStyle.Danger))));
    } catch (error) {
        await db(supabase.from('ban_appeals').delete().eq('guild_id', guild.id).eq('user_id', user.id));
        throw error;
    }
    return whisper('✅ Your appeal was sent. Press the button above later to see the answer.');
}

async function createInvite(guild) {
    const channel = guild.rulesChannel || guild.systemChannel || guild.channels.cache.find(c => c.type === ChannelType.GuildText &&
        c.permissionsFor(guild.roles.everyone)?.has('ViewChannel') && c.permissionsFor(guild.members.me)?.has('CreateInstantInvite'));
    return channel?.createInvite({ maxUses: 1, maxAge: 7 * 86400, unique: true, reason: 'Appeal accepted' }).then(i => i.url, () => null) || null;
}

async function handleTeam(interaction, supabase) {
    const [, action, userId] = interaction.customId.split('_');
    const { guild, member, user } = interaction;
    if (!member.permissions.has('BanMembers') && !await hasArea(supabase, member, 'ban')) {
        return interaction.reply({ content: '❌ You need the permission to ban members.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferUpdate();
    const say = content => interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    const accepted = action === 'yes';
    if (accepted && await getHardBan(supabase, guild.id, userId).catch(() => null)) return say('❌ This user is hardbanned. An admin must use `unhardban` first.');
    const setStatus = (from, values) => db(supabase.from('ban_appeals').update({ ...values, updated_at: new Date().toISOString() })
        .eq('guild_id', guild.id).eq('user_id', userId).eq('status', from).select());
    // Nur der erste Klick zählt
    if (!(await setStatus('pending', { status: accepted ? 'accepted' : 'denied' })).length) return say('This appeal was already decided.');
    let invite = null;
    if (accepted) {
        try {
            await guild.members.unban(userId, `Appeal accepted by ${user.tag}`);
        } catch (error) {
            if (error.code !== 10026) { // 10026: war schon entbannt
                await setStatus('accepted', { status: 'pending' });
                return say(`❌ I could not unban this user: ${error.message}`);
            }
        }
        await clearTemp(supabase, guild.id, userId, 'ban').catch(() => {});
        invite = await createInvite(guild);
        if (invite) await setStatus('accepted', { invite });
    }
    await logModAction(supabase, { guild, author: user }, userId, accepted ? 'appeal_accept' : 'appeal_deny');
    const text = interaction.message.components[0].components.find(c => c.content)?.content || '## 📨 Ban appeal';
    await interaction.editReply(card(accepted ? 0x57F287 : 0xED4245, `${text}\n\n${accepted ? '✅ **Unbanned**' : '❌ **Denied**'} by ${user}`));
    const target = await interaction.client.users.fetch(userId).catch(() => null);
    await target?.send(accepted ? `✅ Your appeal for **${guild.name}** was accepted.${invite ? `\n${invite}` : ''}` : `❌ Your appeal for **${guild.name}** was denied.`).catch(() => {}); // meist ohne gemeinsamen Server nicht möglich
}

function init(client, supabase) {
    client.on(Events.InteractionCreate, async interaction => {
        if (!(interaction.isButton() || interaction.isModalSubmit()) || !interaction.customId.startsWith('ap_')) return;
        try {
            if (/^ap_(open|send)_/.test(interaction.customId)) await handleUser(interaction, supabase, client);
            else if (interaction.inCachedGuild()) await handleTeam(interaction, supabase);
        } catch (error) {
            console.error('Appeals:', error.message);
            const payload = { content: '❌ Something went wrong. Please try again later.', flags: MessageFlags.Ephemeral };
            await (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
        }
    });
}

const subCommands = {
    appeals: {
        aliases: ['appeal', 'banappeals'], category: 'Admin', permissions: 'Administrator', description: 'Banned users can send one appeal to your team',
        async execute(message, args, { supabase }) {
            if (args[0]?.toLowerCase() === 'off') return change(message, supabase, reply, 'Appeals', config => { config.appeals = null; return 'Appeals are off.'; });
            const channel = message.mentions.channels.first();
            if (!channel?.isTextBased()) {
                const { appeals } = await getConfig(supabase, message.guild.id);
                return reply(message, 'info', 'Appeals', `${appeals ? `On, channel: <#${appeals}>` : 'Off.'}\n\`!appeals #channel\` • \`!appeals off\`\n-# Banned users get a DM with a button. Works for bans made with my commands.`);
            }
            if (channel.permissionsFor(message.guild.roles.everyone)?.has('ViewChannel')) return usage(message, 'Please choose a channel that only your team can see.');
            return change(message, supabase, reply, 'Appeals', config => { config.appeals = channel.id; return `Appeals go to ${channel}. From now on, banned users get a DM with a button.`; });
        }
    }
};

module.exports = { category: 'Admin', subCommands, init };
