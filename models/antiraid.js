const { ContainerBuilder, TextDisplayBuilder, MessageFlags, Events } = require('discord.js');
const { read, createStore } = require('../lib/config-store');

// ===================== EINSTELLUNGEN =====================
// Tabelle: supabase/antiraid_config.sql
const DAY = 24 * 60 * 60000;
// Zahlen: [Feld, Vorgabe, kleinster, größter Wert]
const MODULES = {
    joins: { text: 'Many joins in a short time', on: true, do: 'kick', numbers: [['limit', 6, 2, 100], ['seconds', 10, 1, 3600]], show: r => `${r.limit} joins in ${r.seconds}s` },
    newaccounts: { text: 'Accounts younger than X days', on: false, do: 'kick', numbers: [['days', 3, 1, 365]], show: r => `younger than ${r.days} days` },
    avatar: { text: 'Accounts without a profile picture', on: false, do: 'kick', numbers: [], show: () => 'no profile picture' },
    spam: { text: 'Many messages in a short time', on: true, do: 'timeout', numbers: [['limit', 7, 3, 50], ['seconds', 5, 1, 60]], show: r => `${r.limit} messages in ${r.seconds}s` },
    mentions: { text: 'Many pings in one message', on: true, do: 'timeout', numbers: [['limit', 6, 2, 50]], show: r => `${r.limit} pings in one message` }
};
const PUNISHMENTS = ['kick', 'ban', 'timeout', 'warn'];
const PAUSE_MINUTES = 30;
const RAID_QUIET = 60000;

const defaults = () => ({
    enabled: false, log: null, timeout: 10, pause: true, trusted: [],
    modules: Object.fromEntries(Object.entries(MODULES).map(([name, m]) =>
        [name, { on: m.on, do: m.do, ...Object.fromEntries(m.numbers.map(([field, value]) => [field, value])) }]))
});

async function fromOldTables(supabase, guildId) {
    const old = await read(supabase.from('antiraid').select('enabled, join_limit, time_window').eq('guild_id', guildId).maybeSingle());
    const config = defaults();
    if (!old) return config;
    config.enabled = Boolean(old.enabled);
    // früher musste das Limit überschritten werden, jetzt reicht es, es zu erreichen
    config.modules.joins.limit = (old.join_limit || 5) + 1;
    config.modules.joins.seconds = old.time_window || 10;
    return config;
}
const { getConfig, updateConfig } = createStore({ name: 'Anti-Raid', table: 'antiraid_config', defaults, fromOldTables });

// ===================== UI =====================
const COLORS = { success: [0x57F287, '✅'], error: [0xED4245, '❌'], info: [0x5865F2, '🚧'], warn: [0xFEE75C, '🚨'] };
const card = (type, title, body) => ({
    components: [new ContainerBuilder().setAccentColor(COLORS[type][0]).addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## ${COLORS[type][1]} ${title}\n${String(body).slice(0, 3800)}`))],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] }
});
const reply = (message, type, title, body) => message.reply(card(type, title, body));
const log = (guild, config, title, body) =>
    guild.channels.cache.get(config.log)?.send(card('warn', title, body)).catch(() => {});

// ===================== STRAFEN =====================
async function punish(guild, userId, type, minutes, why) {
    const reason = `Anti-Raid: ${why}`;
    try {
        if (type === 'ban') await guild.members.ban(userId, { reason, deleteMessageSeconds: 3600 });
        else if (type === 'kick') await guild.members.kick(userId, reason);
        else if (type === 'timeout') await (await guild.members.fetch(userId)).timeout(minutes * 60000, reason);
        return true;
    } catch (error) {
        console.error(`Anti-Raid: ${type} fehlgeschlagen:`, error.message);
        return false;
    }
}

// Pausiert Einladungen und DMs unter Mitgliedern. Discord hebt das zur angegebenen Zeit selbst wieder auf.
async function pauseInvites(guild, minutes) {
    const until = minutes ? new Date(Date.now() + minutes * 60000) : null;
    return guild.setIncidentActions({ invitesDisabledUntil: until, dmsDisabledUntil: until });
}

// ===================== BEITRITTE =====================
const joins = new Map(); // guildId -> [{ id, at, handled }]
const raids = new Map(); // guildId -> { until, removed, failed }

const isTrusted = (config, userId, member) =>
    config.trusted.some(t => t.id === userId || (t.role && member?.roles.cache.has(t.id)));

async function startRaid(guild, config, rule) {
    // Der Raid gilt, bis eine Minute lang niemand mehr beigetreten ist
    const raid = { removed: 0, failed: 0, until: Date.now() + RAID_QUIET };
    raids.set(guild.id, raid);
    // Ende zuerst planen: Eine gescheiterte Meldung darf den Raid nicht offen lassen
    const finish = () => {
        const left = raid.until - Date.now();
        if (left > 0) return setTimeout(finish, left + 100).unref();
        raids.delete(guild.id);
        return log(guild, config, 'Raid is over', `Action **${rule.do}** for **${raid.removed}** users${raid.failed ? `, failed for **${raid.failed}**` : ''}.`);
    };
    finish();
    let paused = '';
    if (config.pause) {
        paused = await pauseInvites(guild, PAUSE_MINUTES).then(
            () => `\nInvites and DMs between members are paused for ${PAUSE_MINUTES} minutes. End it with \`!antiraid lockdown off\`.`,
            error => `\n⚠️ I could not pause invites: ${error.message}`);
    }
    const body = `More than usual joins: **${MODULES.joins.show(rule)}**\nAction for everyone in this wave: **${rule.do}**${paused}`;
    await log(guild, config, 'Raid detected', body);
    const owner = await guild.fetchOwner().catch(() => null);
    await owner?.send(card('warn', 'Raid detected', `Server: **${guild.name}**\n${body}`)).catch(() => {}); // DMs können zu sein
}

async function handleJoin(member, supabase) {
    if (member.user.bot) return; // Bots prüft Anti-Nuke
    const { guild } = member;
    const now = Date.now();
    // vor dem Datenbankzugriff eintragen, damit gleichzeitige Beitritte zählen
    const entry = { id: member.id, at: now };
    joins.set(guild.id, [...(joins.get(guild.id) || []).filter(j => now - j.at < 3600000), entry]);

    const config = await getConfig(supabase, guild.id);
    if (!config.enabled || isTrusted(config, member.id)) {
        entry.handled = true;
        return;
    }
    const { joins: rule, newaccounts, avatar } = config.modules;

    if (rule.on) {
        const wave = joins.get(guild.id).filter(j => now - j.at < rule.seconds * 1000);
        const running = raids.get(guild.id);
        if (running || wave.length >= rule.limit) {
            const targets = (running ? [entry] : wave).filter(j => !j.handled);
            for (const target of targets) target.handled = true;
            const started = running ? null : startRaid(guild, config, rule);
            const raid = raids.get(guild.id);
            raid.until = Date.now() + RAID_QUIET;
            const results = await Promise.all(targets.map(t => punish(guild, t.id, rule.do, config.timeout, 'raid')));
            raid.removed += results.filter(Boolean).length;
            raid.failed += results.filter(ok => !ok).length;
            await started;
            return;
        }
    }

    const age = now - member.user.createdTimestamp;
    const [name, single, hint] = newaccounts.on && age < newaccounts.days * DAY
        ? ['newaccounts', newaccounts, `Your account must be at least ${newaccounts.days} days old to join **${guild.name}**.`]
        : avatar.on && !member.user.avatar ? ['avatar', avatar, `You need a profile picture to join **${guild.name}**.`] : [];
    if (!single || entry.handled) return;
    entry.handled = true;
    // vor dem Kick, danach kann der Bot keine DM mehr schicken
    if (single.do !== 'warn') await member.send({ content: hint }).catch(() => {});
    const ok = await punish(guild, member.id, single.do, config.timeout, name);
    await log(guild, config, 'Suspicious account', `<@${member.id}> (\`${member.id}\`): ${MODULES[name].show(single)}\nAction: **${single.do}**${ok ? '' : ' ⚠️ failed'}`);
}

// ===================== NACHRICHTEN =====================
const recent = new Map(); // "Server:Nutzer" -> [{ id, channel, at }]
const punished = new Map(); // "Server:Nutzer" (bei Warnungen ":warn") -> bis wann keine neue Strafe

async function removeMessages(entries) {
    const byChannel = new Map();
    for (const e of entries.filter(x => !x.deleted)) {
        e.deleted = true;
        byChannel.set(e.channel, [...(byChannel.get(e.channel) || []), e.id]);
    }
    await Promise.all([...byChannel].map(([channel, ids]) => channel.bulkDelete(ids, true).catch(() => {})));
}

async function handleMessage(message, supabase) {
    const { guild, author, member } = message;
    if (!guild || !member || author.bot || message.webhookId) return;
    const config = await getConfig(supabase, guild.id);
    const { spam, mentions } = config.modules;
    if (!config.enabled || (!spam.on && !mentions.on)) return;
    if (author.id === guild.ownerId || member.permissions.has('ManageMessages') || isTrusted(config, author.id, member)) return;

    const key = `${guild.id}:${author.id}`;
    const now = Date.now();
    const entry = { id: message.id, channel: message.channel, at: message.createdTimestamp };
    const list = [...(recent.get(key) || []).filter(m => entry.at - m.at < 60000), entry];
    recent.set(key, list);

    const burst = list.filter(m => entry.at - m.at < spam.seconds * 1000);
    const pings = message.mentions.users.size + message.mentions.roles.size;
    const [name, rule, affected] = mentions.on && pings >= mentions.limit ? ['mentions', mentions, [entry]]
        : spam.on && burst.length >= spam.limit ? ['spam', spam, burst] : [];
    if (punished.get(key) > now) {
        await removeMessages([entry]); // kam noch durch, bevor die Strafe wirkte
        return;
    }
    if (!rule) return;
    // Eine Warnung ist keine Strafe: nur die Meldung nicht wiederholen
    const lock = rule.do === 'warn' ? `${key}:warn` : key;
    if (punished.get(lock) > now) return;
    punished.set(lock, now + 10000);

    // Strafe zuerst, dann aufräumen
    const ok = await punish(guild, author.id, rule.do, config.timeout, name);
    if (rule.do !== 'warn') await removeMessages(affected);
    await log(guild, config, name === 'spam' ? 'Spam stopped' : 'Mass ping stopped',
        `<@${author.id}> (\`${author.id}\`) in ${message.channel}: ${MODULES[name].show(rule)}\nAction: **${rule.do}**${ok ? '' : ' ⚠️ failed, is my role high enough?'}`);
}

function init(client, supabase) {
    const safe = run => (...args) => run(...args, supabase).catch(error => console.error('Anti-Raid:', error.message));
    client.on(Events.GuildMemberAdd, safe(handleJoin));
    client.on(Events.MessageCreate, safe(handleMessage));
    setInterval(() => {
        const now = Date.now();
        for (const [key, list] of recent) if (now - list.at(-1).at > 60000) recent.delete(key);
        for (const [key, until] of punished) if (until < now) punished.delete(key);
        for (const [key, list] of joins) if (now - list.at(-1).at > 3600000) joins.delete(key);
    }, 60000).unref();
}

// ===================== BEFEHLE =====================
const invalid = (message, usage) => reply(message, 'error', 'Invalid', `\`${usage}\``);
const ON_OFF = new Map([['on', true], ['enable', true], ['off', false], ['disable', false]]);
const onOff = value => ON_OFF.get(value?.toLowerCase());
const describe = (name, rule) => `${rule.on ? '🟢' : '🔴'} **${name}** • ${MODULES[name].show(rule)} • ${rule.do}`;
const usageOf = name => `!antiraid ${name} on${MODULES[name].numbers.map(([field]) => ` <${field}>`).join('')} <${PUNISHMENTS.join('|')}>`;

async function change(message, supabase, edit) {
    try {
        return await reply(message, 'success', 'Anti-Raid Saved', await updateConfig(supabase, message.guild.id, edit));
    } catch (error) {
        console.error('Anti-Raid speichern:', error.message);
        return reply(message, 'error', 'Not Saved', error.missingTable
            ? 'Please run `supabase/antiraid_config.sql` in Supabase first. Your old settings stay active.'
            : 'The database is not answering. Your old settings stay active.');
    }
}

// "on 6 10 kick": Zahlen in der Reihenfolge aus MODULES. Wörter wie --limit oder --do dürfen dabeistehen.
function parseRule(name, args) {
    const values = {};
    const numbers = [...MODULES[name].numbers];
    for (const raw of args.join(' ').split(/[\s=]+/)) {
        const word = raw.toLowerCase().replace(/^[-–—]+/, '');
        if (['', 'do', 'threshold', 'limit', 'seconds', 'days'].includes(word)) continue;
        if (onOff(word) !== undefined) values.on = onOff(word);
        else if (PUNISHMENTS.includes(word)) values.do = word;
        else {
            const [field, , min, max] = numbers.shift() || [];
            if (!field || !/^\d{1,4}$/.test(word) || word < min || word > max) return null;
            values[field] = Number(word);
        }
    }
    return Object.keys(values).length ? values : null;
}

async function showConfig(message, supabase) {
    const config = await getConfig(supabase, message.guild.id);
    const { me } = message.guild.members;
    const missing = ['KickMembers', 'BanMembers', 'ModerateMembers', 'ManageMessages', 'ManageGuild'].filter(p => !me.permissions.has(p));
    return reply(message, 'info', `Anti-Raid is ${config.enabled ? 'ON' : 'OFF'}`, [
        ...Object.keys(MODULES).map(name => describe(name, config.modules[name])),
        '',
        `Log: ${config.log ? `<#${config.log}>` : 'not set'} • Timeout: ${config.timeout} min`,
        `Pause invites during a raid: **${config.pause ? 'on' : 'off'}** • Whitelist: ${config.trusted.length}`,
        raids.has(message.guild.id) ? '🚨 **A raid is running right now**' : null,
        '',
        missing.length ? `❌ I am missing: **${missing.join(', ')}**` : '✅ I have all permissions',
        '-# See `!antiraid help`'
    ].filter(line => line !== null).join('\n'));
}

const HELP = [
    '`!antiraid on` / `off` • `!antiraid config`',
    '',
    ...Object.entries(MODULES).map(([name, m]) => `**${name}** – ${m.text}\n\`${usageOf(name)}\``),
    '',
    '**warn** only writes to the log channel.',
    '',
    '`!antiraid log #channel` • `!antiraid timeout <minutes>`',
    '`!antiraid whitelist @User/@Role/ID` • `!antiraid list`',
    '`!antiraid pause on|off` – pause invites automatically during a raid',
    '`!antiraid lockdown [minutes]` / `lockdown off` – pause invites now',
    '-# Members who can manage messages are never punished for spam or pings.'
].join('\n');

const SETTINGS = {
    log(message, args, supabase) {
        const channel = message.mentions.channels.first();
        if (!channel?.isTextBased()) return invalid(message, '!antiraid log #channel');
        return change(message, supabase, config => { config.log = channel.id; return `Log channel: ${channel}`; });
    },
    timeout(message, args, supabase) {
        const minutes = /^\d{1,5}$/.test(args[0] || '') ? Number(args[0]) : 0;
        if (minutes < 1 || minutes > 40320) return invalid(message, '!antiraid timeout <1-40320>');
        return change(message, supabase, config => { config.timeout = minutes; return `Timeout: **${minutes} minutes**`; });
    },
    pause(message, args, supabase) {
        const state = onOff(args[0]);
        if (state === undefined) return invalid(message, '!antiraid pause on|off');
        return change(message, supabase, config => { config.pause = state; return `Pause invites during a raid: **${state ? 'on' : 'off'}**`; });
    },
    whitelist(message, args, supabase) {
        const match = args[0]?.match(/^(?:<@(!|&)?)?(\d{17,20})>?$/);
        if (!match) return invalid(message, '!antiraid whitelist @User/@Role/ID');
        const target = { id: match[2], role: match[1] === '&' || message.guild.roles.cache.has(match[2]) };
        return change(message, supabase, config => {
            const known = config.trusted.some(t => t.id === target.id);
            config.trusted = config.trusted.filter(t => t.id !== target.id);
            if (!known) config.trusted.push(target);
            return `<@${target.role ? '&' : ''}${target.id}> ${known ? 'is no longer' : 'is now'} whitelisted.`;
        });
    },
    async list(message, args, supabase) {
        const { trusted } = await getConfig(supabase, message.guild.id);
        return reply(message, 'info', 'Anti-Raid Whitelist', trusted.map(t => `<@${t.role ? '&' : ''}${t.id}>`).join('\n') || 'Empty.');
    },
    async lockdown(message, args) {
        const off = onOff(args[0]) === false;
        const minutes = off ? 0 : args[0] && onOff(args[0]) === undefined ? Number(args[0]) : PAUSE_MINUTES;
        if (!off && (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) return invalid(message, '!antiraid lockdown [1-1440 minutes|off]');
        try {
            await pauseInvites(message.guild, minutes);
        } catch (error) {
            return reply(message, 'error', 'Lockdown', `I could not change it: ${error.message}\nI need **Manage Server**.`);
        }
        return reply(message, 'success', 'Lockdown', off ? 'Invites and DMs work again.'
            : `Nobody can join, and members cannot send each other DMs through this server until <t:${Math.floor(Date.now() / 1000) + minutes * 60}:t>.`);
    }
};

async function antiraid(message, args, { supabase }) {
    const [first, ...rest] = args;
    const action = first?.toLowerCase();
    if (!action || ['config', 'status', 'settings'].includes(action)) return showConfig(message, supabase);
    if (action === 'help') return reply(message, 'info', 'Anti-Raid Commands', HELP);
    if (Object.hasOwn(SETTINGS, action)) return SETTINGS[action](message, rest, supabase);

    if (onOff(action) !== undefined) {
        // "!antiraid on 5 10" stellt wie bisher auch gleich die Beitritte ein
        const values = rest.length ? parseRule('joins', rest) : {};
        if (!values) return invalid(message, '!antiraid on [joins] [seconds]');
        return change(message, supabase, config => {
            config.enabled = onOff(action);
            Object.assign(config.modules.joins, values);
            return `Status: **${config.enabled ? 'ON' : 'OFF'}**${config.enabled
                ? `\n${Object.keys(MODULES).map(name => describe(name, config.modules[name])).join('\n')}` : ''}`;
        });
    }
    if (!Object.hasOwn(MODULES, action)) return reply(message, 'error', 'Unknown', 'See `!antiraid help`');
    const values = parseRule(action, rest);
    if (!values) return invalid(message, usageOf(action));
    return change(message, supabase, config => {
        Object.assign(config.modules[action], values);
        return `${describe(action, config.modules[action])}${config.enabled ? '' : '\n⚠️ Anti-Raid is off. Turn it on with `!antiraid on`.'}`;
    });
}

const subCommands = {
    antiraid: {
        aliases: ['ar'], description: 'Protect the server against raids and spam', category: 'Server', permissions: 'Administrator', execute: antiraid
    }
};

module.exports = { category: 'Server', subCommands, init, handleJoin, handleMessage, getConfig, updateConfig, MODULES, PUNISHMENTS };
