const sharp = require('sharp');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, Events } = require('discord.js');
const { db } = require('../lib/db');
const { loadImage, textImage } = require('../lib/draw');

const W = 1200, H = 630;
const MAX_LENGTH = 300;

// ===================== BILD =====================
async function renderQuote({ content, name, username, avatar }) {
    const [picture, quote, author, handle] = await Promise.all([
        loadImage(avatar, H, H, 0).then(image => sharp(image).grayscale().png().toBuffer()),
        textImage(content, { width: 560, height: 380, size: 48, align: 'centre' }),
        textImage(`— ${name}`, { width: 560, height: 40, size: 28, bold: true, align: 'centre' }),
        textImage(`@${username}`, { width: 560, height: 28, size: 18, color: '#9a9a9a', align: 'centre' })
    ]);
    const fade = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><linearGradient id="f">
        <stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="0.24" stop-color="#000" stop-opacity="0.1"/>
        <stop offset="0.5" stop-color="#000"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#f)"/></svg>`);
    const layers = [{ input: picture, left: 0, top: 0 }, { input: fade, left: 0, top: 0 }];
    let top = Math.round((H - ((quote?.height || 0) + 100)) / 2);
    for (const [line, gap] of [[quote, 34], [author, 12], [handle, 0]]) {
        if (!line) continue;
        layers.push({ input: line.input, left: Math.round(870 - line.width / 2), top });
        top += line.height + gap;
    }
    return sharp({ create: { width: W, height: H, channels: 3, background: '#000' } }).composite(layers).png().toBuffer();
}

// So steht es im Bild: Namen statt IDs, ohne Formatierung
const plain = message => message.cleanContent.replace(/\|\|[\s\S]+?\|\|/g, '▇▇▇').replace(/<a?(:\w+:)\d+>/g, '$1')
    .replace(/\*\*|__|~~|`/g, '').replace(/\n{2,}/g, '\n').trim();

// ===================== ANZEIGE =====================
const hint = (message, content) => message.reply({ content, allowedMentions: { parse: [] } });
const button = (id, emoji, label) => {
    const result = new ButtonBuilder().setCustomId(id).setEmoji(emoji).setStyle(ButtonStyle.Secondary);
    return label === undefined ? result : result.setLabel(String(label));
};

async function show(guild, client, quote, extra = []) {
    const member = await guild.members.fetch(quote.user_id).catch(() => null);
    const user = member?.user || await client.users.fetch(quote.user_id).catch(() => null);
    const image = await renderQuote({
        content: quote.content, name: member?.displayName || user?.username || 'Unknown', username: user?.username || 'unknown',
        avatar: (member || user)?.displayAvatarURL({ extension: 'png', size: 1024 })
    });
    return {
        files: [{ attachment: image, name: 'quote.png' }], allowedMentions: { parse: [] },
        components: [new ActionRowBuilder().addComponents(
            button(`qt_like_${quote.id}`, '❤️', quote.likes), ...extra, button(`qt_del_${quote.id}`, '🗑️'))]
    };
}

const missing = (message, error) => {
    console.error('Quotes:', error.message);
    return hint(message, '❌ This is not available. Did an admin run `supabase/social_extras.sql`?');
};

// ===================== COMMANDS =====================
const busy = new Set();
async function quote(message, args, { supabase, client }) {
    if (!message.reference) return hint(message, 'Reply to a message with `!quote` and I turn it into a picture.\n`!quotes` shows the best ones.');
    const source = await message.fetchReference().catch(() => null);
    if (!source || source.guildId !== message.guild.id) return hint(message, '❌ I cannot find this message.');
    if (source.author.bot || source.webhookId) return hint(message, '❌ I only quote real people.');
    const content = plain(source);
    if (!content) return hint(message, '❌ There is no text in this message.');
    if ([...content].length > MAX_LENGTH) return hint(message, `❌ This is too long (max. ${MAX_LENGTH} characters).`);
    if (busy.has(message.author.id)) return hint(message, '⏳ One at a time.');
    busy.add(message.author.id);
    try {
        await message.channel.sendTyping().catch(() => {});
        let row;
        try {
            [row] = await db(supabase.from('quote_gallery').upsert({
                guild_id: message.guild.id, channel_id: source.channelId, message_id: source.id,
                user_id: source.author.id, content, quoted_by: message.author.id
            }, { onConflict: 'guild_id,message_id' }).select());
        } catch (error) {
            return await missing(message, error);
        }
        return await message.reply(await show(message.guild, client, row));
    } finally {
        busy.delete(message.author.id);
    }
}

async function gallery(message, args, { supabase, client }) {
    const user = message.mentions.users.first();
    let rows;
    try {
        let query = supabase.from('quote_gallery').select('*').eq('guild_id', message.guild.id);
        if (user) query = query.eq('user_id', user.id);
        rows = await db(query.order('likes', { ascending: false }).order('id', { ascending: false }).limit(200));
    } catch (error) {
        return missing(message, error);
    }
    // Nichts aus Channels zeigen, die der Nutzer selbst nicht lesen darf
    rows = rows.filter(row => {
        const channel = message.guild.channels.cache.get(row.channel_id);
        return channel?.permissionsFor(message.member)?.has('ViewChannel') && (!channel.nsfw || message.channel.nsfw);
    }).slice(0, 50);
    if (!rows.length) return hint(message, 'No quotes yet. Reply to a message with `!quote`.');

    let index = 0;
    const page = async () => ({
        content: `🏆 **Quote ${index + 1}/${rows.length}**${user ? ` of ${user}` : ''}`,
        ...await show(message.guild, client, rows[index], rows.length > 1 ? [button('qg_prev', '◀️'), button('qg_next', '▶️')] : [])
    });
    const sent = await message.reply(await page());
    if (rows.length < 2) return;
    const collector = sent.createMessageComponentCollector({ idle: 2 * 60 * 1000, time: 15 * 60 * 1000, filter: i => i.customId.startsWith('qg_') });
    collector.on('collect', async interaction => {
        try {
            if (interaction.user.id !== message.author.id) {
                return await interaction.reply({ content: 'Use `!quotes` to open your own gallery.', flags: MessageFlags.Ephemeral });
            }
            await interaction.deferUpdate();
            index = (index + (interaction.customId === 'qg_next' ? 1 : -1) + rows.length) % rows.length;
            // Herzen können sich geändert haben, das Zitat kann gelöscht sein
            const [fresh] = await db(supabase.from('quote_gallery').select('*').eq('id', rows[index].id));
            if (!fresh) {
                rows.splice(index, 1);
                index = 0;
                if (!rows.length) return await sent.edit({ content: 'No quotes left.', files: [], attachments: [], components: [] });
            } else rows[index] = fresh;
            await sent.edit({ ...await page(), attachments: [] });
        } catch (error) {
            console.error('Quotes:', error.message);
        }
    });
    collector.on('end', () => {
        if (rows[index]) sent.edit({ components: [new ActionRowBuilder().addComponents(button(`qt_like_${rows[index].id}`, '❤️', rows[index].likes))] }).catch(() => {});
    });
}

// ===================== KNÖPFE =====================
async function handleButton(interaction, supabase) {
    const [, action, id] = interaction.customId.split('_');
    const whisper = content => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    if (action === 'like') {
        await interaction.deferUpdate();
        const likes = await db(supabase.rpc('toggle_quote_like', { p_quote: Number(id), p_user: interaction.user.id }));
        if (likes === null) return interaction.followUp({ content: 'This quote was deleted.', flags: MessageFlags.Ephemeral });
        const rows = interaction.message.components.map(row => ActionRowBuilder.from(row));
        for (const row of rows) for (const b of row.components) if (b.data.custom_id === interaction.customId) b.setLabel(String(likes));
        return interaction.editReply({ components: rows });
    }
    const [row] = await db(supabase.from('quote_gallery').select('user_id, quoted_by').eq('id', Number(id)).eq('guild_id', interaction.guild.id));
    if (row && ![row.user_id, row.quoted_by].includes(interaction.user.id) && !interaction.memberPermissions.has('ManageMessages')) {
        return whisper('Only the quoted person, the one who quoted, or a moderator can delete this.');
    }
    if (row) await db(supabase.from('quote_gallery').delete().eq('id', Number(id)));
    await interaction.message.delete();
    return whisper('🗑️ Deleted.');
}

function init(client, supabase) {
    client.on(Events.InteractionCreate, async interaction => {
        if (!interaction.isButton() || !interaction.inCachedGuild() || !interaction.customId.startsWith('qt_')) return;
        if (client.blacklist?.has(interaction.user.id)) return;
        try {
            await handleButton(interaction, supabase);
        } catch (error) {
            console.error('Quotes:', error.message);
            const payload = { content: '❌ Something went wrong.', flags: MessageFlags.Ephemeral };
            await (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
        }
    });
}

const subCommands = {
    quote: { aliases: ['zitat'], category: 'Social', description: 'Turn a message into a picture (reply to it)', execute: quote },
    quotes: { aliases: ['zitate', 'quotetop'], category: 'Social', description: 'Show the best quotes of the server', execute: gallery }
};

module.exports = { category: 'Social', subCommands, init, renderQuote };
