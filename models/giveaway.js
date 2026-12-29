const sharp = require('sharp');
const {
    ContainerBuilder, TextDisplayBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, Events
} = require('discord.js');

const FONT = 'DejaVu Sans, sans-serif';
const GOLD = '#f5c04a';
const W = 1000, H = 560;

// ===================== DATEN =====================
async function db(query) {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
}
const getGiveaway = async (supabase, messageId) =>
    (await db(supabase.from('giveaways').select('*').eq('message_id', messageId).limit(1)))[0];

// pro Giveaway nur eine Änderung gleichzeitig (sonst gehen Teilnahmen verloren)
const locks = new Map();
function locked(id, task) {
    const run = (locks.get(id) || Promise.resolve()).then(task, task);
    const done = run.catch(() => {}).then(() => { if (locks.get(id) === done) locks.delete(id); });
    locks.set(id, done);
    return run;
}

function pickWinners(entries, amount) {
    const pool = [...entries];
    const winners = [];
    while (pool.length && winners.length < amount) {
        winners.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    }
    return winners;
}

// ===================== BILD =====================
const clean = (value, max) => {
    const s = String(value).replace(/[\p{Extended_Pictographic}\p{Cc}\uFE0F\u200D]/gu, '').trim() || '-';
    const chars = [...s];
    return (chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s)
        .replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
};
const text = (x, y, value, size, { color = '#fff', bold = true, anchor = 'start' } = {}) =>
    `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${bold ? 700 : 400}" fill="${color}" text-anchor="${anchor}">${value}</text>`;
const box = (x, y, w, h, fill = '#ffffff', opacity = 0.06, stroke = 0.1) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="${fill}" fill-opacity="${opacity}" stroke="${fill}" stroke-opacity="${stroke}"/>`;

function confetti() {
    const colors = ['#f5c04a', '#4ade80', '#60a5fa', '#c084fc', '#f87171'];
    return Array.from({ length: 70 }, (_, i) => {
        const x = 330 + (i * 197) % 660;
        const y = 15 + (i * 131) % 530;
        return i % 3
            ? `<rect x="${x}" y="${y}" width="16" height="7" fill="${colors[i % 5]}" fill-opacity="0.65" transform="rotate(${(i * 47) % 180} ${x} ${y})"/>`
            : `<circle cx="${x}" cy="${y}" r="5" fill="${colors[i % 5]}" fill-opacity="0.6"/>`;
    }).join('');
}

const gift = () =>
    `<g transform="translate(830 145)">
        <g fill="none" stroke="#fff" stroke-width="12"><ellipse cx="-25" cy="12" rx="27" ry="15" transform="rotate(22 -25 12)"/><ellipse cx="25" cy="12" rx="27" ry="15" transform="rotate(-22 25 12)"/></g>
        <rect x="-78" y="30" width="156" height="36" rx="8" fill="${GOLD}"/>
        <rect x="-66" y="70" width="132" height="84" rx="8" fill="${GOLD}"/>
        <rect x="-10" y="30" width="20" height="124" fill="#fff"/>
    </g>`;

const crown = (x, y) => `<path transform="translate(${x} ${y})" fill="${GOLD}" d="M-20 0L-22-22L-10-12L0-28L10-12L22-22L20 0Z"/>`;

async function circle(url, size) {
    const mask = Buffer.from(`<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/></svg>`);
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
        return await sharp(Buffer.from(await res.arrayBuffer())).resize(size, size)
            .composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    } catch {
        return sharp({ create: { width: size, height: size, channels: 4, background: '#4e5058' } })
            .composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    }
}

const avatarUrl = user => user?.displayAvatarURL({ extension: 'png', size: 128 });

function timeLeft(endTime) {
    const seconds = Math.floor((new Date(endTime) - Date.now()) / 1000);
    if (seconds <= 60) return '< 1 min';
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.ceil((seconds % 3600) / 60);
    if (d) return `${d}d ${h}h`;
    return h ? `${h}h ${m}m` : `${m} min`;
}

async function renderCard(client, guild, g, winners = []) {
    const users = await Promise.all([g.host_id, ...winners.slice(0, 5)]
        .map(id => client.users.fetch(id).catch(() => null)));
    const [host, ...winnerUsers] = users;
    const prize = clean(g.prize, 36);
    const prizeSize = [...g.prize].length > 24 ? 30 : [...g.prize].length > 16 ? 42 : 60;
    const stat = (x, w, label, value) =>
        box(x, 325, w, 105) + text(x + 22, 362, label, 18, { color: '#a1a1aa', bold: false }) +
        text(x + 22, 405, value, 30);

    const winnerRow = winnerUsers.map((user, i) => {
        const x = 70 + i * 185;
        return crown(x + 28, 462) + `<circle cx="${x + 28}" cy="497" r="32" fill="${GOLD}"/>` +
            text(x + 70, 504, clean(user?.username || '?', 9), 19);
    }).join('');

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
        <defs><radialGradient id="glow" cx="0.85" cy="0.3" r="0.7"><stop offset="0" stop-color="#6b5320"/><stop offset="1" stop-color="#121318"/></radialGradient></defs>
        <rect width="${W}" height="${H}" rx="28" fill="url(#glow)"/>${confetti()}${gift()}
        ${text(120, 72, clean(guild.name, 30), 24)}
        ${box(830, 45, 130, 40)}${text(895, 72, g.ended ? '● ENDED' : '● LIVE', 18, { anchor: 'middle', color: g.ended ? '#a1a1aa' : '#4ade80' })}
        ${text(55, 165, 'GIVEAWAY', 22, { color: GOLD })}
        ${text(55, 235, prize, prizeSize)}
        ${box(40, 325, 280, 105, GOLD, 0.12, 0.45)}${text(62, 362, g.ended ? 'Status' : 'Time left', 18, { color: '#a1a1aa', bold: false })}${text(62, 405, g.ended ? 'Ended' : clean(timeLeft(g.end_time), 12), 32)}
        ${stat(336, 175, 'Winners', g.winners)}
        ${stat(527, 175, 'Entries', (g.entries || []).length)}
        ${box(718, 325, 242, 105)}
        ${text(800, 362, 'Hosted by', 18, { color: '#a1a1aa', bold: false })}${text(800, 400, clean(host?.username || '?', 10), 22)}
        ${winnerRow || text(55, 505, g.ended ? 'No entries' : 'Press the button to join!', 22, { color: '#a1a1aa', bold: false })}
    </svg>`;

    const images = [
        [guild.iconURL({ extension: 'png', size: 128 }), 52, 40, 40],
        [avatarUrl(host), 52, 736, 352],
        ...winnerUsers.map((user, i) => [avatarUrl(user), 56, 70 + i * 185, 469])
    ];
    const layers = await Promise.all(images.map(async ([url, size, left, top]) =>
        ({ input: await circle(url, size), left, top })));
    return sharp(Buffer.from(svg)).composite(layers).png().toBuffer();
}

// Bild + Live-Countdown von Discord + Buttons
async function payload(client, guild, g, winners = []) {
    const end = Math.floor(new Date(g.end_time) / 1000);
    const line = g.ended
        ? `Ended <t:${end}:R> • ${winners.length ? `Won by ${winners.map(id => `<@${id}>`).join(', ')}` : 'No winner'}`
        : `⏰ Ends <t:${end}:R> • <t:${end}:f>`;
    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('gw_join').setLabel(g.ended ? 'Giveaway ended' : 'Join').setEmoji('🎁')
            .setStyle(ButtonStyle.Primary).setDisabled(g.ended),
        new ButtonBuilder().setCustomId('gw_entries').setLabel(`Entries (${(g.entries || []).length})`)
            .setStyle(ButtonStyle.Secondary));
    const container = new ContainerBuilder()
        .addMediaGalleryComponents(new MediaGalleryBuilder()
            .addItems(new MediaGalleryItemBuilder().setURL('attachment://giveaway.png')))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(line))
        .addActionRowComponents(buttons);
    return {
        components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
        files: [{ attachment: await renderCard(client, guild, g, winners), name: 'giveaway.png' }]
    };
}

// ===================== AKTUALISIEREN =====================
const shown = new Map(); // messageId -> angezeigte Restzeit
const queued = new Set();

async function fetchMessage(client, g) {
    const channel = await client.channels.fetch(g.channel_id);
    return channel.messages.fetch(g.message_id);
}

async function redraw(client, supabase, messageId, winners) {
    const g = await getGiveaway(supabase, messageId);
    if (!g) return;
    const message = await fetchMessage(client, g);
    const data = await payload(client, message.guild, g, winners);
    await message.edit({ ...data, content: null, embeds: [], attachments: [] });
    shown.set(messageId, timeLeft(g.end_time));
}

// Teilnahmen sammeln, damit Discord nicht drosselt
function queueRedraw(client, supabase, messageId) {
    if (queued.has(messageId)) return;
    queued.add(messageId);
    setTimeout(() => {
        queued.delete(messageId);
        locked(messageId, async () => {
            const g = await getGiveaway(supabase, messageId);
            if (g && !g.ended) await redraw(client, supabase, messageId);
        }).catch(error => console.error('Giveaway redraw:', error.message));
    }, 3000);
}

const endGiveaway = (messageId, client, supabase) => locked(messageId, async () => {
    // nur einer darf beenden
    const [g] = await db(supabase.from('giveaways').update({ ended: true })
        .eq('message_id', messageId).eq('ended', false).select());
    if (!g) return false;
    shown.delete(messageId);

    const winners = pickWinners(g.entries || [], g.winners);
    await redraw(client, supabase, messageId, winners).catch(error => console.error('Giveaway redraw:', error.message));
    const channel = await client.channels.fetch(g.channel_id).catch(() => null);
    await channel?.send({
        content: winners.length
            ? `🎉 ${winners.map(id => `<@${id}>`).join(', ')} won **${g.prize}**! Host: <@${g.host_id}>`
            : `❌ No one entered the giveaway for **${g.prize}**.`,
        allowedMentions: { users: winners }
    });
    return true;
});

async function toggleEntry(supabase, messageId, userId, add) {
    const g = await getGiveaway(supabase, messageId);
    if (!g || g.ended || new Date(g.end_time) <= Date.now()) return null;
    const entries = new Set(g.entries || []);
    const join = add ?? !entries.has(userId);
    if (join) entries.add(userId);
    else entries.delete(userId);
    await db(supabase.from('giveaways').update({ entries: [...entries] }).eq('message_id', messageId));
    return { join };
}

// wird von index.js beim Laden aufgerufen
function init(client, supabase) {
    client.on(Events.InteractionCreate, async interaction => {
        if (!interaction.isButton() || !interaction.customId.startsWith('gw_')) return;
        try {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const id = interaction.message.id;
            if (interaction.customId === 'gw_entries') {
                const entries = (await getGiveaway(supabase, id))?.entries || [];
                const list = entries.slice(0, 50).map(u => `<@${u}>`).join(', ');
                const more = entries.length > 50 ? ` … +${entries.length - 50}` : '';
                return await interaction.editReply({ content: `**Entries (${entries.length})**\n${list || 'None yet.'}${more}`, allowedMentions: { parse: [] } });
            }
            const result = await locked(id, () => toggleEntry(supabase, id, interaction.user.id));
            if (!result) return await interaction.editReply('This giveaway has ended.');
            queueRedraw(client, supabase, id);
            await interaction.editReply(result.join ? '✅ You joined! Click again to leave.' : '👋 You left the giveaway.');
        } catch (error) {
            console.error('Giveaway button:', error.message);
            await interaction.editReply('❌ Something went wrong.').catch(() => {});
        }
    });

    // prüft alle 15s: läuft auch nach Neustarts weiter
    client.once(Events.ClientReady, () => {
        let busy = false;
        setInterval(async () => {
            if (busy) return;
            busy = true;
            try {
                const running = await db(supabase.from('giveaways').select('*').eq('ended', false));
                for (const g of running) {
                    try {
                        if (new Date(g.end_time) <= Date.now()) await endGiveaway(g.message_id, client, supabase);
                        else if (shown.get(g.message_id) !== timeLeft(g.end_time)) queueRedraw(client, supabase, g.message_id);
                    } catch (error) {
                        console.error(`Giveaway ${g.message_id}:`, error.message);
                    }
                }
            } catch (error) {
                console.error('Giveaway loop:', error.message);
            } finally {
                busy = false;
            }
        }, 15000);
    });
}

// alte Giveaways mit 🎉-Reaktion laufen weiter
async function handleGiveawayReaction(reaction, user, client, supabase, add = true) {
    if (user.bot || reaction.emoji.name !== '🎉') return;
    const id = reaction.message.id;
    const result = await locked(id, () => toggleEntry(supabase, id, user.id, add));
    if (result) queueRedraw(client, supabase, id);
}

// ===================== COMMANDS =====================
const info = (message, content) => message.reply({ content, allowedMentions: { parse: [] } });
const command = (description, aliases, execute, permissions = 'ManageMessages') =>
    ({ description, aliases, permissions, category: 'Giveaway', execute });

// nur Giveaways vom eigenen Server
async function ownGiveaway(message, supabase, id) {
    const g = /^\d{17,20}$/.test(id || '') ? await getGiveaway(supabase, id) : null;
    return g?.guild_id === message.guild.id ? g : null;
}

const subCommands = {
    gstart: command('Start a giveaway', ['giveaway', 'gcreate'], async (message, args, { client, supabase }) => {
        const channel = message.mentions.channels.first() || message.channel;
        const [time, amount, ...words] = args.filter(a => !/^<#\d+>$/.test(a));
        const match = time?.match(/^(\d+)([smhd])$/i);
        const ms = match ? Number(match[1]) * { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[match[2].toLowerCase()] : 0;
        const winners = Number(amount);
        const prize = words.join(' ').slice(0, 100);
        if (!ms || ms > 60 * 864e5 || !Number.isInteger(winners) || winners < 1 || winners > 10 || !prize) {
            return info(message, '`!gstart [#channel] <30s|10m|2h|1d> <Winners 1-10> <Prize>`');
        }

        const draft = {
            guild_id: message.guild.id, channel_id: channel.id, prize, winners, entries: [], ended: false,
            end_time: new Date(Date.now() + ms).toISOString(), host_id: message.author.id
        };
        const sent = await channel.send(await payload(client, message.guild, draft));
        try {
            await db(supabase.from('giveaways').insert({ ...draft, message_id: sent.id }));
        } catch (error) {
            await sent.delete().catch(() => {});
            throw error;
        }
        shown.set(sent.id, timeLeft(draft.end_time));
        return info(message, `✅ Giveaway created in ${channel}!`);
    }),

    gend: command('End a giveaway early', ['gendgiveaway', 'gstop'], async (message, args, { client, supabase }) => {
        if (!await ownGiveaway(message, supabase, args[0])) return info(message, '`!gend <Message-ID>`');
        const ended = await endGiveaway(args[0], client, supabase);
        return info(message, ended ? '✅ Giveaway ended.' : 'This giveaway has already ended.');
    }),

    greroll: command('Reroll winners', ['gnew', 'reroll'], async (message, args, { client, supabase }) => {
        const g = await ownGiveaway(message, supabase, args[0]);
        if (!g?.ended) return info(message, '`!greroll <Message-ID>` (only for ended giveaways)');
        const winners = pickWinners(g.entries || [], g.winners);
        if (!winners.length) return info(message, 'No one entered.');
        await redraw(client, supabase, g.message_id, winners).catch(() => {});
        const channel = await client.channels.fetch(g.channel_id);
        return channel.send({
            content: `🎉 **Reroll:** ${winners.map(id => `<@${id}>`).join(', ')} won **${g.prize}**!`,
            allowedMentions: { users: winners }
        });
    }),

    glist: command('List active giveaways', ['giveaways', 'gshow'], async (message, args, { supabase }) => {
        const data = await db(supabase.from('giveaways').select('*')
            .eq('guild_id', message.guild.id).eq('ended', false).order('end_time'));
        const list = data.map(g => `🎁 **${g.prize}** • <#${g.channel_id}> • ${g.entries?.length || 0} entries • <t:${Math.floor(new Date(g.end_time) / 1000)}:R> • \`${g.message_id}\``);
        return info(message, list.join('\n').slice(0, 2000) || 'No active giveaways.');
    }, null),

    getid: command('Show your Discord ID', ['id'], message => info(message, `\`${message.author.id}\``), null)
};

module.exports = { category: 'Giveaway', subCommands, init, handleGiveawayReaction, renderCard };
