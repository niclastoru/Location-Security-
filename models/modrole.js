// Mods bekommen Befehle vom Bot statt echter Discord-Rechte, mit Tageslimit
const { db } = require('../lib/db');
const { getConfig, change } = require('../lib/mod-config');
const { reply, usage, parseId } = require('./moderation');

// Bereich -> Befehle, die zählen, und Befehle, die nur etwas anzeigen
const AREAS = {
    ban: [['ban', 'tempban', 'softban', 'unban'], []],
    kick: [['kick'], []],
    mute: [['timeout', 'untimeout', 'imagemute', 'unimagemute', 'reactionmute', 'unreactionmute'], []],
    warn: [['warn'], ['history', 'case', 'cases']],
    jail: [['jail', 'unjail'], ['jail-list']],
    purge: [['purge'], []],
    nick: [['nickname', 'clearnick'], []]
};
const DEFAULT_LIMIT = 10;

// höchstes Limit aus allen Rollen des Mitglieds, 0 = nicht erlaubt
const limitOf = (config, member, area) =>
    Math.max(0, ...Object.entries(config.modroles).filter(([id]) => member.roles.cache.has(id)).map(([, areas]) => areas[area] || 0));

const hasArea = async (supabase, member, area) => limitOf(await getConfig(supabase, member.guild.id), member, area) > 0;

// Wird von index.js gefragt, wenn das echte Recht fehlt. Ergebnis: { ok } oder { ok: false, text }
async function mayUse(message, command, args, supabase) {
    const { commands } = message.client;
    for (const [area, [counted, free]] of Object.entries(AREAS)) {
        const isFree = free.some(name => commands.get(name) === command);
        if (!isFree && !counted.some(name => commands.get(name) === command)) continue;
        try {
            const limit = limitOf(await getConfig(supabase, message.guild.id), message.member, area);
            if (!limit) return { ok: false };
            // ein vertippter Befehl soll nichts vom Limit verbrauchen
            const complete = area === 'purge' ? args.length : parseId(args[0]);
            if (isFree || !complete) return { ok: true };
            const allowed = await db(supabase.rpc('use_mod_quota', {
                p_guild: message.guild.id, p_user: message.author.id, p_kind: area, p_limit: limit
            }));
            return allowed ? { ok: true } : { ok: false, text: `You reached your daily limit for **${area}** (${limit}). It resets at midnight UTC.` };
        } catch (error) {
            console.error('Modrole:', error.message);
            return { ok: false }; // im Zweifel nicht erlauben
        }
    }
    return { ok: false };
}

const show = areas => Object.entries(areas).map(([area, limit]) => `${area} (${limit}/day)`).join(', ');
const HELP = [
    '`!modrole @Role ban 5` – this role may ban 5 users per day with my commands',
    '`!modrole @Role ban off` • `!modrole remove @Role`',
    `**Areas:** ${Object.entries(AREAS).map(([area, [counted]]) => `${area} (${counted.map(c => `\`${c}\``).join(' ')})`).join(', ')}`,
    '-# Then remove the real Discord permissions from this role. If an account gets hacked, it can only do this much damage.'
].join('\n');

async function modrole(message, args, { supabase }) {
    const { guild } = message;
    const removing = args[0]?.toLowerCase() === 'remove';
    const roleId = args[removing ? 1 : 0]?.match(/^(?:<@&)?(\d{17,20})>?$/)?.[1];
    if (!roleId) {
        const { modroles } = await getConfig(supabase, guild.id);
        return reply(message, 'info', 'Mod Roles', `${Object.entries(modroles).map(([id, areas]) => `<@&${id}>: ${show(areas)}`).join('\n') || 'No roles yet.'}\n\n${HELP}`);
    }
    if (removing) return change(message, supabase, reply, 'Mod Roles', config => { delete config.modroles[roleId]; return `<@&${roleId}> has no bot permissions anymore.`; });
    const role = guild.roles.cache.get(roleId);
    const area = args[1]?.toLowerCase();
    const value = args[2]?.toLowerCase();
    const limit = value === 'off' ? 0 : value === undefined ? DEFAULT_LIMIT : /^\d{1,3}$/.test(value) ? Number(value) : NaN;
    if (!role || role.id === guild.id || !Object.hasOwn(AREAS, area || '') || Number.isNaN(limit)) return usage(message, `!modrole @Role <${Object.keys(AREAS).join('|')}> [1-999|off]`);
    if (message.author.id !== guild.ownerId && message.member.roles.highest.comparePositionTo(role) <= 0) return reply(message, 'error', 'Not Allowed', 'This role is not below yours.');
    const real = role.permissions.toArray().filter(p => ['Administrator', 'BanMembers', 'KickMembers', 'ModerateMembers', 'ManageMessages', 'ManageRoles', 'ManageGuild', 'ManageChannels'].includes(p));
    return change(message, supabase, reply, 'Mod Roles', config => {
        const areas = config.modroles[role.id] || {};
        if (limit) areas[area] = limit;
        else delete areas[area];
        if (Object.keys(areas).length) config.modroles[role.id] = areas;
        else delete config.modroles[role.id];
        return `${role}: ${show(areas) || 'no bot permissions'}${real.length ? `\n⚠️ This role still has real permissions, so the limit does not stop anyone: **${real.join(', ')}**. Remove them in the server settings.` : ''}`;
    });
}

const subCommands = {
    modrole: {
        aliases: ['modroles', 'botperms'], category: 'Admin', permissions: 'Administrator',
        description: 'Let a role use mod commands without real permissions', execute: modrole
    }
};

module.exports = { category: 'Admin', subCommands, mayUse, hasArea, AREAS };
