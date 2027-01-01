const {
    EmbedBuilder, ContainerBuilder, TextDisplayBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags
} = require('discord.js');
const { search } = require('../lib/search');
const { calculate } = require('../lib/calculate');
const short = value => (value.length > 200 ? `${value.slice(0, 199)}…` : value);
const https = require('https');

// ===================== GOOGLE =====================
const WAIT = 4000; // pro Nutzer
const lastSearch = new Map();
const NOT_SAFE = /\b(?:porn\w*|xxx|hentai|nudes?|nackt\w*|naked|sex\w*|boobs?|titten|penis|vagina|pussy|onlyfans|rule ?34|nsfw|gore)\b/i;
const plain = value => String(value).replace(/([\\*_~`|[\]<>])/g, '\\$1');
const cut = (value, max) => (value.length > max ? `${value.slice(0, max - 1).replace(/\s+\S*$/, '')} …` : value);
const linked = (title, url) => `[${plain(title)}](<${url.replace(/[<>\s]/g, encodeURIComponent)}>)`;
const textBlock = content => new TextDisplayBuilder().setContent(content);

// Links in Knöpfen dürfen höchstens 512 Zeichen haben
function googleLink(query) {
    let link = 'https://www.google.com/search?q=';
    for (const sign of query.toWellFormed()) {
        const next = encodeURIComponent(sign);
        if (link.length + next.length > 512) break;
        link += next;
    }
    return link;
}

// Oben die Antwort, darunter ein Bild mit Knöpfen zum Blättern
function resultCard(query, result, index, asked, closed = false) {
    const { images } = result;
    const box = new ContainerBuilder().setAccentColor(0x4285F4).addTextDisplayComponents(textBlock([
        `-# 🔍 ${plain(query)}`, `## ${plain(cut(result.title, 150))}`, plain(cut(result.text.replace(/\s*\n+\s*/g, '\n'), 700))
    ].join('\n')));
    if (result.more.length) box.addTextDisplayComponents(textBlock(`**More results**\n${result.more.map(m => `• ${linked(cut(m.title, 90), m.url)}`).join('\n')}`));
    const row = new ActionRowBuilder();
    if (images.length) {
        const { image, title, page } = images[index];
        box.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(image).setDescription(cut(title || query, 200))));
        // Quelle und Lizenz vom Bild stehen auf seiner Seite
        if (title) box.addTextDisplayComponents(textBlock(`-# 📷 ${page ? linked(cut(title, 120), page) : plain(cut(title, 120))}`));
        if (images.length > 1) {
            const arrow = (id, emoji) => new ButtonBuilder().setCustomId(id).setEmoji(emoji).setStyle(ButtonStyle.Primary).setDisabled(closed);
            row.addComponents(arrow('gg_back', '◀️'),
                new ButtonBuilder().setCustomId('gg_count').setLabel(`${index + 1} / ${images.length}`).setStyle(ButtonStyle.Secondary).setDisabled(true), arrow('gg_next', '▶️'));
        }
    }
    const link = (label, url) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url);
    if (result.url && result.url.length <= 512) row.addComponents(link('Read more', result.url));
    row.addComponents(link('Open Google', googleLink(query)));
    box.addActionRowComponents(row).addTextDisplayComponents(textBlock(`-# Source: ${result.from} • Asked by ${plain(asked)}`));
    return { components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

async function google(message, args, { client }) {
    const say = content => message.reply({ content, allowedMentions: { parse: [] } });
    const query = args.join(' ').trim().slice(0, 200);
    if (!query) return say('🔍 Ask me something: `!google black hole` or `!search Eiffel Tower`');
    const { author, channel, guild } = message;
    if (NOT_SAFE.test(query) && !(channel.nsfw || channel.parent?.nsfw)) return say('❌ I only search for this in age-restricted channels.');
    if (Date.now() - (lastSearch.get(author.id) || 0) < WAIT) return say('⏳ Please wait a few seconds.');
    if (lastSearch.size > 5000) lastSearch.clear();
    lastSearch.set(author.id, Date.now());

    await channel.sendTyping().catch(() => {});
    let result;
    try {
        result = await search(query, client.languages.get(guild.id));
    } catch {
        return say('❌ The search is not available right now. Please try again later.');
    }
    if (!result) return say(`🔍 I found nothing for **${plain(query)}**. Try other words.`);

    let index = 0;
    const show = closed => resultCard(query, result, index, author.username, closed);
    const sent = await message.reply(show());
    if (result.images.length < 2) return;
    const collector = sent.createMessageComponentCollector({ idle: 5 * 60000, time: 30 * 60000, filter: i => i.customId.startsWith('gg_') });
    collector.on('collect', async click => {
        try {
            if (click.user.id !== author.id) return await click.reply({ content: '❌ Only the person who searched can swipe. Use `/google` yourself.', flags: MessageFlags.Ephemeral });
            index = (index + (click.customId === 'gg_next' ? 1 : -1) + result.images.length) % result.images.length;
            await click.update(show());
        } catch (error) {
            console.error('Google:', error.message);
        }
    });
    collector.on('end', () => sent.edit(show(true)).catch(() => {}));
}

module.exports = {
    category: 'Utility',
    subCommands: {
        
        google: { aliases: ['g', 'search', 'ask'], description: 'Search something: answer and pictures to swipe through', category: 'Utility', execute: google },

        // ========== WOLFRAM ALPHA ==========
        wolfram: {
            aliases: ['wa', 'compute'],
            description: 'Ask Wolfram Alpha (math, science, data)',
            category: 'Utility',
            async execute(message, args) {
                const query = short(args.join(' '));
                
                if (!query) {
                    const embed = new EmbedBuilder()
                        .setColor(0xED4245)
                        .setDescription('Usage: `!wolfram <question>`\n\n**Examples:**\n• `!wolfram 2^10`\n• `!wolfram 2+2`\n• `!wolfram sqrt(16)`')
                        .setTimestamp();
                    return message.reply({ embeds: [embed] });
                }
                
                const thinkingMsg = await message.reply({ content: `⚙️ *Calculating "${query}"...*` });
                
                // Simple math calculations (offline fallback)
                let mathResult = null;
                try {
                    mathResult = calculate(query);
                } catch {
                    // keine Rechenaufgabe
                }
                
                if (mathResult !== null) {
                    const embed = new EmbedBuilder()
                        .setColor(0x57F287)
                        .setAuthor({ name: 'Wolfram Alpha', iconURL: 'https://cdn.discordapp.com/emojis/846647431704215623.png' })
                        .setTitle(`📊 Calculation: ${query}`)
                        .setDescription(`**Result:** \`${mathResult}\``)
                        .addFields([
                            { name: '⚡ Fast Compute', value: 'Calculated locally (offline)', inline: true },
                            { name: '📅 Timestamp', value: `<t:${Math.floor(Date.now() / 1000)}:R>`, inline: true }
                        ])
                        .setFooter({ text: `Requested by ${message.author.tag}` })
                        .setTimestamp();
                    
                    await thinkingMsg.edit({ content: null, embeds: [embed] });
                } else {
                    const embed = new EmbedBuilder()
                        .setColor(0xFEE75C)
                        .setAuthor({ name: 'Wolfram Alpha', iconURL: 'https://cdn.discordapp.com/emojis/846647431704215623.png' })
                        .setTitle(`❓ ${query}`)
                        .setDescription(`*Wolfram Alpha couldn't compute this query. Try something like:*\n• \`!wolfram 5+3\`\n• \`!wolfram sqrt(16)\`\n• \`!wolfram 2^10\``)
                        .addFields([
                            { name: '💡 Pro Tip', value: 'For text questions, use `!google` instead!', inline: false }
                        ])
                        .setTimestamp();
                    
                    await thinkingMsg.edit({ content: null, embeds: [embed] });
                }
            }
        },
        
        // ========== DEFINE WORD ==========
        define: {
            aliases: ['meaning', 'dictionary'],
            description: 'Get definition of a word',
            category: 'Utility',
            async execute(message, args) {
                const word = short(args.join(' '));
                
                if (!word) {
                    const embed = new EmbedBuilder()
                        .setColor(0xED4245)
                        .setDescription('Usage: `!define <word>`\n\n**Example:** `!define serendipity`')
                        .setTimestamp();
                    return message.reply({ embeds: [embed] });
                }
                
                const thinkingMsg = await message.reply({ content: `📖 *Looking up "${word}"...*` });
                
                try {
                    const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`;
                    
                    https.get(url, (response) => {
                        let data = '';
                        response.on('data', (chunk) => data += chunk);
                        response.on('end', () => {
                            try {
                                const json = JSON.parse(data);
                                
                                if (json.title === 'No Definitions Found') {
                                    const embed = new EmbedBuilder()
                                        .setColor(0xED4245)
                                        .setDescription(`❌ No definition found for **${word}**`)
                                        .setTimestamp();
                                    thinkingMsg.edit({ content: null, embeds: [embed] }).catch(() => {});
                                    return;
                                }
                                
                                const definition = json[0];
                                const meaning = definition.meanings[0];
                                const def = meaning.definitions[0];
                                
                                const embed = new EmbedBuilder()
                                    .setColor(0x5865F2)
                                    .setAuthor({ name: 'Dictionary', iconURL: 'https://cdn.discordapp.com/emojis/733017506032779285.png' })
                                    .setTitle(`📖 Definition: ${definition.word}`)
                                    .setDescription(`**${def.definition}**`)
                                    .addFields([
                                        { name: '📚 Part of Speech', value: meaning.partOfSpeech, inline: true },
                                        { name: '📝 Example', value: def.example || 'No example available', inline: false },
                                        { name: '🔊 Pronunciation', value: definition.phonetic || 'N/A', inline: true }
                                    ])
                                    .setFooter({ text: `Powered by Free Dictionary API` })
                                    .setTimestamp();
                                
                                thinkingMsg.edit({ content: null, embeds: [embed] }).catch(() => {});
                            } catch {
                                const embed = new EmbedBuilder()
                                    .setColor(0xED4245)
                                    .setDescription(`❌ Could not define **${word}**`)
                                    .setTimestamp();
                                thinkingMsg.edit({ content: null, embeds: [embed] }).catch(() => {});
                            }
                        });
                    }).on('error', () => {
                        const embed = new EmbedBuilder()
                            .setColor(0xED4245)
                            .setDescription('❌ Dictionary API is currently unavailable')
                            .setTimestamp();
                        thinkingMsg.edit({ content: null, embeds: [embed] }).catch(() => {});
                    });
                } catch (error) {
                    thinkingMsg.edit({ content: '❌ An error occurred. Please try again.' }).catch(() => {});
                }
            }
        }
    }
};
