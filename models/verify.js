const { randomInt } = require('crypto');
const {
    ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, Events, PermissionFlagsBits
} = require('discord.js');
const { canManageRole } = require('../lib/permissions');

const EMOJIS = ['🍎', '🍌', '🍇', '🍓', '🍍', '🥝', '🍒', '🥥'];
const DANGEROUS = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageMessages', 'ManageWebhooks',
    'BanMembers', 'KickMembers', 'ModerateMembers', 'MentionEveryone'].map(name => PermissionFlagsBits[name]);
const pending = new Map(); // Server:Nutzer -> { emoji, until }

const box = (color, content, row) => {
    const container = new ContainerBuilder().setAccentColor(color)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
    if (row) container.addActionRowComponents(row);
    return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
};

async function handleButton(interaction) {
    const [, step, roleId, choice] = interaction.customId.split('_');
    const { guild, member } = interaction;
    const answer = payload => (step === 'pick' ? interaction.update(payload)
        : interaction.reply({ ...payload, flags: payload.flags | MessageFlags.Ephemeral }));
    const role = guild.roles.cache.get(roleId);
    if (!role?.editable || role.permissions.any(DANGEROUS)) return answer(box(0xED4245, '❌ The role is not available. Please contact an admin.'));
    if (member.roles.cache.has(roleId)) return answer(box(0x57F287, '✅ You are already verified.'));

    const key = `${guild.id}:${member.id}`;
    if (step === 'start') {
        const now = Date.now();
        for (const [k, p] of pending) if (p.until < now) pending.delete(k);
        const options = [...EMOJIS].map(e => [randomInt(1e6), e]).sort((a, b) => a[0] - b[0]).slice(0, 5).map(o => o[1]);
        const emoji = options[randomInt(5)];
        pending.set(key, { emoji, until: now + 60000 });
        const row = new ActionRowBuilder().addComponents(options.map(e => new ButtonBuilder()
            .setCustomId(`verify_pick_${roleId}_${EMOJIS.indexOf(e)}`).setEmoji(e).setStyle(ButtonStyle.Secondary)));
        return answer(box(0x5865F2, `## 🔐 Verification\nPress this one: ${emoji}`, row));
    }
    const expected = pending.get(key);
    pending.delete(key); // jeder Versuch nur einmal
    if (!expected || expected.until < Date.now() || EMOJIS[choice] !== expected.emoji) {
        return answer(box(0xED4245, '❌ Wrong or too late. Press **Verify** again.'));
    }
    await member.roles.add(role, 'Verified');
    return answer(box(0x57F287, '✅ You are verified. Welcome!'));
}

function init(client) {
    client.on(Events.InteractionCreate, async interaction => {
        if (!interaction.isButton() || !interaction.inCachedGuild() || !interaction.customId.startsWith('verify_')) return;
        try {
            await handleButton(interaction);
        } catch (error) {
            console.error('Verify:', error);
            const payload = { content: '❌ Something went wrong.', flags: MessageFlags.Ephemeral };
            await (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
        }
    });
}

const subCommands = {
    'verify-setup': {
        aliases: ['verifysetup', 'verification', 'verifypanel'], permissions: 'Administrator', category: 'Server',
        description: 'Post a verify button that gives a role',
        async execute(message) {
            const role = message.mentions.roles.first();
            const channel = message.mentions.channels.first() || message.channel;
            const error = !role ? '`!verify-setup @Role [#channel]`'
                : !canManageRole(message, role) ? 'This role is managed or too high for me or you.'
                    : role.permissions.any(DANGEROUS) ? 'This role has moderator permissions. Please choose a normal member role.'
                        : !channel.isSendable() ? 'I cannot write in this channel.' : null;
            if (error) return message.reply(box(0xED4245, `## ❌ Verification\n${error}`));
            const button = new ActionRowBuilder().addComponents(new ButtonBuilder()
                .setCustomId(`verify_start_${role.id}`).setLabel('Verify').setEmoji('✅').setStyle(ButtonStyle.Success));
            await channel.send(box(0x57F287, `## 🔐 Verification\nPress the button to get access to **${message.guild.name}**.`, button));
            return message.reply(box(0x57F287, `✅ Panel sent to ${channel}. New members get ${role} after a short check.`));
        }
    }
};

module.exports = { category: 'Server', subCommands, init };
