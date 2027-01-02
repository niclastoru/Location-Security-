// Musik-Karten. ListenBrainz: !fm (gerade gehört), !fmtop (meistgehört). !spotify liest den Discord-Status, dafür muss sich niemand anmelden.
const sharp = require('sharp');
const {
    ContainerBuilder, TextDisplayBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ActivityType
} = require('discord.js');
const { db, saveRow } = require('../lib/db');
const { clean, text, compact, loadImage } = require('../lib/draw');
const { FmError, findUser, getCount, getRecent, getTop, PERIODS, KINDS } = require('../lib/listenbrainz');

const W = 1000;
const FM = { color: '#eb743b', light: '#ff9a68', glow: '#4b2a63' };
const SPOTIFY = { color: '#1db954', light: '#1ed760', glow: '#0d4a25' };
const MAX_NAME = 64;
const COOLDOWN_MS = 4000;

// ===================== ZEICHNEN =====================
const frame = (height, { glow }, content) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}">
    <defs><radialGradient id="glow" cx="0.9" cy="0.05" r="0.9"><stop offset="0" stop-color="${glow}"/><stop offset="1" stop-color="#101116"/></radialGradient></defs>
    <rect width="${W}" height="${height}" rx="28" fill="url(#glow)"/>${content}</svg>`;
const paint = async (svg, images) => sharp(Buffer.from(svg)).composite(await Promise.all(images.filter(i => i.url).map(async ({ url, size, left, top, radius }) =>
    ({ input: await loadImage(url, size, size, radius), left, top })))).png().toBuffer();
const empty = (x, y, size, radius) => `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${radius}" fill="#33353c"/>`;

const total = user => (user.plays == null ? '' : `${compact(user.plays)} plays in total`);

function ago(seconds) {
    const minutes = Math.max(Math.floor((Date.now() / 1000 - seconds) / 60), 0);
    if (minutes < 60) return `${minutes}m ago`;
    return minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
}

const bars = color => [26, 40, 18, 32].map((h, i) => `<rect x="${360 + i * 11}" y="${92 - h}" width="7" height="${h}" rx="3" fill="${color}"/>`).join('');
// Cover links, daneben Überschrift, Song, Künstler und Album
const songPart = (style, song, title) => `${empty(40, 40, 280, 12)}${song.playing ? bars(style.color) : ''}
    ${text(song.playing ? 412 : 360, 90, title, 20, { color: style.light })}
    ${text(360, 150, clean(song.name, 25), 38)}
    ${text(360, 195, clean(song.artist, 36), 26, { opacity: 0.85 })}
    ${text(360, 232, clean(song.album, 50), 19, { bold: false, opacity: 0.55 })}`;
const cover = url => [{ url, size: 280, left: 40, top: 40, radius: 12 }];

function drawNow(user, [now, ...before]) {
    const older = before.slice(0, 3).map((t, i) => {
        const y = 418 + i * 42;
        return text(40, y, clean(`${t.name} · ${t.artist}`, 62), 20, { bold: false, opacity: 0.85 }) +
            text(960, y, t.at ? ago(t.at) : '', 18, { bold: false, opacity: 0.5, anchor: 'end' });
    }).join('');
    return paint(frame(before.length ? 420 + before.slice(0, 3).length * 42 : 360, FM, `
        ${songPart(FM, now, now.playing ? 'LISTENING NOW' : `LAST SONG${now.at ? ` · ${ago(now.at)}` : ''}`)}
        ${text(360, 300, clean(user.name, 20), 20)}${text(960, 300, total(user), 18, { bold: false, opacity: 0.65, anchor: 'end' })}
        ${before.length ? `<rect x="40" y="355" width="920" height="1" fill="#fff" fill-opacity="0.15"/>${text(40, 384, 'BEFORE THAT', 15, { opacity: 0.45 })}` : ''}
        ${older}`), cover(now.image));
}

const clock = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
function drawSpotify(name, song) {
    const length = song.end - song.start;
    const played = Math.min(Math.max(Date.now() - song.start, 0), length);
    const bar = length > 0 ? `<rect x="360" y="262" width="600" height="8" rx="4" fill="#fff" fill-opacity="0.15"/>
        <rect x="360" y="262" width="${Math.max(played / length * 600, 8)}" height="8" rx="4" fill="${SPOTIFY.color}"/>
        ${text(360, 302, clock(played), 18, { bold: false, opacity: 0.7 })}${text(960, 302, clock(length), 18, { bold: false, opacity: 0.7, anchor: 'end' })}` : '';
    return paint(frame(360, SPOTIFY, `${songPart(SPOTIFY, song, clean(`${name} is listening to Spotify`, 45))}${bar}`), cover(song.image));
}

function drawTop(user, kind, label, rows) {
    const most = Math.max(...rows.map(r => r.plays), 1);
    const y = i => 130 + i * 100;
    const lines = rows.map((r, i) => `${text(62, y(i) + 50, i + 1, 28, { anchor: 'middle', opacity: 0.6 })}${empty(100, y(i), 80, 14)}
        ${text(205, y(i) + 30, clean(r.name, 38), 24)}${r.artist ? text(205, y(i) + 56, clean(r.artist, 48), 17, { bold: false, opacity: 0.6 }) : ''}
        <rect x="205" y="${y(i) + 68}" width="755" height="8" rx="4" fill="#fff" fill-opacity="0.1"/>
        <rect x="205" y="${y(i) + 68}" width="${Math.max(r.plays / most * 755, 8)}" height="8" rx="4" fill="${FM.color}"/>
        ${text(960, y(i) + 30, `${compact(r.plays)} plays`, 19, { anchor: 'end', opacity: 0.85 })}`).join('');
    return paint(frame(y(rows.length) + 10, FM, `${text(40, 65, `Top ${kind}`, 38)}${text(40, 98, label, 20, { bold: false, opacity: 0.6 })}
        ${text(960, 65, clean(user.name, 20), 24, { anchor: 'end' })}${text(960, 98, total(user), 18, { bold: false, opacity: 0.6, anchor: 'end' })}
        ${lines}`), rows.map((r, i) => ({ url: r.image, size: 80, left: 100, top: y(i), radius: 14 })));
}

// ===================== COMMANDS =====================
const prefix = message => message.client.prefixes?.get(message.guild.id) || '!';
const hint = (message, content) => message.reply({ content, allowedMentions: { parse: [] } });

const sendCard = async (message, image, style, source, label, url) => {
    const box = new ContainerBuilder().setAccentColor(parseInt(style.color.slice(1), 16))
        .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('attachment://music.png')))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${source}`));
    if (url) box.addActionRowComponents(new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(url)));
    return message.reply({ components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] }, files: [{ attachment: await image, name: 'music.png' }] });
};
const sendFm = (message, image, user) => sendCard(message, image, FM, 'Data from [ListenBrainz](https://listenbrainz.org) · pictures: Deezer',
    'Open on ListenBrainz', `https://listenbrainz.org/user/${encodeURIComponent(user.name)}/`);

// Fehler von ListenBrainz oder eine fehlende Tabelle verständlich melden
const lastUse = new Map(); // userId -> Zeitpunkt
const command = (description, aliases, execute) => ({
    category: 'Social', description, aliases,
    async execute(message, args, { supabase }) {
        const { id } = message.author;
        if (Date.now() - (lastUse.get(id) || 0) < COOLDOWN_MS) return hint(message, '⏳ Please wait a few seconds.');
        lastUse.set(id, Date.now());
        setTimeout(() => lastUse.delete(id), COOLDOWN_MS).unref();
        try {
            return await execute(message, args, supabase);
        } catch (error) {
            if (error instanceof FmError) return hint(message, `❌ ${error.message}`);
            if (/listenbrainz_users/.test(error.message)) {
                console.error('ListenBrainz:', error.message);
                return hint(message, '❌ The database table is missing. The bot owner has to run `supabase/listenbrainz.sql` once.');
            }
            throw error;
        }
    }
});

// Name bei ListenBrainz. Ohne Verknüpfung: erklärt, wie es geht, und gibt null zurück
async function findName(message, supabase) {
    const user = message.mentions.users.first() || message.author;
    const [row] = await db(supabase.from('listenbrainz_users').select('username').eq('user_id', user.id).limit(1));
    if (row) return row.username;
    await hint(message, user.id === message.author.id
        ? `🎵 Connect your ListenBrainz first: \`${prefix(message)}fmset <your ListenBrainz name>\`\n-# No account? Create one for free on listenbrainz.org and connect Spotify there. Or just use \`${prefix(message)}spotify\`.`
        : `❌ **${user.username}** has not connected ListenBrainz yet.`);
    return null;
}

async function setName(message, args, supabase) {
    const name = args.join(' ').trim();
    if (['remove', 'off', 'delete'].includes(name.toLowerCase())) {
        await db(supabase.from('listenbrainz_users').delete().eq('user_id', message.author.id));
        return hint(message, '✅ Your ListenBrainz is not connected anymore.');
    }
    if (!name || name.length > MAX_NAME || /[/<>`\n]/.test(name)) return hint(message, `\`${prefix(message)}fmset <your ListenBrainz name>\` or \`${prefix(message)}fmset remove\``);
    const user = { name: await findUser(name) };
    await saveRow(supabase, 'listenbrainz_users', ['user_id'], { user_id: message.author.id, username: user.name });
    return hint(message, `✅ Connected with **${user.name}** on ListenBrainz. Now try \`${prefix(message)}fm\` and \`${prefix(message)}fmtop\`.\n-# Everyone on servers with me can see this card. Remove it with \`${prefix(message)}fmset remove\`.`);
}

async function showNow(message, args, supabase) {
    if (args[0]?.toLowerCase() === 'set') return setName(message, args.slice(1), supabase);
    if (args[0]?.toLowerCase() === 'top') return showTop(message, args.slice(1), supabase);
    const name = await findName(message, supabase);
    if (!name) return;
    await message.channel.sendTyping().catch(() => {});
    const [plays, tracks] = await Promise.all([getCount(name), getRecent(name)]);
    const user = { name, plays };
    if (!tracks.length) return hint(message, `🎵 **${user.name}** has not listened to anything yet.`);
    return sendFm(message, drawNow(user, tracks), user);
}

async function showTop(message, args, supabase) {
    const words = args.map(a => a.toLowerCase());
    const pick = (options, fallback) => Object.keys(options).find(o => words.some(w => w === o || `${w}s` === o)) || fallback;
    const kind = words.some(w => /^tracks?$/.test(w)) ? 'songs' : pick(KINDS, 'artists');
    const period = pick(PERIODS, 'week');
    const name = await findName(message, supabase);
    if (!name) return;
    await message.channel.sendTyping().catch(() => {});
    const [plays, top] = await Promise.all([getCount(name), getTop(name, kind, period)]);
    if (!top) return hint(message, `🎵 There are no statistics for **${name}** yet. ListenBrainz counts new songs once a day.`);
    const user = { name, plays };
    return sendFm(message, drawTop(user, kind, top.label, top.rows), user);
}

// Discord kennt den Song, wenn Spotify verbunden ist und im Status angezeigt wird
async function showSpotify(message) {
    const user = message.mentions.users.first() || message.author;
    const { guild } = message;
    const presence = guild.presences.cache.get(user.id) ||
        (await guild.members.fetch({ user: [user.id], withPresences: true }).catch(() => null))?.get(user.id)?.presence;
    const song = presence?.activities.find(a => a.type === ActivityType.Listening && a.name === 'Spotify' && a.details);
    if (!song) {
        return hint(message, user.id === message.author.id
            ? '🎧 I cannot see a Spotify song in your status.\n-# Play a song and check in Discord: Settings → Connections → Spotify → **Display Spotify as your status**. You must not be invisible.'
            : `🎧 **${user.displayName || user.username}** is not listening to Spotify right now, or does not show it in the status.`);
    }
    await message.channel.sendTyping().catch(() => {});
    return sendCard(message, drawSpotify(user.displayName || user.username, {
        name: song.details, artist: (song.state || '').replace(/; /g, ', '), album: song.assets?.largeText || '', playing: true,
        image: song.assets?.largeImageURL() || null, start: song.timestamps?.start?.getTime() || 0, end: song.timestamps?.end?.getTime() || 0
    }), SPOTIFY, 'From the Discord status · Spotify', 'Open in Spotify', song.syncId && `https://open.spotify.com/track/${encodeURIComponent(song.syncId)}`);
}

module.exports = {
    category: 'Social', drawNow, drawTop, drawSpotify,
    subCommands: {
        spotify: command('Show what someone is playing on Spotify', ['sp'], showSpotify),
        fm: command('Show what someone is listening to (ListenBrainz)', ['listenbrainz'], showNow),
        fmtop: command('Top artists, songs or albums: [artists|songs|albums] [week|month|year|all]', ['fmt'], showTop),
        fmset: command('Connect your ListenBrainz account', [], setName)
    }
};
