// Last.fm: !fm zeigt, was jemand gerade hört, !fmtop die meistgehörten Künstler, Songs oder Alben.
const sharp = require('sharp');
const {
    ContainerBuilder, TextDisplayBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags
} = require('discord.js');
const { db, saveRow } = require('../lib/db');
const { clean, text, compact, loadImage } = require('../lib/draw');
const { FmError, hasKey, getUser, getRecent, getPlays, getTop, PERIODS, KINDS } = require('../lib/lastfm');

const W = 1000, RED = '#e4141e';
const PERIOD_NAMES = { week: 'last 7 days', month: 'last month', year: 'last 12 months', all: 'all time' };
const NAME = /^[a-z][\w-]{1,14}$/i;
const COOLDOWN_MS = 4000;

// ===================== ZEICHNEN =====================
const frame = (height, content) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}">
    <defs><radialGradient id="glow" cx="0.9" cy="0.05" r="0.9"><stop offset="0" stop-color="#5c1016"/><stop offset="1" stop-color="#101116"/></radialGradient></defs>
    <rect width="${W}" height="${height}" rx="28" fill="url(#glow)"/>${content}</svg>`;
const paint = async (svg, images) => sharp(Buffer.from(svg)).composite(await Promise.all(images.filter(i => i.url).map(async ({ url, size, left, top, radius }) =>
    ({ input: await loadImage(url, size, size, radius), left, top })))).png().toBuffer();
const empty = (x, y, size, radius) => `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${radius}" fill="#33353c"/>`;

function ago(seconds) {
    const minutes = Math.max(Math.floor((Date.now() / 1000 - seconds) / 60), 0);
    if (minutes < 60) return `${minutes}m ago`;
    return minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
}

function drawNow(user, [now, ...before], plays) {
    const bars = now.playing ? [26, 40, 18, 32].map((h, i) => `<rect x="${360 + i * 11}" y="${92 - h}" width="7" height="${h}" rx="3" fill="${RED}"/>`).join('') : '';
    const older = before.slice(0, 3).map((t, i) => {
        const y = 418 + i * 42;
        return text(40, y, clean(`${t.name} · ${t.artist}`, 62), 20, { bold: false, opacity: 0.85 }) +
            text(960, y, t.at ? ago(t.at) : '', 18, { bold: false, opacity: 0.5, anchor: 'end' });
    }).join('');
    const height = before.length ? 400 + before.slice(0, 3).length * 42 + 20 : 340;
    return paint(frame(height, `${empty(40, 40, 280, 20)}${bars}
        ${text(now.playing ? 412 : 360, 90, now.playing ? 'LISTENING NOW' : `LAST SONG${now.at ? ` · ${ago(now.at)}` : ''}`, 20, { color: '#ff6b73' })}
        ${text(360, 150, clean(now.name, 25), 38)}
        ${text(360, 195, clean(now.artist, 36), 26, { opacity: 0.85 })}
        ${text(360, 232, clean(now.album, 50), 19, { bold: false, opacity: 0.55 })}
        ${text(360, 300, clean(user.name, 20), 20)}
        ${text(960, 300, `${plays ? `${compact(plays)}× this song · ` : ''}${compact(user.plays)} plays in total`, 18, { bold: false, opacity: 0.65, anchor: 'end' })}
        ${before.length ? `<rect x="40" y="355" width="920" height="1" fill="#fff" fill-opacity="0.15"/>${text(40, 384, 'BEFORE THAT', 15, { opacity: 0.45 })}` : ''}
        ${older}`), [{ url: now.image, size: 280, left: 40, top: 40, radius: 20 }]);
}

function drawTop(user, kind, period, rows) {
    const most = Math.max(...rows.map(r => r.plays), 1);
    const y = i => 130 + i * 100;
    const lines = rows.map((r, i) => `${text(62, y(i) + 50, i + 1, 28, { anchor: 'middle', opacity: 0.6 })}${empty(100, y(i), 80, 14)}
        ${text(205, y(i) + 30, clean(r.name, 38), 24)}${r.artist ? text(205, y(i) + 56, clean(r.artist, 48), 17, { bold: false, opacity: 0.6 }) : ''}
        <rect x="205" y="${y(i) + 68}" width="755" height="8" rx="4" fill="#fff" fill-opacity="0.1"/>
        <rect x="205" y="${y(i) + 68}" width="${Math.max(r.plays / most * 755, 8)}" height="8" rx="4" fill="${RED}"/>
        ${text(960, y(i) + 30, `${compact(r.plays)} plays`, 19, { anchor: 'end', opacity: 0.85 })}`).join('');
    return paint(frame(y(rows.length) + 10, `${text(40, 65, `Top ${kind}`, 38)}${text(40, 98, PERIOD_NAMES[period], 20, { bold: false, opacity: 0.6 })}
        ${text(960, 65, clean(user.name, 20), 24, { anchor: 'end' })}${text(960, 98, `${compact(user.plays)} plays in total`, 18, { bold: false, opacity: 0.6, anchor: 'end' })}
        ${lines}`), rows.map((r, i) => ({ url: r.image, size: 80, left: 100, top: y(i), radius: 14 })));
}

// ===================== COMMANDS =====================
const prefix = message => message.client.prefixes?.get(message.guild.id) || '!';
const hint = (message, content) => message.reply({ content, allowedMentions: { parse: [] } });

async function sendCard(message, image, user) {
    const box = new ContainerBuilder().setAccentColor(0xE4141E)
        .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('attachment://lastfm.png')))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent('-# Powered by [Last.fm](https://www.last.fm) · pictures: Deezer'))
        .addActionRowComponents(new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel('Open on Last.fm').setStyle(ButtonStyle.Link)
            .setURL(`https://www.last.fm/user/${encodeURIComponent(user.name)}`)));
    return message.reply({ components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] }, files: [{ attachment: image, name: 'lastfm.png' }] });
}

// Fehler von Last.fm oder eine fehlende Tabelle verständlich melden
const lastUse = new Map(); // userId -> Zeitpunkt
const command = (description, aliases, execute) => ({
    category: 'Social', description, aliases,
    async execute(message, args, { supabase }) {
        if (!hasKey()) return hint(message, '❌ Last.fm is not set up yet. The bot owner has to add the key first.');
        const { id } = message.author;
        if (Date.now() - (lastUse.get(id) || 0) < COOLDOWN_MS) return hint(message, '⏳ Please wait a few seconds.');
        lastUse.set(id, Date.now());
        setTimeout(() => lastUse.delete(id), COOLDOWN_MS).unref();
        try {
            return await execute(message, args, supabase);
        } catch (error) {
            if (error instanceof FmError) return hint(message, `❌ ${error.message}`);
            if (/lastfm_users/.test(error.message)) {
                console.error('Last.fm:', error.message);
                return hint(message, '❌ The database table is missing. The bot owner has to run `supabase/lastfm.sql` once.');
            }
            throw error;
        }
    }
});

// Name bei Last.fm. Ohne Verknüpfung: erklärt, wie es geht, und gibt null zurück
async function findName(message, supabase) {
    const user = message.mentions.users.first() || message.author;
    const [row] = await db(supabase.from('lastfm_users').select('username').eq('user_id', user.id).limit(1));
    if (row) return row.username;
    await hint(message, user.id === message.author.id
        ? `🎵 Connect your Last.fm first: \`${prefix(message)}fmset <your Last.fm name>\`\n-# No account? Create one for free on last.fm and connect Spotify there.`
        : `❌ **${user.username}** has not connected Last.fm yet.`);
    return null;
}

async function setName(message, args, supabase) {
    const name = (args[0] || '').replace(/^@/, '');
    if (['remove', 'off', 'delete'].includes(name.toLowerCase())) {
        await db(supabase.from('lastfm_users').delete().eq('user_id', message.author.id));
        return hint(message, '✅ Your Last.fm is not connected anymore.');
    }
    if (!NAME.test(name)) return hint(message, `\`${prefix(message)}fmset <your Last.fm name>\` or \`${prefix(message)}fmset remove\``);
    const user = await getUser(name);
    await saveRow(supabase, 'lastfm_users', ['user_id'], { user_id: message.author.id, username: user.name });
    return hint(message, `✅ Connected with **${user.name}** (${compact(user.plays)} plays). Now try \`${prefix(message)}fm\` and \`${prefix(message)}fmtop\`.\n-# Everyone on servers with me can see this card. Remove it with \`${prefix(message)}fmset remove\`.`);
}

async function showNow(message, args, supabase) {
    if (args[0]?.toLowerCase() === 'set') return setName(message, args.slice(1), supabase);
    if (args[0]?.toLowerCase() === 'top') return showTop(message, args.slice(1), supabase);
    const name = await findName(message, supabase);
    if (!name) return;
    await message.channel.sendTyping().catch(() => {});
    const [user, tracks] = await Promise.all([getUser(name), getRecent(name)]);
    if (!tracks.length) return hint(message, `🎵 **${user.name}** has not listened to anything yet.`);
    return sendCard(message, await drawNow(user, tracks, await getPlays(name, tracks[0])), user);
}

async function showTop(message, args, supabase) {
    const words = args.map(a => a.toLowerCase());
    const pick = (options, fallback) => Object.keys(options).find(o => words.some(w => w === o || `${w}s` === o)) || fallback;
    const kind = words.some(w => /^tracks?$/.test(w)) ? 'songs' : pick(KINDS, 'artists');
    const period = pick(PERIODS, 'week');
    const name = await findName(message, supabase);
    if (!name) return;
    await message.channel.sendTyping().catch(() => {});
    const [user, rows] = await Promise.all([getUser(name), getTop(name, kind, period)]);
    if (!rows.length) return hint(message, `🎵 **${user.name}** has no plays in this time (${PERIOD_NAMES[period]}).`);
    return sendCard(message, await drawTop(user, kind, period, rows), user);
}

module.exports = {
    category: 'Social', drawNow, drawTop,
    subCommands: {
        fm: command('Show what someone is listening to (Last.fm)', ['lastfm'], showNow),
        fmtop: command('Top artists, songs or albums: [artists|songs|albums] [week|month|year|all]', ['fmt'], showTop),
        fmset: command('Connect your Last.fm account', [], setName)
    }
};
