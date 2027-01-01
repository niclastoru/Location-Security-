const sharp = require('sharp');

const FONT = 'DejaVu Sans, sans-serif';
const GREEN = '#3ba55d';
const PINK = '#eb459e';
const PERIODS = [1, 7, 14, 30];

// ===================== DATEN =====================
const day = (ago = 0) => new Date(Date.now() - ago * 864e5).toISOString().split('T')[0];

// Supabase liefert max. 1000 Zeilen pro Abfrage
async function fetchRows(supabase, table, columns, guildId, days, userId) {
    const rows = [];
    for (let from = 0; ; from += 1000) {
        let query = supabase.from(table).select(columns).eq('guild_id', guildId).gte('date', day(days - 1));
        if (userId) query = query.eq('user_id', userId);
        const { data, error } = await query.order('date').order('user_id').order('channel_id').range(from, from + 999);
        if (error) throw new Error(error.message);
        rows.push(...data);
        if (data.length < 1000) return rows;
    }
}

const sum = (rows, field, days) =>
    rows.reduce((total, r) => (r.date >= day(days - 1) ? total + r[field] : total), 0);
const perDay = (rows, field, days) => Array.from({ length: days }, (_, i) =>
    rows.reduce((total, r) => (r.date === day(days - 1 - i) ? total + r[field] : total), 0));

function ranking(rows, key, field) {
    const totals = new Map();
    for (const r of rows) totals.set(r[key], (totals.get(r[key]) || 0) + r[field]);
    return [...totals].sort((a, b) => b[1] - a[1]);
}

const voiceText = s => (s ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : '0h');

// ===================== ZEICHNEN =====================
const clean = (value, max = 28) => {
    const s = String(value).replace(/[\p{Extended_Pictographic}\p{Cc}\uFE0F\u200D]/gu, '').trim() || 'Unknown';
    const chars = [...s];
    return (chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s)
        .replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
};

const text = (x, y, value, { size = 18, color = '#ffffff', bold = false, anchor = 'start' } = {}) =>
    `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" fill="${color}" font-weight="${bold ? 700 : 400}" text-anchor="${anchor}">${value}</text>`;
const rect = (x, y, w, h, color, radius = 14) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="${color}"/>`;

function panel(x, y, w, h, title, lines) {
    return rect(x, y, w, h, '#2b2d31') + text(x + 18, y + 32, title, { size: 19, bold: true }) +
        lines.map(([label, value], i) => {
            const top = y + 48 + i * 40;
            return rect(x + 12, top, w - 24, 34, '#1e1f22', 8) +
                text(x + 24, top + 23, label, { size: 15, color: '#b5bac1' }) +
                text(x + w - 24, top + 23, value, { size: 15, bold: true, anchor: 'end' });
        }).join('');
}

function chart(x, y, w, h, title, values, color, format) {
    const max = Math.max(...values, 1);
    const step = (w - 36) / values.length;
    const bars = values.map((v, i) => {
        const height = v ? Math.max((v / max) * (h - 80), 3) : 1;
        return rect(x + 18 + i * step, y + h - 30 - height, Math.max(step - 4, 3), height, color, 3);
    }).join('');
    return rect(x, y, w, h, '#2b2d31') + text(x + 18, y + 30, title, { size: 17, bold: true }) +
        text(x + w - 18, y + 30, `max ${format(max)}`, { size: 13, color: '#949ba4', anchor: 'end' }) + bars +
        text(x + 18, y + h - 10, day(values.length - 1), { size: 12, color: '#949ba4' }) +
        text(x + w - 18, y + h - 10, day(), { size: 12, color: '#949ba4', anchor: 'end' });
}

async function render(width, height, title, subtitle, body, iconUrl) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        ${rect(0, 0, width, height, '#111214', 24)}
        ${text(iconUrl ? 126 : 30, 56, title, { size: 30, bold: true })}
        ${text(iconUrl ? 126 : 30, 86, subtitle, { size: 16, color: '#949ba4' })}
        ${body}</svg>`;
    const layers = [];
    if (iconUrl) {
        try {
            const res = await fetch(iconUrl, { signal: AbortSignal.timeout(5000) });
            const circle = Buffer.from('<svg width="80" height="80"><circle cx="40" cy="40" r="40"/></svg>');
            const avatar = await sharp(Buffer.from(await res.arrayBuffer())).resize(80, 80)
                .composite([{ input: circle, blend: 'dest-in' }]).png().toBuffer();
            layers.push({ input: avatar, left: 30, top: 22 });
        } catch {
            // Karte ohne Bild anzeigen
        }
    }
    return sharp(Buffer.from(svg)).composite(layers).png().toBuffer();
}

function overviewCard({ title, subtitle, iconUrl, messages, voice, days, extraTitle, extra }) {
    const body =
        panel(30, 125, 300, 220, 'Messages', PERIODS.map(p => [`${p}d`, String(sum(messages, 'message_count', p))])) +
        panel(350, 125, 300, 220, 'Voice', PERIODS.map(p => [`${p}d`, voiceText(sum(voice, 'duration', p))])) +
        panel(670, 125, 300, 220, extraTitle, extra) +
        chart(30, 365, 460, 210, `Messages (${days}d)`, perDay(messages, 'message_count', days), GREEN, String) +
        chart(510, 365, 460, 210, `Voice (${days}d)`, perDay(voice, 'duration', days), PINK, voiceText);
    return render(1000, 600, title, subtitle, body, iconUrl);
}

async function leaderboardCard(guild, title, subtitle, entries, isVoice, highlightId) {
    const ids = entries.map(([, id]) => id);
    const members = ids.length ? await guild.members.fetch({ user: ids }).catch(() => null) : null;
    const max = Math.max(...entries.map(([, , value]) => value), 1);
    const body = entries.map(([place, id, value], i) => {
        const y = 115 + i * 48;
        return rect(30, y, 840, 40, id === highlightId ? '#404249' : '#2b2d31', 8) +
            rect(30, y + 36, (value / max) * 840, 4, isVoice ? PINK : GREEN, 2) +
            text(48, y + 26, `#${place}`, { bold: true }) +
            text(115, y + 26, clean(members?.get(id)?.displayName || 'Left the server')) +
            text(852, y + 26, isVoice ? voiceText(value) : `${value} messages`, { bold: true, anchor: 'end' });
    }).join('') || text(30, 140, 'No data yet.');
    return render(900, Math.max(180, 135 + entries.length * 48), title, subtitle, body);
}

// ===================== BEFEHLE =====================
const parseDays = args => Number(args.find(a => /^(1|7|14|30)d$/i.test(a))?.slice(0, -1)) || 14;
const isVoiceType = args => args.some(a => ['voice', 'vc'].includes(a.toLowerCase()));

async function sendImage(message, create) {
    await message.channel.sendTyping().catch(() => {});
    try {
        const image = await create();
        await message.reply({ files: [{ attachment: image, name: 'stats.png' }], allowedMentions: { repliedUser: false } });
    } catch (error) {
        console.error('Stats error:', error);
        await message.reply('❌ Could not create the stats image.').catch(() => {});
    }
}

async function serverCard(message, args, supabase) {
    const { guild } = message;
    const days = parseDays(args);
    const [messages, voice] = await Promise.all([
        fetchRows(supabase, 'message_stats', 'user_id, channel_id, message_count, date', guild.id, 30),
        fetchRows(supabase, 'voice_stats', 'user_id, channel_id, duration, date', guild.id, 30)
    ]);
    const online = guild.members.cache.filter(m => m.presence && m.presence.status !== 'offline').size;
    return overviewCard({
        title: clean(guild.name), subtitle: 'Server statistics', iconUrl: guild.iconURL({ extension: 'png', size: 128 }),
        messages, voice, days, extraTitle: 'Members',
        extra: [['Total', String(guild.memberCount)], ['Online', String(online)],
            ['Bots', String(guild.members.cache.filter(m => m.user.bot).size)], ['Boosts', String(guild.premiumSubscriptionCount || 0)]]
    });
}

async function userCard(message, args, client, supabase) {
    const { guild } = message;
    const id = args.map(a => a.match(/^(?:<@!?)?(\d{17,20})>?$/)?.[1]).find(Boolean) || message.author.id;
    const user = await client.users.fetch(id);
    const days = parseDays(args);
    const [messages, voice] = await Promise.all([
        fetchRows(supabase, 'message_stats', 'user_id, channel_id, message_count, date', guild.id, 30, id),
        fetchRows(supabase, 'voice_stats', 'user_id, channel_id, duration, date', guild.id, 30, id)
    ]);
    const inPeriod = r => r.date >= day(days - 1);
    const top = (rows, field, format) => {
        const [first] = ranking(rows.filter(inPeriod), 'channel_id', field);
        return first ? [clean(guild.channels.cache.get(first[0])?.name || 'deleted', 14), format(first[1])] : ['-', '-'];
    };
    const [textName, textValue] = top(messages, 'message_count', String);
    const [voiceName, voiceValue] = top(voice, 'duration', voiceText);
    return overviewCard({
        title: clean(user.username), subtitle: clean(guild.name, 50),
        iconUrl: user.displayAvatarURL({ extension: 'png', size: 128 }),
        messages, voice, days, extraTitle: `Top Channels (${days}d)`,
        extra: [[`# ${textName}`, textValue], [`VC ${voiceName}`, voiceValue]]
    });
}

async function board(message, args, supabase, limit, userId) {
    const isVoice = isVoiceType(args);
    const field = isVoice ? 'duration' : 'message_count';
    const days = parseDays(args);
    const rows = await fetchRows(supabase, isVoice ? 'voice_stats' : 'message_stats',
        `user_id, channel_id, ${field}, date`, message.guild.id, days);
    const all = ranking(rows, 'user_id', field).map(([id, value], i) => [i + 1, id, value]);
    const entries = all.slice(0, limit);
    // eigene Platzierung anhängen, falls nicht in der Liste
    const own = all.find(([, id]) => id === userId);
    if (own && own[0] > limit) entries.push(own);
    return leaderboardCard(message.guild, `${isVoice ? 'Voice' : 'Message'} Ranking`,
        `${clean(message.guild.name, 50)} • last ${days} days`, entries, isVoice, userId);
}

const command = (description, aliases, execute) => ({ aliases, description, category: 'Stats', execute });

const subCommands = {
    stats: command('Stats image: [@user|server] [1d|7d|14d|30d]', ['serverstats', 'statistics'],
        (message, args, { client, supabase }) => sendImage(message, () =>
            ['server', 'guild'].includes(args[0]?.toLowerCase()) || /serverstats/i.test(message.content.split(/ +/)[0])
                ? serverCard(message, args, supabase)
                : userCard(message, args, client, supabase))),

    rank: command('Your ranking: [voice] [@user]', ['levelstats', 'userstats', 'ranking'],
        (message, args, { supabase }) => sendImage(message, () =>
            board(message, args, supabase, 10, message.mentions.users.first()?.id || message.author.id))),

    top: command('Leaderboard: [voice] [amount]', ['leaderboard', 'topusers'],
        (message, args, { supabase }) => sendImage(message, () => {
            const amount = Number(args.find(a => /^\d{1,2}$/.test(a))) || 10;
            return board(message, args, supabase, Math.min(Math.max(amount, 1), 20));
        }))
};

// ===================== TRACKING (wird von index.js genutzt) =====================
async function trackMessage(message, supabase) {
    if (message.author.bot || !message.guild) return;
    const match = {
        guild_id: message.guild.id, user_id: message.author.id,
        channel_id: message.channel.id, date: day()
    };
    const { data } = await supabase.from('message_stats').select('message_count').match(match).maybeSingle();
    const { error } = data
        ? await supabase.from('message_stats').update({ message_count: data.message_count + 1 }).match(match)
        : await supabase.from('message_stats').insert({ ...match, message_count: 1 });
    if (error) console.error('Tracking error:', error.message);
    await supabase.from('channel_names').upsert({
        guild_id: message.guild.id, channel_id: message.channel.id, channel_name: message.channel.name
    });
}

const sessions = new Map();

async function trackVoiceStart(state) {
    if (!state.channelId || state.member?.user.bot) return;
    sessions.set(`${state.guild.id}:${state.id}`, { channelId: state.channelId, start: Date.now() });
}

// nach !deletemydata zählt die laufende Zeit im Voice neu
function restartVoice(userId, guildId) {
    for (const [key, session] of sessions) {
        if (key.endsWith(`:${userId}`) && (!guildId || key.startsWith(`${guildId}:`))) session.start = Date.now();
    }
}

async function trackVoiceEnd(state, supabase) {
    const key = `${state.guild.id}:${state.id}`;
    const session = sessions.get(key);
    sessions.delete(key);
    const duration = session ? Math.floor((Date.now() - session.start) / 1000) : 0;
    if (duration < 10) return;

    const match = { guild_id: state.guild.id, user_id: state.id, channel_id: session.channelId, date: day() };
    const { data } = await supabase.from('voice_stats').select('duration').match(match).maybeSingle();
    const { error } = data
        ? await supabase.from('voice_stats').update({ duration: data.duration + duration }).match(match)
        : await supabase.from('voice_stats').insert({ ...match, duration });
    if (error) console.error('Voice tracking error:', error.message);
}

module.exports = { category: 'Stats', subCommands, day, fetchRows, ranking, perDay, trackMessage, trackVoiceStart, trackVoiceEnd, restartVoice };
