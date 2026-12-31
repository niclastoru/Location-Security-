// Zahlen für die Webseite: Server-Statistik (stats.html) und eigenes Profil (profile.html)
const { db } = require('./db');
const { getAccount } = require('./economy');
const { day, fetchRows, ranking, perDay } = require('../models/stats');
const invites = require('../models/invites');

const DAYS = 30;
const TOP = 5;
const COLUMNS = { message_stats: 'message_count', voice_stats: 'duration' };
const load = (supabase, table, guildId, userId) =>
    fetchRows(supabase, table, `user_id, channel_id, ${COLUMNS[table]}, date`, guildId, DAYS, userId);
const dates = () => Array.from({ length: DAYS }, (_, i) => day(DAYS - 1 - i));

// Fehlt ein Teil (Tabelle nicht angelegt), bleibt der Rest sichtbar
const optional = (promise, fallback = null) => promise.catch(error => {
    console.error('Webseite Zahlen:', error.message);
    return fallback;
});

// ===================== SERVER =====================
const CACHE_MS = 5 * 60000;
const cache = new Map(); // guildId -> { until, data }
function serverNumbers(supabase, guild) {
    const cached = cache.get(guild.id);
    if (cached && cached.until > Date.now()) return cached.data;
    const data = collectServer(supabase, guild);
    cache.set(guild.id, { until: Date.now() + CACHE_MS, data });
    data.catch(() => cache.delete(guild.id));
    return data;
}

async function collectServer(supabase, guild) {
    const since = day(DAYS - 1);
    const [messages, voice, members, left] = await Promise.all([
        load(supabase, 'message_stats', guild.id), load(supabase, 'voice_stats', guild.id),
        guild.members.cache.size >= guild.memberCount ? guild.members.cache : guild.members.fetch(),
        // wer beigetreten und schon wieder weg ist
        optional(db(supabase.from('invite_joins').select('joined_at').eq('guild_id', guild.id).eq('has_left', true).gte('joined_at', since)), [])
    ]);
    const joinDays = [...members.values()].filter(m => !m.user.bot && m.joinedTimestamp).map(m => new Date(m.joinedTimestamp))
        .concat(left.map(r => new Date(r.joined_at))).map(d => ({ date: d.toISOString().slice(0, 10), count: 1 }));
    const top = (rows, key, field, days) => ranking(rows.filter(r => r.date >= day(days - 1)), key, field);
    return {
        dates: dates(), messages: perDay(messages, 'message_count', DAYS), voice: perDay(voice, 'duration', DAYS), joins: perDay(joinDays, 'count', DAYS),
        top: Object.fromEntries([7, DAYS].map(days => [days, {
            channels: top(messages, 'channel_id', 'message_count', days), voiceChannels: top(voice, 'channel_id', 'duration', days),
            members: top(messages, 'user_id', 'message_count', days), voiceMembers: top(voice, 'user_id', 'duration', days),
            active: new Set([...messages, ...voice].filter(r => r.date >= day(days - 1)).map(r => r.user_id)).size
        }])),
        bots: [...members.values()].filter(m => m.user.bot).length
    };
}

const canSee = (guild, member, id) => guild.channels.cache.get(id)?.permissionsFor(member)?.has('ViewChannel');

async function serverStats({ supabase, guild, member }) {
    const data = await serverNumbers(supabase, guild);
    // Channels, die man in Discord nicht sieht, tauchen auch hier nicht auf
    const channels = list => list.filter(([id]) => canSee(guild, member, id)).slice(0, TOP).map(([id, value]) => ({ name: guild.channels.cache.get(id).name, value }));
    const people = list => list.slice(0, TOP).map(([id, value]) => {
        const m = guild.members.cache.get(id);
        return { name: m?.displayName || 'Left the server', avatar: m?.displayAvatarURL({ size: 64 }) || null, value };
    });
    return {
        ...data, members: guild.memberCount, boosts: guild.premiumSubscriptionCount || 0,
        top: Object.fromEntries(Object.entries(data.top).map(([days, t]) => [days, {
            active: t.active, channels: channels(t.channels), voiceChannels: channels(t.voiceChannels), members: people(t.members), voiceMembers: people(t.voiceMembers)
        }]))
    };
}

// ===================== EIGENES PROFIL =====================
// Nur eigene Daten: member ist immer die eingeloggte Person
async function profile({ supabase, guild, member }) {
    const own = table => supabase.from(table).select('*').eq('guild_id', guild.id).eq('user_id', member.id).limit(1);
    const [[level] = [], account, messages, voice, rewards, [invited] = []] = await Promise.all([
        optional(db(own('user_levels')), []), optional(getAccount(supabase, guild.id, member.id)),
        optional(load(supabase, 'message_stats', guild.id, member.id), []), optional(load(supabase, 'voice_stats', guild.id, member.id), []),
        optional(db(supabase.from('level_roles').select('*').eq('guild_id', guild.id)), []), optional(invites.stats(supabase, guild.id, member.id), [])
    ]);
    const better = level && await optional(db(supabase.from('user_levels').select('user_id').eq('guild_id', guild.id).gt('total_xp', level.total_xp).limit(1000)), []);
    const now = level?.level || 1;
    const next = rewards.filter(r => r.level > now && guild.roles.cache.has(r.role_id)).sort((a, b) => a.level - b.level)[0];
    const top = (rows, field) => ranking(rows, 'channel_id', field).filter(([id]) => canSee(guild, member, id)).slice(0, 3)
        .map(([id, value]) => ({ name: guild.channels.cache.get(id).name, value }));
    return {
        server: { id: guild.id, name: guild.name, icon: guild.iconURL({ size: 128 }) },
        user: {
            name: member.displayName, avatar: member.displayAvatarURL({ size: 256 }), joined: member.joinedTimestamp, booster: Boolean(member.premiumSince),
            roles: [...member.roles.cache.values()].filter(r => r.id !== guild.id).sort((a, b) => b.position - a.position).slice(0, 12).map(r => ({ name: r.name, color: r.hexColor }))
        },
        level: {
            level: now, xp: level?.xp || 0, needed: now * 500, total: level?.total_xp || 0, rank: better && better.length < 1000 ? better.length + 1 : null,
            next: next ? { level: next.level, role: guild.roles.cache.get(next.role_id).name } : null
        },
        coins: { wallet: Number(account?.coins || 0), bank: Number(account?.bank || 0) },
        invites: invited?.total || 0,
        dates: dates(), messages: perDay(messages, 'message_count', DAYS), voice: perDay(voice, 'duration', DAYS),
        channels: top(messages, 'message_count'), voiceChannels: top(voice, 'duration')
    };
}

module.exports = { serverStats, profile };
