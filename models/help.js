const {
    ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SectionBuilder, ThumbnailBuilder,
    ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle,
    ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags
} = require('discord.js');

const ICONS = {
    Admin: '⚙️', Booster: '🚀', Fun: '🎮', Giveaway: '🎉', Logs: '📋', Moderation: '🛡️', Music: '🎵', Media: '🎬',
    Server: '🌐', Stats: '📈', Tickets: '🎫', Utility: '🔧', Voicemaster: '🎙️', Games: '🎲', Counting: '🔢', Social: '📱', Casino: '🎰', Economy: '💰',
    Leveling: '📊', Settings: '🛠️', Team: '👥', Miscellaneous: '✨', Sticker: '🏷️', Developer: '🧪'
};

// jeder Befehl nur einmal, egal wie viele Aliase er hat
function uniqueCommands(client) {
    const keys = new Map(); // Befehl -> alle Namen, unter denen er läuft
    for (const [key, command] of client.commands) {
        if (!keys.has(command)) keys.set(command, []);
        keys.get(command).push(key);
    }
    return [...keys].map(([command, names]) => {
        const name = names.find(n => !command.aliases?.includes(n)) || names[0];
        return {
            name,
            aliases: names.filter(n => n !== name),
            category: command.category || 'Other',
            description: command.description || 'No description',
            permissions: command.permissions
        };
    }).sort((a, b) => a.name.localeCompare(b.name));
}

// ===================== UI =====================
const text = content => new TextDisplayBuilder().setContent(String(content).slice(0, 3800));
const v2 = box => ({ components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
const page = content => new ContainerBuilder().setAccentColor(0xFFFFFF).addTextDisplayComponents(text(content));
const button = (id, label, emoji) =>
    new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(ButtonStyle.Secondary);

function list(commands, prefix) {
    const long = commands.map(c => `**${prefix}${c.name}** – ${c.description}`).join('\n');
    // zu lang: nur die Namen zeigen
    return long.length <= 3500 ? long : commands.map(c => `\`${prefix}${c.name}\``).join(' ');
}

function detail(command, prefix) {
    return [
        `## ${prefix}${command.name}`,
        command.description,
        '',
        `**Category:** ${command.category}`,
        `**Aliases:** ${command.aliases.map(a => `\`${a}\``).join(' ') || 'none'}`,
        `**Permission:** ${command.permissions || 'everyone'}`
    ].join('\n');
}

module.exports = {
    uniqueCommands, ICONS,
    name: 'help',
    aliases: ['h', 'commands'],
    category: 'Utility',
    description: 'Shows all commands',

    async execute(message, args, { client }) {
        const prefix = client.prefixes.get(message.guild.id) || '!';
        const commands = uniqueCommands(client);

        // ,help <Befehl>
        if (args.length) {
            const query = args.join(' ').toLowerCase();
            const found = commands.find(c => c.name === query || c.aliases.includes(query));
            return message.reply(v2(page(found ? detail(found, prefix) : `❌ Command \`${query.slice(0, 50)}\` not found.`)));
        }

        const categories = [...new Set(commands.map(c => c.category))].sort();
        const inCategory = name => commands.filter(c => c.category === name);

        const menuRow = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
            .setCustomId('help_menu').setPlaceholder('📋 Select a category')
            .addOptions(categories.slice(0, 25).map(name => ({
                label: name, value: name, emoji: ICONS[name] || '📁',
                description: `${inCategory(name).length} commands`
            }))));

        const home = () => new ContainerBuilder().setAccentColor(0xFFFFFF)
            .addSectionComponents(new SectionBuilder()
                .addTextDisplayComponents(text(`## 📚 ${client.user.username} Help\n**${commands.length}** commands in **${categories.length}** categories\nPrefix: \`${prefix}\` • Details: \`${prefix}help <command>\``))
                .setThumbnailAccessory(new ThumbnailBuilder().setURL(client.user.displayAvatarURL({ size: 256 }))))
            .addSeparatorComponents(new SeparatorBuilder())
            .addTextDisplayComponents(text(categories.map(n => `${ICONS[n] || '📁'} **${n}** (${inCategory(n).length})`).join(' • ')))
            .addActionRowComponents(menuRow)
            .addActionRowComponents(new ActionRowBuilder().addComponents(button('help_search', 'Search', '🔍')));

        const sub = content => page(content)
            .addActionRowComponents(menuRow)
            .addActionRowComponents(new ActionRowBuilder().addComponents(
                button('help_back', 'Home', '🏠'), button('help_search', 'Search', '🔍')));

        const reply = await message.reply(v2(home()));
        const collector = reply.createMessageComponentCollector({ idle: 180000 });

        collector.on('collect', async interaction => {
            try {
                if (interaction.user.id !== message.author.id) {
                    return await interaction.reply({ content: '❌ Only you can use this menu.', flags: MessageFlags.Ephemeral });
                }
                if (interaction.customId === 'help_back') return await interaction.update(v2(home()));

                if (interaction.customId === 'help_menu') {
                    const name = interaction.values[0];
                    return await interaction.update(v2(sub(`## ${ICONS[name] || '📁'} ${name}\n${list(inCategory(name), prefix)}`)));
                }

                const id = `help_modal_${interaction.id}`;
                await interaction.showModal(new ModalBuilder().setCustomId(id).setTitle('Search commands').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('term')
                        .setLabel('Search term').setStyle(TextInputStyle.Short).setMaxLength(50).setRequired(true))));
                const form = await interaction.awaitModalSubmit({ time: 60000, filter: i => i.customId === id }).catch(() => null);
                if (!form) return;

                const term = form.fields.getTextInputValue('term').toLowerCase();
                const results = commands.filter(c =>
                    [c.name, c.description, ...c.aliases].some(v => v.toLowerCase().includes(term)));
                await form.update(v2(sub(`## 🔍 ${results.length} results for “${term}”\n${list(results.slice(0, 25), prefix) || 'Nothing found.'}`)));
            } catch (error) {
                console.error('Help:', error);
            }
        });

        collector.on('end', () => {
            // Menü entfernen, Inhalt bleibt
            reply.edit(v2(page(`## 📚 ${client.user.username} Help\nMenu expired. Type \`${prefix}help\` again.`))).catch(() => {});
        });
    }
};
