// Dashboard: Jeder Bereich beschreibt hier seine Felder. Die Webseite baut daraus das Formular von selbst,
// neue Bereiche und Felder müssen also nur hier eingetragen werden.
const { ChannelType } = require('discord.js');
const { db, saveRow } = require('./db');
const { canManageRole, isDangerousRole } = require('./permissions');

class SetupError extends Error {} // Text ist für den Nutzer gedacht

// ===================== CHANNELS & ROLLEN =====================
const KINDS = {
    text: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
    category: [ChannelType.GuildCategory],
    any: [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.GuildForum, ChannelType.GuildStageVoice, ChannelType.GuildCategory]
};
const EMOJI = /^(<a?:\w+:\d+>|\p{Extended_Pictographic}[\uFE0F\u200D\p{Extended_Pictographic}]*)$/u;
const ID = /^\d{17,20}$/;

function checkChannel({ guild, member }, field, id) {
    const channel = guild.channels.cache.get(id);
    if (!channel || !KINDS[field.kind || 'text'].includes(channel.type)) throw new SetupError(`${field.label}: this channel does not exist.`);
    if (field.send && !channel.permissionsFor(guild.members.me)?.has(['ViewChannel', 'SendMessages'])) throw new SetupError(`${field.label}: I cannot write in #${channel.name}. Please give me access first.`);
    // Team-Mitglieder lassen Akhi nur dort schreiben, wo sie es selbst dürfen
    if (field.send && !channel.permissionsFor(member)?.has(['ViewChannel', 'SendMessages'])) throw new SetupError(`${field.label}: you cannot write in #${channel.name} yourself.`);
    if (field.secret && channel.permissionsFor(guild.roles.everyone)?.has('ViewChannel')) throw new SetupError(`${field.label}: everyone can read #${channel.name}. Please choose a channel for your team only.`);
}
function checkRole({ guild, member, user, powerRoles }, field, id) {
    const role = guild.roles.cache.get(id);
    if (!role || role.id === guild.id) throw new SetupError(`${field.label}: this role does not exist.`);
    if (field.rank && user.id !== guild.ownerId && member.roles.highest.comparePositionTo(role) <= 0) throw new SetupError(`${field.label}: ${role.name} is not below your highest role.`);
    if (!field.give) return;
    if (!canManageRole({ guild, member, author: user }, role)) throw new SetupError(`${field.label}: ${role.name} is too high for me or you, or belongs to a bot.`);
    if (isDangerousRole(role)) throw new SetupError(`${field.label}: ${role.name} has moderator permissions and cannot be given out automatically.`);
    if (powerRoles.has(id)) throw new SetupError(`${field.label}: ${role.name} has dashboard access or mod commands and cannot be given out automatically.`);
}

// ===================== PRÜFEN =====================
// Wert aus dem Browser prüfen. old ist der gespeicherte Wert: Was schon eingestellt war, darf bleiben.
const listOf = (field, value) => {
    if (!Array.isArray(value)) throw new SetupError(`${field.label}: invalid value.`);
    if (value.length > (field.max || 25)) throw new SetupError(`${field.label}: at most ${field.max || 25} entries.`);
    return value;
};
const each = (field, value, old, check) => [...new Set(listOf(field, value).map(String))].map(id => {
    if (!old?.includes(id)) check(id);
    return id;
});

const CHECKS = {
    toggle: (ctx, field, value) => value === true,
    number(ctx, field, value) {
        const number = typeof value === 'number' ? value : value === '' || value === null || value === undefined ? NaN : Number(value);
        if (!Number.isInteger(number) || number < field.min || number > field.max) throw new SetupError(`${field.label}: please enter a number from ${field.min} to ${field.max}.`);
        return number;
    },
    text(ctx, field, value) {
        const text = String(value ?? '').trim();
        if (!text && field.required) throw new SetupError(`${field.label}: please enter something.`);
        if (text.length > field.max) throw new SetupError(`${field.label}: at most ${field.max} characters.`);
        if (text && field.pattern && !field.pattern.test(text)) throw new SetupError(`${field.label}: ${field.error || 'invalid value.'}`);
        return text;
    },
    select(ctx, field, value) {
        if (!field.options.some(o => o.value === value)) throw new SetupError(`${field.label}: please choose one of the options.`);
        return value;
    },
    multi: (ctx, field, value, old) => each(field, value, old, id => {
        if (!field.options.some(o => o.value === id)) throw new SetupError(`${field.label}: invalid value.`);
    }),
    channel(ctx, field, value, old) {
        if (!value) {
            if (field.required) throw new SetupError(`${field.label}: please choose a channel.`);
            return null;
        }
        if (value !== old) checkChannel(ctx, field, value);
        return String(value);
    },
    role(ctx, field, value, old) {
        if (!value) {
            if (field.required) throw new SetupError(`${field.label}: please choose a role.`);
            return null;
        }
        if (value !== old) checkRole(ctx, field, value);
        return String(value);
    },
    channels: (ctx, field, value, old) => each(field, value, old, id => checkChannel(ctx, field, id)),
    roles: (ctx, field, value, old) => each(field, value, old, id => checkRole(ctx, field, id)),
    users: (ctx, field, value, old) => each(field, value, old, id => {
        if (!ID.test(id)) throw new SetupError(`${field.label}: "${id.slice(0, 30)}" is not a user ID.`);
    }),
    words: (ctx, field, value) => [...new Set(listOf(field, value).map(w => String(w).trim().toLowerCase()).filter(Boolean))].map(word => {
        if (word.length > 60 || (field.pattern && !field.pattern.test(word))) throw new SetupError(`${field.label}: "${word.slice(0, 40)}" ${field.error || 'is not valid.'}`);
        return word;
    }),
    // feste Zeilen mit eigenen Feldern, z. B. die Schutzarten von Anti-Nuke
    rules: (ctx, field, value, old) => Object.fromEntries(field.rows.map(row =>
        [row.key, clean(ctx, row.fields, value?.[row.key] || {}, old?.[row.key], `${field.label} (${row.label})`)])),
    // beliebig viele Einträge
    list(ctx, field, value, old) {
        const rows = listOf(field, value).map((row, i) =>
            clean(ctx, field.fields, row || {}, old?.find(o => o[field.unique] === row?.[field.unique]), `${field.label} ${i + 1}`));
        const keys = rows.map(row => row[field.unique]);
        const twice = field.unique !== 'key' && keys.find((key, i) => keys.indexOf(key) !== i);
        if (twice !== undefined && twice !== false) throw new SetupError(`${field.label}: every ${field.fields.find(f => f.key === field.unique).label.toLowerCase()} can only be used once.`);
        return rows;
    }
};

function clean(ctx, fields, values, old, prefix) {
    const result = {};
    for (const field of fields) {
        if (!CHECKS[field.type]) continue; // nur Anzeige
        const named = prefix ? { ...field, label: `${prefix}, ${field.label}` } : field;
        result[field.key] = CHECKS[field.type](ctx, named, values[field.key], old?.[field.key]);
    }
    return result;
}

// ===================== HELFER FÜR DIE BEREICHE =====================
const F = (type, key, label, extra = {}) => ({ type, key, label, ...extra });
const option = (value, label = value) => ({ value, label });
const LOG = { send: true, secret: true };

// Tabelle an die neue Liste angleichen, ohne vorher alles zu löschen
async function syncRows({ supabase, guild }, table, key, rows) {
    const old = await db(supabase.from(table).select(key).eq('guild_id', guild.id));
    for (const row of rows) await saveRow(supabase, table, ['guild_id', key], { guild_id: guild.id, ...row });
    const gone = [...new Set(old.map(r => r[key]))].filter(value => !rows.some(r => String(r[key]) === String(value)));
    for (const value of gone) await db(supabase.from(table).delete().eq('guild_id', guild.id).eq(key, value));
}
const rowsOf = ({ supabase, guild }, table) => db(supabase.from(table).select('*').eq('guild_id', guild.id));
const oneOf = async (ctx, table) => (await rowsOf(ctx, table))[0];
const setRole = async (ctx, table, id) => {
    if (id) return saveRow(ctx.supabase, table, ['guild_id'], { guild_id: ctx.guild.id, role_id: id });
    return db(ctx.supabase.from(table).delete().eq('guild_id', ctx.guild.id));
};

const SECTIONS = {}; // wird von lib/dashboard-sections.js gefüllt
const section = (id, data) => { SECTIONS[id] = { id, fields: [], actions: [], on: () => null, ...data }; };

// ===================== FÜR DIE WEBSEITE =====================
const plain = field => ({
    ...field, pattern: undefined, error: undefined,
    ...(field.fields && { fields: field.fields.map(plain) }),
    ...(field.rows && { rows: field.rows.map(r => ({ ...r, fields: r.fields.map(plain) })) })
});
const fieldsOf = (s, ctx) => (typeof s.fields === 'function' ? s.fields(ctx) : s.fields);

function serverInfo(guild) {
    const kinds = new Map(Object.entries({ text: KINDS.text, category: KINDS.category }).flatMap(([kind, types]) => types.map(t => [t, kind])));
    const me = guild.members.me.permissions;
    return {
        id: guild.id, name: guild.name, icon: guild.iconURL({ size: 128 }), members: guild.memberCount,
        channels: guild.channels.cache.filter(c => !c.isThread()).sort((a, b) => a.rawPosition - b.rawPosition)
            .map(c => ({ id: c.id, name: c.name, kind: kinds.get(c.type) || 'other', parent: c.parent?.name || null })),
        roles: guild.roles.cache.filter(r => r.id !== guild.id).sort((a, b) => b.position - a.position)
            .map(r => ({ id: r.id, name: r.name, color: r.hexColor, managed: r.managed, canGive: r.editable && !isDangerousRole(r) })),
        missing: me.has('Administrator') ? [] : ['ManageRoles', 'ManageChannels', 'ManageGuild', 'BanMembers', 'KickMembers', 'ModerateMembers', 'ManageMessages', 'ViewAuditLog']
            .filter(p => !me.has(p)).map(p => p.replace(/([a-z])([A-Z])/g, '$1 $2'))
    };
}

const canOpen = (ctx, id) => !ctx.allowed || ctx.allowed.has(id);

async function overview(ctx) {
    const sections = await Promise.all(Object.values(SECTIONS).filter(s => canOpen(ctx, s.id)).map(async s => {
        const base = { id: s.id, title: s.title, icon: s.icon, group: s.group, about: s.about, page: s.page }; // page: eigene Seite statt Formular
        if (s.page) return { ...base, on: null };
        try {
            return { ...base, on: s.on(await s.load(ctx)) };
        } catch (error) {
            console.error(`Dashboard ${s.id}:`, error.message);
            return { ...base, on: null, broken: true };
        }
    }));
    return { server: serverInfo(ctx.guild), sections };
}

const find = (ctx, id) => {
    if (!Object.hasOwn(SECTIONS, id)) throw new SetupError('This page does not exist.');
    if (!canOpen(ctx, id)) throw new SetupError('Your role has no access to this page. Ask an administrator.');
    return SECTIONS[id];
};

async function listSections(ctx, id) {
    const s = find(ctx, id);
    return {
        id, title: s.title, icon: s.icon, about: s.about, hint: s.hint || null, locked: await s.guard?.(ctx) || null,
        fields: fieldsOf(s, ctx).map(plain), values: await s.load(ctx),
        actions: s.actions.map(({ run, fields = [], ...a }) => ({ ...a, fields: fields.map(plain) }))
    };
}

// Änderungen eines Servers laufen nacheinander, ein Doppelklick legt nichts zweimal an
const queues = new Map();
function inOrder(guildId, work) {
    const job = (queues.get(guildId) || Promise.resolve()).catch(() => {}).then(work);
    queues.set(guildId, job);
    job.catch(() => {}).then(() => { if (queues.get(guildId) === job) queues.delete(guildId); });
    return job;
}

async function changed(ctx, s, what) {
    const { sendLog } = require('../models/logs');
    await sendLog(ctx.guild, 'server', 0x5865F2, '🌐 Dashboard', `**By:** ${ctx.user} (${ctx.user.tag})\n**${s.title}:** ${what}`, { userId: ctx.user.id });
}

async function guarded(ctx, s, work) {
    const locked = await s.guard?.(ctx);
    if (locked) throw new SetupError(locked);
    return inOrder(ctx.guild.id, work);
}

function saveSection(ctx, id, body) {
    const s = find(ctx, id);
    if (!s.save) throw new SetupError('There is nothing to save here.');
    return guarded(ctx, s, async () => {
        const before = await s.load(ctx);
        const values = clean(ctx, fieldsOf(s, ctx), body.values || {}, before);
        const note = await s.save(ctx, values, before);
        await changed(ctx, s, 'settings saved').catch(() => {});
        return { ...await listSections(ctx, id), note: note || 'Saved.' };
    });
}

function runAction(ctx, id, name, body) {
    const s = find(ctx, id);
    const action = s.actions.find(a => a.id === name);
    if (!action) throw new SetupError('This button does not exist.');
    return guarded(ctx, s, async () => {
        const values = clean(ctx, action.fields || [], body.values || {});
        const note = await action.run(ctx, values);
        await changed(ctx, s, action.label).catch(() => {});
        return { ...await listSections(ctx, id), note: note || 'Done.' };
    });
}

module.exports = { SetupError, SECTIONS, section, F, option, LOG, EMOJI, syncRows, rowsOf, oneOf, setRole, overview, listSections, saveSection, runAction };
require('./dashboard-sections');
