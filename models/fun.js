const sharp = require('sharp');
const { getReaction } = require('../lib/reactions');
const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
    ContainerBuilder, TextDisplayBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder
} = require('discord.js');

const W = 1000, H = 500;

// ===================== FARBEN (akhibot.com) =====================
const BG = '#0a0a0a';
const ACCENT = '#ffffff'; // hier die Akzentfarbe ändern
let bot = null; // wird für die Signatur unten rechts gesetzt
const FONT = 'DejaVu Sans, sans-serif';

// ===================== ZEICHNEN =====================
const clean = (value, max = 18) => {
    const s = String(value).replace(/[\p{Extended_Pictographic}\p{Cc}\uFE0F\u200D]/gu, '').trim() || 'Unknown';
    const chars = [...s];
    return (chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s)
        .replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
};
const text = (x, y, value, size = 22, { color = '#fff', bold = true, anchor = 'middle', opacity = 1 } = {}) =>
    `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${bold ? 700 : 400}" fill="${color}" fill-opacity="${opacity}" text-anchor="${anchor}">${value}</text>`;
const bar = (x, y, width, ratio, color) =>
    `<rect x="${x}" y="${y}" width="${width}" height="16" rx="8" fill="#fff" fill-opacity="0.12"/>` +
    (ratio > 0 ? `<rect x="${x}" y="${y}" width="${Math.max(width * Math.min(ratio, 1), 16)}" height="16" rx="8" fill="${color}"/>` : '');
const heart = (x, y, scale, color) =>
    `<path transform="translate(${x} ${y}) scale(${scale})" fill="${color}" d="M0 30C-60-10-45-55-15-50C-5-48 0-38 0-34C0-38 5-48 15-50C45-55 60-10 0 30Z"/>`;

async function loadAvatar(user, size) {
    const circle = Buffer.from(`<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/></svg>`);
    try {
        const res = await fetch(user.displayAvatarURL({ extension: 'png', size: 256 }), { signal: AbortSignal.timeout(5000) });
        return await sharp(Buffer.from(await res.arrayBuffer())).resize(size, size)
            .composite([{ input: circle, blend: 'dest-in' }]).png().toBuffer();
    } catch {
        return sharp({ create: { width: size, height: size, channels: 4, background: '#4e5058' } })
            .composite([{ input: circle, blend: 'dest-in' }]).png().toBuffer();
    }
}

// Ringe mit Strahlen rund um den Avatar
function halo(x, y, size, color) {
    const r = size / 2;
    let ticks = '';
    for (let i = 0; i < 180; i++) {
        const angle = (i * 137.5) * Math.PI / 180;
        const from = r + 14 + (i % 5) * 9;
        const to = from + 7 + (i % 3) * 5;
        ticks += `<line x1="${x + Math.cos(angle) * from}" y1="${y + Math.sin(angle) * from}" x2="${x + Math.cos(angle) * to}" y2="${y + Math.sin(angle) * to}" stroke="${color}" stroke-opacity="${0.12 + (i % 4) * 0.08}" stroke-width="2"/>`;
    }
    return `<circle cx="${x}" cy="${y}" r="${r + 75}" fill="${color}" fill-opacity="0.04"/>` +
        `<circle cx="${x}" cy="${y}" r="${r + 45}" fill="${color}" fill-opacity="0.05"/>${ticks}` +
        `<circle cx="${x}" cy="${y}" r="${r + 5}" fill="${color}"/>`;
}
const panel = (x, y, w, h) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="22" fill="#fff" fill-opacity="0.035" stroke="#fff" stroke-opacity="0.09"/>`;

// avatars: [{ user, x, y, size, ring }] mit x/y als Mittelpunkt
async function render(label, body, avatars = []) {
    let dots = '';
    for (let x = 30; x < W; x += 34) {
        for (let y = 30; y < H; y += 34) dots += `<circle cx="${x}" cy="${y}" r="1.2" fill="#fff" fill-opacity="0.07"/>`;
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
        <rect width="${W}" height="${H}" rx="28" fill="${BG}"/>${dots}
        ${avatars.map(a => halo(a.x, a.y, a.size, a.ring || ACCENT)).join('')}
        ${body}
        ${text(W - 76, H - 30, `${clean(bot.username, 16)} · ${label}`, 17, { anchor: 'end', opacity: 0.55 })}</svg>`;
    const all = [...avatars, { user: bot, x: W - 44, y: H - 36, size: 40 }];
    const layers = await Promise.all(all.map(async a => ({
        input: await loadAvatar(a.user, a.size), left: a.x - a.size / 2, top: a.y - a.size / 2
    })));
    return sharp(Buffer.from(svg)).composite(layers).png().toBuffer();
}

// Container wie im Vorbild: Textzeile, Bild, Signatur
// image ist ein Buffer, gif eine Adresse
function payload({ image, gif, caption, credit }) {
    const box = new ContainerBuilder().setAccentColor(parseInt(ACCENT.slice(1), 16))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(caption))
        .addMediaGalleryComponents(new MediaGalleryBuilder()
            .addItems(new MediaGalleryItemBuilder().setURL(gif || 'attachment://fun.png')))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${bot.username}${credit ? ` · ${credit}` : ''}`));
    return {
        components: [box], files: gif ? [] : [{ attachment: image, name: 'fun.png' }],
        flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [], repliedUser: false }
    };
}
const send = (message, card) => message.reply(payload(card));
const hint = (message, content) => message.reply({ content, allowedMentions: { parse: [] } });
const random = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const format = n => n.toLocaleString('en-US');

async function safe(message, run) {
    bot = message.client.user;
    await message.channel.sendTyping().catch(() => {});
    try {
        return await run();
    } catch (error) {
        console.error('Fun error:', error);
        await hint(message, '❌ Something went wrong.').catch(() => {});
    }
}
const command = (description, aliases, execute) => ({
    description, aliases, category: 'Fun',
    execute: (message, args, context) => safe(message, () => execute(message, args, context))
});

// ===================== SCORES & DUELLE =====================
const SCORES = {
    aura: { title: 'AURA', unit: 'aura', emoji: '✨', min: -10000, max: 10000, ratings: [
        [-10000, 'Black hole', 'not even light escapes this'], [-5000, 'Cursed', 'people cross the street'],
        [0, 'Neutral', 'just existing'], [4000, 'Radiant', 'the room notices'], [8000, 'Legendary', 'main character energy']] },
    iq: { title: 'IQ', unit: 'IQ', emoji: '🧠', min: 50, max: 200, ratings: [
        [50, 'Loading', 'please wait'], [85, 'Average', 'does the job'], [115, 'Smart', 'reads the manual'],
        [140, 'Genius', 'sees the patterns'], [170, 'Einstein', 'beyond this server']] },
    rizz: { title: 'RIZZ', unit: 'rizz', emoji: '😏', min: 0, max: 100, ratings: [
        [0, 'No rizz', 'left on read'], [30, 'Trying', 'points for effort'], [55, 'Smooth', 'gets replies'], [80, 'Unstoppable', 'no one is safe']] },
    luck: { title: 'LUCK', unit: 'luck', emoji: '🍀', min: 0, max: 100, ratings: [
        [0, 'Doomed', 'stay inside today'], [30, 'Meh', 'do not bet on it'], [60, 'Lucky', 'good things coming'], [85, 'Blessed', 'go buy a ticket']] }
};

const ratingFor = (type, value) => [...type.ratings].reverse().find(([from]) => value >= from) || type.ratings[0];
const ratio = (type, value) => (value - type.min) / (type.max - type.min);

// Balken; bei Aura von der Mitte (0) aus
function meter(type, x, y, width, value, color) {
    const at = x + width * ratio(type, value);
    const zero = type.min < 0 ? x + width * ratio(type, 0) : x;
    return `<rect x="${x}" y="${y}" width="${width}" height="10" rx="5" fill="#fff" fill-opacity="0.1"/>` +
        `<rect x="${Math.min(at, zero)}" y="${y}" width="${Math.max(Math.abs(at - zero), 6)}" height="10" rx="5" fill="${color}"/>` +
        (type.min < 0 ? `<rect x="${zero - 1}" y="${y - 7}" width="3" height="24" fill="#fff"/>` : '');
}

async function singleCard(type, user) {
    const value = random(type.min, type.max);
    const [, rank, line] = ratingFor(type, value);
    const small = { anchor: 'start', opacity: 0.55 };
    const image = await render(type.unit.toLowerCase(),
        panel(500, 45, 465, 385) + `<rect x="500" y="70" width="5" height="65" fill="${ACCENT}"/>` +
        text(530, 90, `${type.title} OF`, 16, small) +
        text(530, 122, clean(user.username, 20), 27, { anchor: 'start' }) +
        text(530, 225, format(value), 80, { anchor: 'start' }) +
        text(935, 260, type.unit, 20, { anchor: 'end', opacity: 0.55 }) +
        meter(type, 530, 280, 405, value, ACCENT) +
        text(530, 315, format(type.min), 14, small) + text(935, 315, format(type.max), 14, { anchor: 'end', opacity: 0.55 }) +
        text(530, 358, 'RANK', 16, small) + text(530, 390, rank, 28, { anchor: 'start' }) +
        text(530, 414, line, 17, small),
        [{ user, x: 250, y: 245, size: 240 }]);
    return { image, caption: `${type.emoji} **${user.username}** has **${format(value)} ${type.unit}** · ${line}` };
}

async function duelCard(type, first, second) {
    const a = random(type.min, type.max);
    const b = random(type.min, type.max);
    const side = (x, user, value, won) =>
        panel(x - 180, 320, 360, 125) +
        text(x, 355, clean(user.username), 22, { opacity: won ? 1 : 0.6 }) +
        text(x, 405, format(value), 44, { opacity: won ? 1 : 0.6 }) +
        meter(type, x - 150, 422, 300, value, won ? ACCENT : '#666666');
    const winner = a === b ? null : a > b ? first : second;
    const image = await render(`${type.unit.toLowerCase()} duel`,
        text(500, 65, `${type.title} DUEL`, 32) + text(500, 195, 'VS', 64) +
        text(500, 240, winner ? `${clean(winner.username, 12)} wins` : 'DRAW', 20, { opacity: 0.7 }) +
        side(225, first, a, a >= b) + side(775, second, b, b >= a),
        [{ user: first, x: 225, y: 180, size: 160, ring: a >= b ? ACCENT : '#666666' },
            { user: second, x: 775, y: 180, size: 160, ring: b >= a ? ACCENT : '#666666' }]);
    return { image, caption: `${type.emoji} **${first.username}** vs **${second.username}** · ${winner ? `**${winner.username}** wins` : 'draw'}` };
}

function scoreCommand(key) {
    const type = SCORES[key];
    return command(`Check your ${key} or start a duel: [@user] or duel @user`, [], async (message, args) => {
        const target = message.mentions.users.first();
        if (args[0]?.toLowerCase() === 'duel') {
            if (!target || target.id === message.author.id) return hint(message, `\`!${key} duel @User\``);
            return send(message, await duelCard(type, message.author, target));
        }
        return send(message, await singleCard(type, target || message.author));
    });
}

// ===================== AKTIONEN =====================
async function pairCard(title, line, first, second) {
    const image = await render(title.toLowerCase(),
        text(500, 250, title, 38) + panel(250, 395, 500, 55) + text(500, 431, line, 22) +
        text(220, 385, clean(first.username), 20, { opacity: 0.6 }) +
        text(780, 385, clean(second.username), 20, { opacity: 0.6 }),
        [{ user: first, x: 220, y: 230, size: 190 }, { user: second, x: 780, y: 230, size: 190 }]);
    return { image, caption: `**${first.username}** & **${second.username}** · ${title.toLowerCase()}` };
}

// [Titel, Farbe, Verb, Aliase, auch bei sich selbst erlaubt]
const ACTIONS = {
    hug: ['HUG', '#f59e0b', 'hugs', ['embrace']],
    kiss: ['KISS', '#f43f5e', 'kisses', ['smooch']],
    slap: ['SLAP', '#ef4444', 'slaps', ['hit']],
    wink: ['WINK', '#eab308', 'winks at', []],
    cuddle: ['CUDDLE', '#fb7185', 'cuddles with', ['snuggle']],
    handhold: ['HANDHOLD', '#ec4899', 'holds hands with', ['holdhands']],
    highfive: ['HIGH FIVE', '#38bdf8', 'high-fives', ['hf']],
    lick: ['LICK', '#34d399', 'licks', ['slurp']],
    cheat: ['CHEATER', '#a3a3a3', 'is cheating on', ['cheating']]
};

const actionCommands = Object.fromEntries(Object.entries(ACTIONS).map(([name, [title, , verb, aliases]]) =>
    [name, command(`!${name} @user`, aliases, async (message) => {
        const target = message.mentions.users.first();
        if (!target || target.id === message.author.id) return hint(message, `\`!${name} @User\``);
        const reaction = name === 'cheat' ? null : await getReaction(name); // dafür gibt es keine GIFs
        if (reaction) {
            return send(message, { ...reaction, caption: `**${message.author.username}** ${verb} **${target.username}**` });
        }
        // kein GIF erreichbar: Karte mit beiden Avataren
        const caption = `${clean(message.author.username)} ${verb} ${clean(target.username)}`;
        return send(message, await pairCard(title, caption, message.author, target));
    })]));

async function textCard(user, title, line) {
    const image = await render(title.toLowerCase(),
        panel(500, 100, 465, 290) + text(530, 165, title, 30, { anchor: 'start', opacity: 0.55 }) +
        text(530, 215, clean(user.username, 20), 30, { anchor: 'start' }) +
        line.map((part, i) => text(530, 285 + i * 40, part, 26, { anchor: 'start', bold: false })).join(''),
        [{ user, x: 250, y: 245, size: 240 }]);
    return { image, caption: `**${user.username}** · ${line.join(' ')}` };
}

// ===================== HEIRATEN =====================
const getMarriage = async (supabase, guildId, userId) => {
    const { data, error } = await supabase.from('marriages').select('partner_id, married_at')
        .eq('guild_id', guildId).eq('user_id', userId).limit(1);
    if (error) throw new Error(error.message);
    return data[0];
};
const pending = new Set();

async function propose(message, args, { supabase }) {
    const target = message.mentions.users.first();
    const { author, guild } = message;
    if (!target || target.bot || target.id === author.id) return hint(message, '`!marry @User`');
    if (await getMarriage(supabase, guild.id, author.id)) return hint(message, 'You are already married. Use `!divorce` first.');
    if (await getMarriage(supabase, guild.id, target.id)) return hint(message, 'This user is already married.');

    const key = `${guild.id}:${author.id}`;
    if (pending.has(key)) return hint(message, 'You already have an open proposal.');
    pending.add(key);
    setTimeout(() => pending.delete(key), 60000);

    const card = async (title, line) => payload(await pairCard(title, line, author, target));
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('marry_yes').setLabel('Accept').setEmoji('💍').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('marry_no').setLabel('Reject').setEmoji('💔').setStyle(ButtonStyle.Danger));
    const first = await card('PROPOSAL', `${clean(author.username)} wants to marry ${clean(target.username)}`);
    first.components[0].addTextDisplayComponents(new TextDisplayBuilder().setContent(`${target}, do you accept?`))
        .addActionRowComponents(row);
    const proposal = await message.reply({ ...first, allowedMentions: { users: [target.id] } });

    const collector = proposal.createMessageComponentCollector({ time: 60000 });
    collector.on('collect', async click => {
        try {
            if (click.user.id !== target.id) {
                return await click.reply({ content: 'This proposal is not for you.', flags: MessageFlags.Ephemeral });
            }
            collector.stop('answered');
            pending.delete(key);
            await click.deferUpdate();
            let yes = click.customId === 'marry_yes';
            // inzwischen anders verheiratet?
            if (yes && (await getMarriage(supabase, guild.id, author.id) || await getMarriage(supabase, guild.id, target.id))) yes = false;
            if (yes) {
                const { error } = await supabase.from('marriages').insert([
                    { guild_id: guild.id, user_id: author.id, partner_id: target.id },
                    { guild_id: guild.id, user_id: target.id, partner_id: author.id }
                ]);
                if (error) throw new Error(error.message);
            }
            const result = yes ? await card('MARRIED', 'Congratulations!') : await card('REJECTED', 'Maybe next time.');
            await proposal.edit({ ...result, attachments: [] });
        } catch (error) {
            console.error('Marry:', error);
        }
    });
    collector.on('end', (collected, reason) => {
        if (reason !== 'time') return;
        card('EXPIRED', 'No answer in time.')
            .then(result => proposal.edit({ ...result, attachments: [] })).catch(() => {});
    });
}

// ===================== COMMANDS =====================
const subCommands = {
    aura: scoreCommand('aura'),
    iq: scoreCommand('iq'),
    rizz: scoreCommand('rizz'),
    luck: scoreCommand('luck'),
    ...actionCommands,

    ship: command('Ship two users', [], async (message) => {
        const users = [...message.mentions.users.values()];
        const first = users.length > 1 ? users[0] : message.author;
        const others = message.guild.members.cache.filter(m => !m.user.bot && m.id !== first.id);
        const second = users.length > 1 ? users[1] : users[0] || others.random()?.user;
        if (!second || second.id === first.id) return hint(message, '`!ship @User [@User]`');

        const percent = random(0, 100);
        const mixed = first.username.slice(0, Math.ceil(first.username.length / 2)) +
            second.username.slice(Math.floor(second.username.length / 2));
        const rating = ['No chance...', 'Difficult...', 'Could work!', 'Good combo!', 'PERFECT MATCH!'][Math.min(Math.floor(percent / 20), 4)];
        const image = await render('ship',
            heart(500, 195, 2, '#ffffff') + text(500, 195, `${percent}%`, 36, { color: BG }) +
            panel(250, 330, 500, 120) + text(500, 368, clean(mixed, 20), 26) +
            meter({ min: 0, max: 100 }, 290, 388, 420, percent, ACCENT) +
            text(500, 432, rating, 20, { bold: false, opacity: 0.7 }) +
            text(175, 345, clean(first.username, 12), 20) + text(825, 345, clean(second.username, 12), 20),
            [{ user: first, x: 175, y: 210, size: 170 }, { user: second, x: 825, y: 210, size: 170 }]);
        return send(message, { image, caption: `💘 **${first.username}** × **${second.username}** · **${percent}%**` });
    }),

    marry: command('Propose to someone', ['propose'], propose),

    divorce: command('Divorce your partner', ['div'], async (message, args, { supabase, client }) => {
        const marriage = await getMarriage(supabase, message.guild.id, message.author.id);
        if (!marriage) return hint(message, 'You are not married.');
        const { error } = await supabase.from('marriages').delete()
            .eq('guild_id', message.guild.id).in('user_id', [message.author.id, marriage.partner_id]);
        if (error) throw new Error(error.message);
        const partner = await client.users.fetch(marriage.partner_id);
        return send(message, await pairCard('DIVORCED', 'It is over.', message.author, partner));
    }),

    marrystatus: command('Show relationship status', ['relationship'], async (message, args, { supabase, client }) => {
        const user = message.mentions.users.first() || message.author;
        const marriage = await getMarriage(supabase, message.guild.id, user.id);
        if (!marriage) return send(message, await textCard(user, 'STATUS', ['Single']));
        const partner = await client.users.fetch(marriage.partner_id);
        const since = marriage.married_at ? new Date(marriage.married_at).toLocaleDateString('de-DE') : '-';
        return send(message, await pairCard('MARRIED', `since ${since}`, user, partner));
    }),

    cry: command('Cry', ['weep'], async message => {
        const reaction = await getReaction('cry');
        return send(message, reaction ? { ...reaction, caption: `**${message.author.username}** is crying...` }
            : await textCard(message.author, 'CRY', ['is crying...']));
    }),

    fortune: command('Open a fortune cookie', ['cookie'], async (message) => {
        const fortunes = [['A big surprise', 'is waiting for you.'], ['Your future', 'looks bright.'],
            ['Money is coming', 'your way.'], ['Love is knocking', 'at your door.'], ['A celebration', 'awaits you.'],
            ['You should', 'sleep more.'], ['Pizza is the answer', 'to everything.']];
        return send(message, await textCard(message.author, 'FORTUNE COOKIE', fortunes[random(0, fortunes.length - 1)]));
    })
};

module.exports = { category: 'Fun', subCommands };
