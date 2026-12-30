const {
    ContainerBuilder, TextDisplayBuilder, MessageFlags, AuditLogEvent, PermissionsBitField, Events
} = require('discord.js');
const { MODULES, PUNISHMENTS, getConfig, updateConfig } = require('../lib/antinuke-config');
const { REASON, snapshotChannel, snapshotRole, cleanUp, undo } = require('../lib/antinuke-undo');

// ===================== UI =====================
const THEME = { success: [0x57F287, '✅'], error: [0xED4245, '❌'], info: [0x5865F2, '🛡️'], warn: [0xFEE75C, '🚨'] };
const card = (type, title, body) => ({
    components: [new ContainerBuilder().setAccentColor(THEME[type][0]).addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## ${THEME[type][1]} ${title}\n${String(body).slice(0, 3800)}`))],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] }
});
const reply = (message, type, title, body) => message.reply(card(type, title, body));

// ===================== ÜBERWACHUNG =====================
// Audit-Log -> [Schutz, Art der Aktion (siehe lib/antinuke-undo.js)]
const WATCH = {
    [AuditLogEvent.ChannelCreate]: ['channel', 'channelcreate'],
    [AuditLogEvent.ChannelDelete]: ['channel', 'channeldelete'],
    [AuditLogEvent.RoleCreate]: ['role', 'rolecreate'],
    [AuditLogEvent.RoleDelete]: ['role', 'roledelete'],
    [AuditLogEvent.MemberBanAdd]: ['ban', 'ban'],
    [AuditLogEvent.MemberKick]: ['kick', 'kick'],
    [AuditLogEvent.MemberPrune]: ['kick', 'prune'],
    [AuditLogEvent.EmojiDelete]: ['emoji', 'emoji'],
    [AuditLogEvent.StickerDelete]: ['emoji', 'sticker'],
    [AuditLogEvent.WebhookCreate]: ['webhook', 'webhook'],
    [AuditLogEvent.BotAdd]: ['botadd', 'botadd'],
    [AuditLogEvent.RoleUpdate]: ['permissions', 'rolepermissions'],
    [AuditLogEvent.MemberRoleUpdate]: ['permissions', 'memberroles'],
    [AuditLogEvent.GuildUpdate]: ['vanity', 'vanity']
};
const DANGEROUS = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks',
    'ManageGuildExpressions', 'BanMembers', 'KickMembers', 'ModerateMembers'];
const WINDOW = 60000;

const actions = new Map(); // "Server:Nutzer" -> Aktionen der letzten Minute
const punished = new Map(); // "Server:Nutzer" (bei Warnungen ":Schutz") -> { until: bis wann keine neue Strafe, running }
const recentCommands = []; // Befehle, durch die der Bot selbst handelt

// Liefert die Aktion oder null, wenn der Eintrag harmlos ist
function readEntry(entry, guild, config) {
    const watch = WATCH[entry.action];
    if (!watch) return null;
    const [module, kind] = watch;
    const action = { module, kind, targetId: entry.targetId, amount: 1, at: Date.now() };

    if (kind === 'prune') action.amount = Number(entry.extra?.removed) || 1;
    if (kind === 'vanity' && !entry.changes.some(c => c.key === 'vanity_url_code')) return null;
    if (kind === 'memberroles') {
        action.roles = (entry.changes.find(c => c.key === '$add')?.new || []).map(r => r.id)
            .filter(id => config.watched.some(p => guild.roles.cache.get(id)?.permissions.has(p)));
        if (!action.roles.length) return null;
    }
    if (kind === 'rolepermissions') {
        const change = entry.changes.find(c => c.key === 'permissions');
        if (!change) return null;
        const before = new PermissionsBitField(BigInt(change.old ?? 0));
        const after = new PermissionsBitField(BigInt(change.new ?? 0));
        if (!config.watched.some(p => after.has(p, false) && !before.has(p))) return null;
        action.before = before;
    }
    return action;
}

// Welcher Mod hat den Befehl gegeben, den der Bot gerade ausgeführt hat? Jeder Befehl zählt einmal.
function commandAuthor(guild, action) {
    const now = Date.now();
    const index = recentCommands.findLastIndex(c => c.guildId === guild.id && c.module === action.module && now - c.at < WINDOW &&
        (!['ban', 'kick'].includes(c.module) || c.text.includes(action.targetId)));
    return index < 0 ? null : recentCommands.splice(index, 1)[0].userId;
}

const COMMANDS = {
    ban: 'ban', tempban: 'ban', softban: 'ban', hardban: 'ban', kick: 'kick', nuke: 'channel', cd: 'channel', catdelete: 'channel',
    rolecreate: 'role', roledelete: 'role'
};
// wird von index.js vor jedem Befehl aufgerufen
function noteCommand(message, command, args) {
    const name = Object.keys(COMMANDS).find(n => message.client.commands.get(n) === command);
    if (!name) return;
    noteAction(message.guild.id, message.author.id, COMMANDS[name], args.join(' '));
}
function noteAction(guildId, userId, module, text) {
    recentCommands.push({ guildId, userId, module, text, at: Date.now() });
    if (recentCommands.length > 500) recentCommands.shift();
}

async function punish(guild, userId, type, minutes) {
    if (type === 'warn') return { ok: true, text: 'Warning only, nobody was punished' };
    const member = await guild.members.fetch(userId).catch(() => null);
    // Rolle eines Bots lässt sich nicht entfernen, Timeouts wirken bei Bots nicht
    if (member?.user.bot && ['stripstaff', 'timeout'].includes(type)) type = 'kick';
    if (!member && type !== 'ban') return { ok: true, text: 'The user already left the server' };

    // Rechte zuerst entziehen, das stoppt den Angriff auch dann, wenn die Strafe scheitert
    let left = [];
    if (member) {
        const risky = member.roles.cache.filter(r => r.id !== guild.id && r.permissions.any(DANGEROUS));
        const removable = risky.filter(r => r.editable);
        const removed = removable.size ? await member.roles.remove(removable, REASON).then(() => true, () => false) : true;
        left = [...(removed ? risky.filter(r => !r.editable) : risky).values()];
    }
    try {
        if (type === 'stripstaff') {
            if (left.length) throw new Error(`I could not remove: ${left.map(String).join(' ')}`);
        } else if (type === 'kick') await member.kick(REASON);
        else if (type === 'timeout') await member.timeout(minutes * 60000, REASON);
        else await guild.members.ban(userId, { reason: REASON });
        return { ok: true, text: `Punishment: **${type}**` };
    } catch (error) {
        return { ok: false, text: `⚠️ Punishment **${type}** failed: ${error.message}` };
    }
}

async function alert(guild, config, title, body) {
    const payload = card('warn', title, body);
    await guild.channels.cache.get(config.log)?.send(payload).catch(() => {});
    const owner = await guild.fetchOwner().catch(() => null);
    await owner?.send(card('warn', title, `Server: **${guild.name}**\n${body}`)).catch(() => {}); // DMs können zu sein
}

async function check(entry, guild, supabase) {
    if (!WATCH[entry.action]) return;
    // eigene Gegenmaßnahmen; den Grund allein könnte auch ein Angreifer angeben
    if (entry.executorId === guild.client.user.id && entry.reason === REASON) return;
    const config = await getConfig(supabase, guild.id);
    if (!config.enabled) return;
    const action = readEntry(entry, guild, config);
    if (!action) return;
    const rule = config.modules[action.module];
    if (!rule.on) return;

    let userId = entry.executorId;
    if (userId === guild.client.user.id) {
        userId = config.commands ? commandAuthor(guild, action) : null;
        action.viaBot = true;
    }
    if (!userId || userId === guild.ownerId) return;
    const executor = await guild.members.fetch(userId).catch(() => null);
    if (config.trusted.some(t => t.id === userId || (t.role && executor?.roles.cache.has(t.id)))) return;

    // Ab hier ohne await bis zur Sperre, damit gleichzeitige Ereignisse nur eine Strafe auslösen
    const key = `${guild.id}:${userId}`;
    const now = Date.now();
    const recent = [...(actions.get(key) || []).filter(a => now - a.at < WINDOW), action];
    actions.set(key, recent);
    const same = recent.filter(a => a.module === action.module);
    const total = same.reduce((sum, a) => sum + a.amount, 0);
    // Nach einer Strafe wird alles Weitere sofort zurückgenommen. Eine Warnung zählt nicht als Strafe.
    const active = punished.get(key)?.until > now;
    if (total < rule.threshold && !active) return;
    const undoable = config.restore ? recent.filter(a => !a.viaBot && config.modules[a.module].do !== 'warn') : [];
    if (active) {
        await punished.get(key).running; // erst stoppen, dann aufräumen
        await undo(guild, undoable);
        return;
    }
    const lock = rule.do === 'warn' ? `${key}:${action.module}` : key;
    if (punished.get(lock)?.until > now) return;
    const running = punish(guild, userId, rule.do, config.timeout);
    const state = { until: now + WINDOW, running };
    punished.set(lock, state);

    const result = await running;
    if (!result.ok) state.until = Date.now() + 5000; // bald noch einmal versuchen
    const { done, failed } = await undo(guild, rule.do === 'warn' ? [] : undoable);
    await alert(guild, config, 'Anti-Nuke triggered', [
        `User: <@${userId}> (\`${userId}\`)`,
        `Protection: **${action.module}** (${total} in 60 seconds, threshold ${rule.threshold})`,
        result.text,
        done || failed ? `Undone: **${done}**${failed ? ` • not possible: **${failed}**` : ''}` : null
    ].filter(Boolean).join('\n'));
}

// wird einmal aus der index.js aufgerufen
function init(client, supabase) {
    client.on(Events.GuildAuditLogEntryCreate, (entry, guild) =>
        check(entry, guild, supabase).catch(error => console.error('Anti-Nuke:', error)));
    client.on(Events.ChannelDelete, snapshotChannel);
    client.on(Events.GuildRoleDelete, snapshotRole);
    // Einstellungen vorab laden, damit der erste Vorfall nicht auf die Datenbank wartet
    client.once(Events.ClientReady, async () => {
        for (const id of client.guilds.cache.keys()) {
            await getConfig(supabase, id).catch(error => console.error('Anti-Nuke:', error.message));
        }
    });
    setInterval(() => {
        const now = Date.now();
        cleanUp();
        for (const [key, list] of actions) if (list.every(a => now - a.at > WINDOW)) actions.delete(key);
        for (const [key, { until }] of punished) if (until < now) punished.delete(key);
    }, WINDOW).unref();
    console.log('🛡️ Anti-Nuke aktiv');
}

// ===================== BEFEHLE =====================
// who: 'all' = jeder Admin, 'admin' = Besitzer und Anti-Nuke-Admins, 'owner' = nur Besitzer
async function mayUse(message, who, supabase) {
    if (who === 'all' || message.author.id === message.guild.ownerId) return true;
    if (who === 'admin' && (await getConfig(supabase, message.guild.id)).admins.includes(message.author.id)) return true;
    await reply(message, 'error', 'Not Allowed', who === 'admin'
        ? 'Only the server owner and Anti-Nuke admins can change this.' : 'Only the server owner can change this.');
    return false;
}

async function change(message, supabase, edit) {
    try {
        const info = await updateConfig(supabase, message.guild.id, edit);
        return await reply(message, 'success', 'Anti-Nuke Saved', info);
    } catch (error) {
        console.error('Anti-Nuke speichern:', error.message);
        return reply(message, 'error', 'Not Saved', error.missingTable
            ? 'Please run `supabase/antinuke_config.sql` in Supabase first. Your old settings stay active.'
            : 'The database is not answering. Your old settings stay active.');
    }
}
const invalid = (message, usage) => reply(message, 'error', 'Invalid', `\`${usage}\``);
const number = (value, min, max) => (/^\d{1,5}$/.test(value || '') && value >= min && value <= max ? Number(value) : null);
const ON_OFF = new Map([['on', true], ['enable', true], ['off', false], ['disable', false]]);
const onOff = value => ON_OFF.get(value?.toLowerCase());
const describe = (name, m) => `${m.on ? '🟢' : '🔴'} **${name}** • ${m.threshold}x • ${m.do}`;

// "on --threshold 3 --do ban" oder kurz "on 3 ban". iPads machen aus -- gern einen langen Strich.
function parseRule(args) {
    const values = {};
    for (const raw of args.join(' ').split(/[\s=]+/)) {
        const word = raw.toLowerCase().replace(/^[-–—]+/, '');
        if (['threshold', 'do', ''].includes(word)) continue;
        if (onOff(word) !== undefined) values.on = onOff(word);
        else if (PUNISHMENTS.includes(word)) values.do = word;
        else if (number(word, 1, 50)) values.threshold = Number(word);
        else return null;
    }
    return Object.keys(values).length ? values : null;
}

function parseTarget(message, value) {
    const match = value?.match(/^(?:<@(!|&)?)?(\d{17,20})>?$/);
    return match && { id: match[2], role: match[1] === '&' || message.guild.roles.cache.has(match[2]) };
}
const mention = t => (t.role ? `<@&${t.id}>` : `<@${t.id}>`);

const ALIASES = {
    bot: 'botadd', bots: 'botadd', admin: 'permissions', permission: 'permissions', perms: 'permissions', bans: 'ban', kicks: 'kick',
    channels: 'channel', roles: 'role', emojis: 'emoji', webhooks: 'webhook',
    channelcreate: 'channel', channeldelete: 'channel', rolecreate: 'role', roledelete: 'role'
};
const moduleName = value => {
    const name = value?.toLowerCase();
    return Object.hasOwn(MODULES, name || '') ? name : Object.hasOwn(ALIASES, name || '') ? ALIASES[name] : null;
};

const setRule = (message, supabase, name, values) => change(message, supabase, config => {
    Object.assign(config.modules[name], values);
    return `${describe(name, config.modules[name])}${config.enabled ? '' : '\n⚠️ Anti-Nuke is off. Turn it on with `!antinuke on`.'}`;
});

const setAll = (message, supabase, enabled, punishment) => change(message, supabase, config => {
    if (enabled !== undefined) config.enabled = enabled;
    if (punishment) for (const m of Object.values(config.modules)) m.do = punishment;
    return `Status: **${config.enabled ? 'ON' : 'OFF'}**${punishment ? `\nPunishment for everything: **${punishment}**` : ''}`;
});

const toggle = (message, supabase, target, mode) => change(message, supabase, config => {
    const known = config.trusted.some(t => t.id === target.id);
    const add = mode ? mode === 'add' : !known;
    config.trusted = config.trusted.filter(t => t.id !== target.id);
    if (add) config.trusted.push(target);
    return `${mention(target)} ${add ? 'is now whitelisted. Anti-Nuke ignores everything they do.' : 'is no longer whitelisted.'}`;
});

const setLog = (message, supabase) => {
    const channel = message.mentions.channels.first();
    if (!channel?.isTextBased()) return invalid(message, '!antinuke log #channel');
    return change(message, supabase, config => { config.log = channel.id; return `Log channel: ${channel}`; });
};
const setTimeoutLength = (message, supabase, value) => {
    const minutes = number(value, 1, 40320);
    if (!minutes) return invalid(message, '!antinuke timeout <1-40320>');
    return change(message, supabase, config => { config.timeout = minutes; return `Timeout: **${minutes} minutes**`; });
};

async function showList(message, supabase) {
    const config = await getConfig(supabase, message.guild.id);
    return reply(message, 'info', 'Anti-Nuke Lists',
        `**Admins** (can change settings)\n${config.admins.map(id => `<@${id}>`).join('\n') || 'none'}\n\n` +
        `**Whitelist** (never punished)\n${config.trusted.map(mention).join('\n') || 'empty'}`);
}

async function showConfig(message, supabase) {
    const config = await getConfig(supabase, message.guild.id);
    const { me } = message.guild.members;
    const missing = ['ViewAuditLog', 'BanMembers', 'KickMembers', 'ModerateMembers', 'ManageRoles', 'ManageChannels', 'ManageWebhooks']
        .filter(p => !me.permissions.has(p));
    // Wer eine solche Rolle hat, den kann der Bot nicht stoppen
    const above = message.guild.roles.cache.filter(r => r.id !== me.roles.highest.id && r.permissions.any(DANGEROUS) &&
        r.comparePositionTo(me.roles.highest) > 0);
    return reply(message, 'info', `Anti-Nuke is ${config.enabled ? 'ON' : 'OFF'}`, [
        ...Object.keys(MODULES).map(name => describe(name, config.modules[name])),
        '',
        `Log: ${config.log ? `<#${config.log}>` : 'not set'} • Timeout: ${config.timeout} min`,
        `Undo damage: **${config.restore ? 'on' : 'off'}** • Count bot commands: **${config.commands ? 'on' : 'off'}**`,
        `Watched permissions: ${config.watched.join(', ') || 'none'}`,
        `Admins: ${config.admins.length} • Whitelist: ${config.trusted.length}`,
        '',
        missing.length ? `❌ I am missing: **${missing.join(', ')}**` : '✅ I have all permissions',
        above.size ? `⚠️ Move my role above these, or I cannot stop their members: ${[...above.values()].slice(0, 10).map(String).join(' ')}` : '✅ My role is high enough'
    ].join('\n'));
}

const HELP = [
    '`!antinuke on` / `off` • `!antinuke config`',
    '`!antinuke <type> on --threshold 3 --do ban`',
    'Short: `!antinuke ban on 3 kick`',
    '',
    ...Object.entries(MODULES).map(([name, [, text]]) => `**${name}** – ${text}`),
    '',
    '**Punishments:** ban, kick, stripstaff (removes staff roles), timeout, warn (only a message)',
    '',
    '`!antinuke whitelist @User/@Role` • `!antinuke admin @User` • `!antinuke list`',
    '`!antinuke permissions add|remove <Permission>`',
    '`!antinuke log #channel` • `!antinuke timeout <minutes>`',
    '`!antinuke punishment <type>` – same punishment for everything',
    '`!antinuke restore on|off` – undo damage',
    '`!antinuke commands on|off` – also count bans, kicks and so on made with my commands'
].join('\n');

function watchPermission(message, supabase, [mode, input]) {
    const name = Object.keys(PermissionsBitField.Flags).find(p => p.toLowerCase() === input?.toLowerCase());
    if (!name) return invalid(message, '!antinuke permissions add|remove <e.g. BanMembers>');
    return change(message, supabase, config => {
        config.watched = config.watched.filter(p => p !== name);
        if (mode === 'add') config.watched.push(name);
        return `Watched permissions: ${config.watched.join(', ') || 'none'}`;
    });
}

const SETTINGS = {
    log: (message, args, supabase) => setLog(message, supabase),
    timeout: (message, args, supabase) => setTimeoutLength(message, supabase, args[0]),
    punishment(message, args, supabase) {
        const type = args[0]?.toLowerCase();
        return PUNISHMENTS.includes(type) ? setAll(message, supabase, undefined, type)
            : invalid(message, `!antinuke punishment <${PUNISHMENTS.join('|')}>`);
    },
    whitelist(message, args, supabase) {
        const mode = ['add', 'remove'].includes(args[0]?.toLowerCase()) ? args[0].toLowerCase() : null;
        const target = parseTarget(message, args[mode ? 1 : 0]);
        return target ? toggle(message, supabase, target, mode) : invalid(message, '!antinuke whitelist @User/@Role');
    }
};
for (const [key, label] of [['restore', 'Undo damage'], ['commands', 'Count bot commands']]) {
    SETTINGS[key] = (message, args, supabase) => {
        const state = onOff(args[0]);
        if (state === undefined) return invalid(message, `!antinuke ${key} on|off`);
        return change(message, supabase, config => { config[key] = state; return `${label}: **${state ? 'on' : 'off'}**`; });
    };
}

async function toggleAdmin(message, args, supabase) {
    if (!await mayUse(message, 'owner', supabase)) return;
    const target = parseTarget(message, args[0]);
    const member = target && !target.role && await message.guild.members.fetch(target.id).catch(() => null);
    const listed = target && (await getConfig(supabase, message.guild.id)).admins.includes(target.id);
    // wer den Server verlassen hat, muss sich trotzdem entfernen lassen
    if (!target || (!listed && (!member || member.user.bot))) return invalid(message, '!antinuke admin @User');
    return change(message, supabase, config => {
        const remove = config.admins.includes(target.id);
        config.admins = config.admins.filter(id => id !== target.id);
        if (!remove) config.admins.push(target.id);
        return `<@${target.id}> ${remove ? 'is no longer' : 'is now'} an Anti-Nuke admin.` +
            (remove ? '' : '\n-# They can change settings and the whitelist, and also need the Administrator permission.');
    });
}

async function antinuke(message, args, { supabase }) {
    const [first, ...rest] = args;
    const action = first?.toLowerCase();
    if (!action || ['config', 'status', 'settings'].includes(action)) return showConfig(message, supabase);
    if (action === 'help') return reply(message, 'info', 'Anti-Nuke Commands', HELP);
    if (['list', 'admins'].includes(action) || (action === 'whitelist' && rest[0]?.toLowerCase() === 'list')) return showList(message, supabase);
    if (action === 'admin' && parseTarget(message, rest[0])) return toggleAdmin(message, rest, supabase);
    if (!await mayUse(message, 'admin', supabase)) return;

    if (onOff(action) !== undefined) {
        const punishment = rest[0]?.toLowerCase();
        if (punishment && !PUNISHMENTS.includes(punishment)) return invalid(message, `!antinuke on [${PUNISHMENTS.join('|')}]`);
        return setAll(message, supabase, onOff(action), punishment);
    }
    if (Object.hasOwn(SETTINGS, action)) return SETTINGS[action](message, rest, supabase);
    const name = moduleName(action);
    if (name === 'permissions' && ['add', 'remove'].includes(rest[0]?.toLowerCase())) {
        return watchPermission(message, supabase, [rest[0].toLowerCase(), rest[1]]);
    }
    if (!name) return reply(message, 'error', 'Unknown', 'See `!antinuke help`');
    const values = parseRule(rest);
    if (!values) return invalid(message, `!antinuke ${name} on --threshold 3 --do ${PUNISHMENTS.join('|')}`);
    return setRule(message, supabase, name, values);
}

const command = (aliases, description, who, execute) => ({
    aliases, description, category: 'Server', permissions: 'Administrator',
    async execute(message, args, context) {
        if (await mayUse(message, who, context.supabase)) return execute(message, args, context.supabase);
    }
});

const subCommands = {
    antinuke: {
        aliases: ['an'], description: 'Protect the server against nukes', category: 'Server', permissions: 'Administrator', execute: antinuke
    },

    // bisherige Einzelbefehle
    antinukelog: command(['anlog', 'antinuke-log'], 'Set Anti-Nuke log channel', 'admin', SETTINGS.log),
    antinukepunishment: command(['anpunish', 'antinuke-punish'], 'Set one punishment for everything', 'admin', SETTINGS.punishment),
    antinuketimeout: command(['antimeout', 'an-timeout'], 'Set timeout duration (minutes)', 'admin', SETTINGS.timeout),
    antinukeprotection: command(['anprotect', 'an-protection'], 'Toggle protections', 'admin', (message, args, supabase) => {
        const name = moduleName(args[0]);
        const state = onOff(args[1]);
        if (!name || state === undefined) return invalid(message, `!antinukeprotection <${Object.keys(MODULES).join('|')}> <on|off>`);
        return setRule(message, supabase, name, { on: state });
    }),
    antinukelimits: command(['anlimit', 'an-limits'], 'Set how many actions per minute trigger Anti-Nuke', 'admin', (message, args, supabase) => {
        const name = moduleName(args[0]);
        const threshold = number(args[1], 1, 50);
        if (!args[0]) return showConfig(message, supabase);
        if (!name || !threshold) return invalid(message, `!antinukelimits <${Object.keys(MODULES).join('|')}> <1-50>`);
        return setRule(message, supabase, name, { threshold });
    }),
    antinukewhitelist: command(['anwl'], 'Manage trusted users and roles', 'admin', (message, args, supabase) =>
        (!args[0] || args[0].toLowerCase() === 'list' ? showList(message, supabase) : SETTINGS.whitelist(message, args, supabase))),
    antinukestatus: command(['anstatus', 'an-status'], 'Show Anti-Nuke status', 'all', (message, args, supabase) => showConfig(message, supabase)),
    antinukehelp: command(['anhelp', 'an-help'], 'Show Anti-Nuke commands', 'all', message => reply(message, 'info', 'Anti-Nuke Commands', HELP))
};

module.exports = { category: 'Server', subCommands, init, noteCommand, noteAction };
