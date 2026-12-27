const sharp = require('sharp');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

const W = 1000, H = 420;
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

// avatars: [{ user, x, y, size, ring }] mit x/y als Mittelpunkt
async function render(accent, body, avatars = []) {
    const rings = avatars.map(a =>
        `<circle cx="${a.x}" cy="${a.y}" r="${a.size / 2 + 16}" fill="${a.ring || accent}" fill-opacity="0.18"/>` +
        `<circle cx="${a.x}" cy="${a.y}" r="${a.size / 2 + 6}" fill="${a.ring || accent}"/>`).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
        <defs>
          <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b0c10"/><stop offset="1" stop-color="#1d1e2b"/></linearGradient>
          <radialGradient id="glow"><stop offset="0" stop-color="${accent}" stop-opacity="0.45"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>
        </defs>
        <rect width="${W}" height="${H}" rx="32" fill="url(#bg)"/>
        <circle cx="${W / 2}" cy="0" r="420" fill="url(#glow)"/>
        <rect x="12" y="12" width="${W - 24}" height="${H - 24}" rx="24" fill="#fff" fill-opacity="0.03" stroke="${accent}" stroke-opacity="0.35" stroke-width="2"/>
        ${rings}${body}</svg>`;
    const layers = await Promise.all(avatars.map(async a => ({
        input: await loadAvatar(a.user, a.size), left: a.x - a.size / 2, top: a.y - a.size / 2
    })));
    return sharp(Buffer.from(svg)).composite(layers).png().toBuffer();
}

const file = image => [{ attachment: image, name: 'fun.png' }];
const send = (message, image) => message.reply({ files: file(image), allowedMentions: { repliedUser: false } });
const hint = (message, content) => message.reply({ content, allowedMentions: { parse: [] } });
const random = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

async function safe(message, run) {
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
    aura: { title: 'AURA', color: '#a855f7', min: -1000, max: 10000,
        ratings: [[0, 'Negative aura'], [2500, 'Low battery'], [5000, 'Solid vibes'], [7500, 'Main character'], [9000, 'Legendary']] },
    iq: { title: 'IQ', color: '#22d3ee', min: 50, max: 200,
        ratings: [[50, 'Loading...'], [85, 'Average enjoyer'], [115, 'Smart'], [140, 'Genius'], [170, 'Einstein level']] },
    rizz: { title: 'RIZZ', color: '#ec4899', min: 0, max: 100,
        ratings: [[0, 'No rizz'], [30, 'Trying hard'], [55, 'Smooth'], [80, 'Unstoppable']] },
    luck: { title: 'LUCK', color: '#22c55e', min: 0, max: 100,
        ratings: [[0, 'Stay inside'], [30, 'Meh'], [60, 'Lucky day'], [85, 'Buy a ticket']] }
};

const ratingFor = (type, value) => [...type.ratings].reverse().find(([from]) => value >= from)?.[1] || type.ratings[0][1];
const ratio = (type, value) => (value - type.min) / (type.max - type.min);

function singleCard(type, user) {
    const value = random(type.min, type.max);
    return render(type.color,
        text(390, 100, type.title, 30, { anchor: 'start', color: type.color }) +
        text(390, 150, clean(user.username, 22), 34, { anchor: 'start' }) +
        text(390, 270, value, 100, { anchor: 'start' }) +
        bar(390, 305, 540, ratio(type, value), type.color) +
        text(390, 362, ratingFor(type, value), 24, { anchor: 'start', bold: false, opacity: 0.75 }),
        [{ user, x: 200, y: 210, size: 240 }]);
}

function duelCard(type, first, second) {
    const a = random(type.min, type.max);
    const b = random(type.min, type.max);
    const side = (x, user, value, won) =>
        text(x, 290, clean(user.username), 26) +
        text(x, 345, value, 50, { color: won ? '#facc15' : '#fff' }) +
        bar(x - 150, 368, 300, ratio(type, value), won ? '#facc15' : type.color);
    const result = a === b ? 'DRAW' : `${clean(a > b ? first.username : second.username, 14)} wins`;
    return render(type.color,
        text(500, 65, `${type.title} DUEL`, 34) + text(500, 190, 'VS', 72, { color: type.color }) +
        text(500, 240, result, 22, { color: '#facc15' }) +
        side(210, first, a, a > b) + side(790, second, b, b > a),
        [{ user: first, x: 210, y: 150, size: 170, ring: a > b ? '#facc15' : type.color },
            { user: second, x: 790, y: 150, size: 170, ring: b > a ? '#facc15' : type.color }]);
}

function scoreCommand(key) {
    const type = SCORES[key];
    return command(`${type.title}: !${key} [@user] or !${key} duel @user`, [], async (message, args) => {
        const target = message.mentions.users.first();
        if (args[0]?.toLowerCase() === 'duel') {
            if (!target || target.id === message.author.id) return hint(message, `\`!${key} duel @User\``);
            return send(message, await duelCard(type, message.author, target));
        }
        return send(message, await singleCard(type, target || message.author));
    });
}

// ===================== AKTIONEN =====================
function pairCard(color, title, caption, first, second) {
    return render(color,
        text(500, 215, title, 46, { color }) + text(500, 370, caption, 28) +
        text(220, 330, clean(first.username), 22, { bold: false }) +
        text(780, 330, clean(second.username), 22, { bold: false }),
        [{ user: first, x: 220, y: 180, size: 220 }, { user: second, x: 780, y: 180, size: 220 }]);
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

const actionCommands = Object.fromEntries(Object.entries(ACTIONS).map(([name, [title, color, verb, aliases]]) =>
    [name, command(`!${name} @user`, aliases, async (message) => {
        const target = message.mentions.users.first();
        if (!target || target.id === message.author.id) return hint(message, `\`!${name} @User\``);
        const caption = `${clean(message.author.username)} ${verb} ${clean(target.username)}`;
        return send(message, await pairCard(color, title, caption, message.author, target));
    })]));

function textCard(user, color, title, line) {
    return render(color,
        text(390, 140, title, 34, { anchor: 'start', color }) +
        text(390, 195, clean(user.username, 22), 30, { anchor: 'start' }) +
        line.map((part, i) => text(390, 260 + i * 40, part, 26, { anchor: 'start', bold: false })).join(''),
        [{ user, x: 200, y: 210, size: 240 }]);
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

    const card = async (color, title, caption) => file(await pairCard(color, title, caption, author, target));
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('marry_yes').setLabel('Accept').setEmoji('💍').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('marry_no').setLabel('Reject').setEmoji('💔').setStyle(ButtonStyle.Danger));
    const proposal = await message.reply({
        content: `${target}, do you accept?`,
        files: await card('#f472b6', 'PROPOSAL', `${clean(author.username)} wants to marry ${clean(target.username)}`),
        components: [row], allowedMentions: { users: [target.id] }
    });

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
            await proposal.edit({
                content: '', components: [], attachments: [],
                files: yes ? await card('#22c55e', 'MARRIED', 'Congratulations!') : await card('#ef4444', 'REJECTED', 'Maybe next time.')
            });
        } catch (error) {
            console.error('Marry:', error);
        }
    });
    collector.on('end', (collected, reason) => {
        if (reason !== 'time') return;
        proposal.edit({ content: '⌛ Proposal expired.', components: [] }).catch(() => {});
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
        return send(message, await render('#f43f5e',
            heart(500, 160, 2.2, '#f43f5e') + text(500, 160, `${percent}%`, 40) +
            text(500, 270, clean(mixed, 20), 28) + bar(250, 315, 500, percent / 100, '#f43f5e') +
            text(500, 375, rating, 26, { bold: false }) +
            text(175, 320, clean(first.username, 12), 20) + text(825, 320, clean(second.username, 12), 20),
            [{ user: first, x: 175, y: 170, size: 210 }, { user: second, x: 825, y: 170, size: 210 }]));
    }),

    marry: command('Propose to someone', ['propose'], propose),

    divorce: command('Divorce your partner', ['div'], async (message, args, { supabase, client }) => {
        const marriage = await getMarriage(supabase, message.guild.id, message.author.id);
        if (!marriage) return hint(message, 'You are not married.');
        const { error } = await supabase.from('marriages').delete()
            .eq('guild_id', message.guild.id).in('user_id', [message.author.id, marriage.partner_id]);
        if (error) throw new Error(error.message);
        const partner = await client.users.fetch(marriage.partner_id);
        return send(message, await pairCard('#94a3b8', 'DIVORCED', 'It is over.', message.author, partner));
    }),

    marrystatus: command('Show relationship status', ['relationship'], async (message, args, { supabase, client }) => {
        const user = message.mentions.users.first() || message.author;
        const marriage = await getMarriage(supabase, message.guild.id, user.id);
        if (!marriage) return send(message, await textCard(user, '#94a3b8', 'STATUS', ['Single']));
        const partner = await client.users.fetch(marriage.partner_id);
        const since = marriage.married_at ? new Date(marriage.married_at).toLocaleDateString('de-DE') : '-';
        return send(message, await pairCard('#f472b6', 'MARRIED', `since ${since}`, user, partner));
    }),

    cry: command('Cry', ['weep'], async message =>
        send(message, await textCard(message.author, '#60a5fa', 'CRY', ['is crying...']))),

    fortune: command('Open a fortune cookie', ['cookie'], async (message) => {
        const fortunes = [['A big surprise', 'is waiting for you.'], ['Your future', 'looks bright.'],
            ['Money is coming', 'your way.'], ['Love is knocking', 'at your door.'], ['A celebration', 'awaits you.'],
            ['You should', 'sleep more.'], ['Pizza is the answer', 'to everything.']];
        return send(message, await textCard(message.author, '#fbbf24', 'FORTUNE COOKIE', fortunes[random(0, fortunes.length - 1)]));
    })
};

module.exports = { category: 'Fun', subCommands };
