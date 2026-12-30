const { ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

const card = (color, content, row) => {
    const box = new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(new TextDisplayBuilder().setContent(content.slice(0, 3900)));
    if (row) box.addActionRowComponents(row);
    return { components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
};

// Fragt nach. Ergebnis: Funktion zum Ändern der Nachricht oder null, wenn abgebrochen wurde.
async function confirm(message, content) {
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('cf_yes').setLabel('Confirm').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('cf_no').setLabel('Cancel').setStyle(ButtonStyle.Secondary));
    const sent = await message.reply(card(0xFEE75C, content, row));
    try {
        const click = await sent.awaitMessageComponent({ filter: i => i.user.id === message.author.id, time: 30000 });
        const ok = click.customId === 'cf_yes';
        await click.update(card(ok ? 0x5865F2 : 0xED4245, ok ? '⏳ Working…' : '❌ Cancelled.'));
        // Der Channel kann inzwischen gelöscht sein, das darf die Arbeit nicht stoppen
        return ok ? (color, text) => sent.edit(card(color, text)).catch(() => {}) : null;
    } catch {
        await sent.edit(card(0xED4245, '❌ Timed out.')).catch(() => {});
        return null;
    }
}
module.exports = { confirm, card };
