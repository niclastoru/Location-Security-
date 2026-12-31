// Die Bereiche des Dashboards. load() liest, save() speichert, on() sagt, ob der Bereich eingeschaltet ist.
const { PermissionsBitField, ButtonStyle, ChannelType, MessageFlags } = require('discord.js');
const { SetupError, SECTIONS, section, F, option, LOG, EMOJI, syncRows, rowsOf, oneOf, setRole } = require('./dashboard');
const { db, saveRow } = require('./db');
const { ADMIN_ONLY } = require('./web-access');
const { serverStats } = require('./web-stats');
const mods = require('./mod-config');
const nuke = require('./antinuke-config');
const state = require('./state');
const { parseDuration, formatDuration } = require('./duration');
const raid = require('../models/antiraid');
const logs = require('../models/logs');
const img = require('../models/img');
const messages = require('../models/embed');
const tickets = require('../models/ticket');
const starboard = require('../models/starboard');
const counting = require('../models/counting');
const voicemaster = require('../models/voicemaster');
const { AREAS } = require('../models/modrole');
const { uniqueCommands } = require('../models/help');

const pick = (source, keys) => Object.fromEntries(keys.map(key => [key, source?.[key] ?? null]));
const mod = (ctx, edit) => mods.updateConfig(ctx.supabase, ctx.guild.id, edit);
const modConfig = ctx => mods.getConfig(ctx.supabase, ctx.guild.id);
const HEX = { max: 7, pattern: /^#[0-9a-f]{6}$/i, error: 'please use a color like #5865F2.', color: true };
const IMAGE = { max: 500, pattern: /^https:\/\/\S+$/, error: 'must start with https://', hint: 'Link to a picture (https://…)' };
const need = ({ guild }, permissions, text) => {
    if (!guild.members.me.permissions.has(permissions)) throw new SetupError(`I need ${text}.`);
};

// ===================== NACHRICHTEN BAUEN =====================
// Die Seite builder.html erzeugt dasselbe Format wie die Befehle embed und ce
const MESSAGE = [
    F('select', 'type', 'Type', { options: [option('embed', 'Embed'), option('ce', 'Container')] }),
    F('text', 'script', 'Message', { required: true, max: 15000, long: true })];
const TARGET = F('channel', 'channel', 'Channel', { required: true, send: true });

async function build(ctx, { type, script }) {
    try {
        return messages.BUILDERS[type](script, await messages.variables({ guild: ctx.guild, author: ctx.user, member: ctx.member }));
    } catch (error) {
        throw new SetupError(String(error.message).slice(0, 300));
    }
}
// Team-Mitglieder dürfen über Akhi nur dort schreiben, wo sie es selbst dürfen
function canWrite({ member }, channel) {
    if (!channel.permissionsFor(member)?.has(['ViewChannel', 'SendMessages'])) throw new SetupError(`You cannot write in #${channel.name} yourself.`);
}
// Fehler von Discord verständlich zurückgeben
const discord = work => work.catch(error => {
    if (error.code === 50013 || error.code === 50001) throw new SetupError('I am missing permissions in this channel. I need to see it, write in it and embed links.');
    if (error.code === 50035) throw new SetupError(`Discord did not accept the message. A text is too long or a link is wrong. (${String(error.message).replace(/\s+/g, ' ').slice(0, 200)})`);
    throw error;
});

section('builder', {
    group: 'General', icon: '🎨', title: 'Message builder', about: 'Build embeds and containers with a live preview and send them.', page: 'builder',
    load: async ctx => ({ welcome: (await messages.getScripts(ctx.supabase, ctx.guild.id)).map(r => ({ channel: r.channel_id, type: r.type, script: r.script })) }),
    actions: [
        {
            id: 'send', label: 'Message sent', fields: [...MESSAGE, TARGET, F('toggle', 'ping', 'Allow pings')],
            async run(ctx, v) {
                const channel = ctx.guild.channels.cache.get(v.channel);
                canWrite(ctx, channel);
                if (v.ping && !channel.permissionsFor(ctx.member)?.has('MentionEveryone')) throw new SetupError('You are not allowed to ping everyone in this channel. Please turn off pings.');
                const payload = await build(ctx, v);
                await discord(channel.send({ ...payload, allowedMentions: v.ping ? { parse: ['everyone', 'roles', 'users'] } : { parse: [] } }));
                return `Sent in #${channel.name}.`;
            }
        },
        {
            id: 'edit', label: 'Message changed', fields: [...MESSAGE, F('text', 'link', 'Message link', { required: true, max: 200 })],
            async run(ctx, v) {
                const [, guildId, channelId, messageId] = /\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})\/?$/.exec(v.link) || [];
                if (guildId !== ctx.guild.id) throw new SetupError('This is not a link to a message on this server. In Discord: long press on the message → Copy Message Link.');
                const channel = ctx.guild.channels.cache.get(channelId);
                const message = await channel?.messages?.fetch(messageId).catch(() => null);
                if (!message) throw new SetupError('I cannot find this message.');
                canWrite(ctx, channel);
                if (message.author.id !== ctx.client.user.id) throw new SetupError('I can only change my own messages.');
                // Knöpfe mit Funktion (Tickets, Verify, Giveaways …) würden sonst verschwinden
                if (JSON.stringify(message.components.map(c => c.toJSON())).includes('"custom_id"')) throw new SetupError('This message belongs to one of my functions, for example tickets. Please change it there.');
                if (v.type === 'embed' && message.flags.has(MessageFlags.IsComponentsV2)) throw new SetupError('This message is a container. Discord cannot turn it into an embed, please use the container builder.');
                const payload = await build(ctx, v);
                await discord(message.edit({ content: null, embeds: [], ...payload, ...(payload.content === undefined && { content: null }), allowedMentions: { parse: [] } }));
                return `Changed in #${channel.name}.`;
            }
        },
        {
            id: 'welcome', label: 'Welcome message saved', fields: [...MESSAGE, TARGET],
            async run(ctx, v) {
                canWrite(ctx, ctx.guild.channels.cache.get(v.channel));
                await build(ctx, v);
                await messages.saveScript(ctx.supabase, ctx.guild.id, v.channel, v.type, v.script);
                return 'New members will get this message now.';
            }
        },
        {
            id: 'welcomeoff', label: 'Welcome message removed', fields: [F('text', 'channel', 'Channel', { required: true, max: 20 })],
            async run(ctx, v) {
                await messages.deleteScript(ctx.supabase, ctx.guild.id, v.channel);
                return 'Welcome message removed.';
            }
        }]
});

// ===================== STATISTIK UND ZUGANG =====================
section('stats', {
    group: 'General', icon: '📈', title: 'Statistics', about: 'Messages, voice time, new members and your most active channels.', page: 'stats', load: serverStats
});

section('access', {
    group: 'General', icon: '🔑', title: 'Dashboard access', about: 'Let your team open parts of this dashboard without Administrator.',
    hint: 'Only administrators can change this page, Anti-Nuke and Mod roles.',
    fields: () => [F('list', 'roles', 'Roles', {
        unique: 'role', max: 15, fields: [F('role', 'role', 'Role', { required: true }),
            F('multi', 'sections', 'Can open', { max: 50, options: Object.values(SECTIONS).filter(s => !ADMIN_ONLY.includes(s.id)).map(s => option(s.id, `${s.icon} ${s.title}`)) })]
    })],
    on: v => v.roles.length > 0,
    load: async ctx => ({
        roles: Object.entries((await modConfig(ctx)).webRoles).filter(([id]) => ctx.guild.roles.cache.has(id))
            .map(([role, sections]) => ({ role, sections: sections.filter(id => Object.hasOwn(SECTIONS, id)) }))
    }),
    save: (ctx, v) => {
        if (v.roles.some(r => !r.sections.length)) throw new SetupError('Please choose at least one page for every role.');
        return mod(ctx, c => { c.webRoles = Object.fromEntries(v.roles.map(r => [r.role, r.sections])); });
    }
});

// ===================== ALLGEMEIN =====================
const LOCKED = ['enablecommand', 'disablecommand', 'help', 'setup'];
section('general', {
    group: 'General', icon: '⚙️', title: 'General', about: 'Prefix, language and commands you do not want.',
    fields: ({ client }) => [
        F('text', 'prefix', 'Prefix', { max: 5, required: true, pattern: /^\S+$/, error: 'no spaces, please.', hint: 'The sign in front of every command' }),
        F('select', 'language', 'Language', { options: [option('en', 'English'), option('de', 'Deutsch')], hint: 'Only some answers are translated so far' }),
        F('multi', 'disabled', 'Turned off commands', {
            max: 200, options: uniqueCommands(client).filter(c => c.category !== 'Developer' && !LOCKED.includes(c.name)).map(c => option(c.name)),
            hint: 'Nobody can use these on your server'
        })],
    async load({ client, guild }) {
        const off = client.disabledCommands.get(guild.id) || new Set();
        return {
            prefix: client.prefixes.get(guild.id) || '!', language: client.languages.get(guild.id) || 'de',
            disabled: uniqueCommands(client).filter(c => off.has(client.commands.get(c.name))).map(c => c.name)
        };
    },
    async save({ client, guild, supabase }, v, before) {
        if (v.prefix !== before.prefix) {
            await saveRow(supabase, 'custom_prefixes', ['guild_id'], { guild_id: guild.id, prefix: v.prefix });
            client.prefixes.set(guild.id, v.prefix);
        }
        if (v.language !== before.language) {
            await saveRow(supabase, 'server_languages', ['guild_id'], { guild_id: guild.id, language: v.language });
            client.languages.set(guild.id, v.language);
        }
        const set = client.disabledCommands.get(guild.id) || new Set();
        client.disabledCommands.set(guild.id, set);
        const all = uniqueCommands(client);
        const change = async (name, off) => {
            const command = client.commands.get(name);
            const { aliases = [] } = all.find(c => c.name === name) || {};
            await state.saveDisabled(supabase, guild.id, [name, ...aliases], off);
            if (off) set.add(command);
            else set.delete(command);
        };
        for (const name of v.disabled.filter(n => !before.disabled.includes(n))) await change(name, true);
        for (const name of before.disabled.filter(n => !v.disabled.includes(n))) await change(name, false);
    }
});

const LOG_TYPES = { all: 'Everything', message: 'Messages', member: 'Members', voice: 'Voice', moderation: 'Moderation', server: 'Server changes' };
section('logs', {
    group: 'General', icon: '📋', title: 'Logs', about: 'Writes down deleted messages, joins, bans and more.',
    hint: 'One channel for everything is enough. The others are only for people who want to split the logs.',
    fields: Object.entries(LOG_TYPES).map(([key, label]) => F('channel', key, label, LOG)),
    on: v => Object.values(v).some(Boolean),
    load: async ({ guild }) => pick(logs.getLogs(guild.id), Object.keys(LOG_TYPES)),
    async save({ guild, supabase }, v, before) {
        for (const type of Object.keys(LOG_TYPES)) if (v[type] !== before[type]) await logs.setChannel(supabase, guild.id, type, v[type]);
    },
    actions: [{
        id: 'create', label: 'Create a private log channel', about: 'Only administrators can see it. You can add your team later.',
        async run(ctx) {
            need(ctx, ['ManageChannels', 'ManageRoles'], 'Manage Channels and Manage Roles');
            const channel = await ctx.guild.channels.create({
                name: 'bot-logs', reason: 'Dashboard', permissionOverwrites: [
                    { id: ctx.guild.id, deny: ['ViewChannel'] }, { id: ctx.guild.members.me.id, allow: ['ViewChannel', 'SendMessages'] }]
            });
            await logs.setChannel(ctx.supabase, ctx.guild.id, 'all', channel.id);
            return `Created #${channel.name}.`;
        }
    }]
});

// ===================== SCHUTZ =====================
const trustedFields = [F('roles', 'trustedRoles', 'Trusted roles', { hint: 'Never punished' }), F('users', 'trustedUsers', 'Trusted people', { max: 50, hint: 'User IDs. Never punished' })];
const splitTrusted = list => ({ trustedRoles: list.filter(t => t.role).map(t => t.id), trustedUsers: list.filter(t => !t.role).map(t => t.id) });
const joinTrusted = v => [...v.trustedRoles.map(id => ({ id, role: true })), ...v.trustedUsers.map(id => ({ id, role: false }))];
const PUNISH_LABELS = { ban: 'Ban', kick: 'Kick', stripstaff: 'Take staff roles', timeout: 'Timeout', warn: 'Only tell me' };
const punishments = list => list.map(p => option(p, PUNISH_LABELS[p]));
const words = name => name.replace(/([a-z])([A-Z])/g, '$1 $2');
const WATCHED = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks', 'BanMembers', 'KickMembers', 'ModerateMembers', 'ManageMessages', 'MentionEveryone'];

section('antinuke', {
    group: 'Protection', icon: '🛡️', title: 'Anti-Nuke', about: 'Stops people with permissions who suddenly ban everyone or delete channels.',
    hint: 'Move the role of Akhi to the top of your role list. Otherwise it cannot stop everyone.',
    async guard({ supabase, guild, user }) {
        if (user.id === guild.ownerId || (await nuke.getConfig(supabase, guild.id)).admins.includes(user.id)) return null;
        return 'Only the server owner and Anti-Nuke admins can change this.';
    },
    fields: ({ guild, user }) => [
        F('toggle', 'enabled', 'Anti-Nuke'), F('channel', 'log', 'Alert channel', LOG),
        F('rules', 'modules', 'What to stop', {
            rows: Object.entries(nuke.MODULES).map(([key, [, label]]) => ({
                key, label, fields: [F('toggle', 'on', 'On'), F('number', 'threshold', 'Actions in 60 s', { min: 1, max: 50 }), F('select', 'do', 'Punishment', { options: punishments(nuke.PUNISHMENTS) })]
            }))
        }),
        F('number', 'timeout', 'Timeout length (minutes)', { min: 1, max: 40320 }), F('toggle', 'restore', 'Undo the damage', { hint: 'Restores deleted channels and roles' }),
        F('toggle', 'commands', 'Also count actions made with bot commands'),
        F('multi', 'watched', 'Dangerous permissions', { options: [...new Set([...WATCHED, ...Object.keys(PermissionsBitField.Flags)])].map(p => option(p, words(p))), max: 60, hint: 'Giving one of these to somebody counts' }),
        ...trustedFields,
        ...(user.id === guild.ownerId ? [F('users', 'admins', 'Anti-Nuke admins', { max: 20, hint: 'User IDs. They can change this page too. Only you see this field.' })] : [])],
    on: v => v.enabled,
    async load({ supabase, guild }) {
        const c = await nuke.getConfig(supabase, guild.id);
        return { ...pick(c, ['enabled', 'log', 'modules', 'timeout', 'restore', 'commands', 'watched', 'admins']), ...splitTrusted(c.trusted) };
    },
    save: ({ supabase, guild }, v) => nuke.updateConfig(supabase, guild.id, c => {
        const { trustedRoles, trustedUsers, modules, ...rest } = v;
        Object.assign(c, rest, { trusted: joinTrusted({ trustedRoles, trustedUsers }) });
        for (const [key, rule] of Object.entries(modules)) Object.assign(c.modules[key], rule);
    })
});

const RAID_LABELS = { limit: 'Limit', seconds: 'Seconds', days: 'Days' };
section('antiraid', {
    group: 'Protection', icon: '🚧', title: 'Anti-Raid', about: 'Stops many joins at once, spam and mass pings.',
    fields: [
        F('toggle', 'enabled', 'Anti-Raid'), F('channel', 'log', 'Alert channel', LOG),
        F('rules', 'modules', 'What to stop', {
            rows: Object.entries(raid.MODULES).map(([key, m]) => ({
                key, label: m.text, fields: [F('toggle', 'on', 'On'), ...m.numbers.map(([field, , min, max]) => F('number', field, RAID_LABELS[field], { min, max })),
                    F('select', 'do', 'Punishment', { options: punishments(raid.PUNISHMENTS) })]
            }))
        }),
        F('number', 'timeout', 'Timeout length (minutes)', { min: 1, max: 40320 }), F('toggle', 'pause', 'Pause invites during a raid'), ...trustedFields],
    on: v => v.enabled,
    async load({ supabase, guild }) {
        const c = await raid.getConfig(supabase, guild.id);
        return { ...pick(c, ['enabled', 'log', 'modules', 'timeout', 'pause']), ...splitTrusted(c.trusted) };
    },
    save: ({ supabase, guild }, v) => raid.updateConfig(supabase, guild.id, c => {
        Object.assign(c, pick(v, ['enabled', 'log', 'timeout', 'pause']), { trusted: joinTrusted(v) });
        for (const [key, rule] of Object.entries(v.modules)) Object.assign(c.modules[key], rule);
    })
});

section('automod', {
    group: 'Protection', icon: '🧹', title: 'AutoMod', about: 'Deletes messages with invites, links, CAPS, too many emojis or bad words.',
    hint: 'Members who can manage messages are always ignored.',
    fields: [
        F('rules', 'modules', 'What to delete', {
            rows: [
                { key: 'invites', label: 'Invites to other servers', fields: [F('toggle', 'on', 'On')] },
                { key: 'links', label: 'Links', fields: [F('toggle', 'on', 'On'), F('words', 'allow', 'Allowed websites', { max: 50, pattern: /^[a-z0-9-]+(\.[a-z0-9-]+)+$/, error: 'is not a website like youtube.com.' })] },
                { key: 'caps', label: 'CAPS LOCK', fields: [F('toggle', 'on', 'On'), F('number', 'percent', 'Capital letters in %', { min: 30, max: 100 })] },
                { key: 'emojis', label: 'Too many emojis', fields: [F('toggle', 'on', 'On'), F('number', 'limit', 'Allowed emojis', { min: 1, max: 100 })] }]
        }),
        F('select', 'automodAction', 'What happens', { options: [option('delete', 'Only delete'), option('warn', 'Delete and warn')] }),
        F('words', 'words', 'Forbidden words', { max: 200, hint: 'Single words only', pattern: /^[\p{L}\p{N}]+$/u, error: 'must be a single word.' }),
        F('channels', 'ignoreChannels', 'Ignored channels', { kind: 'any' }), F('roles', 'ignoreRoles', 'Ignored roles'), F('channel', 'automodLog', 'Log channel', LOG)],
    on: v => Object.values(v.modules).some(m => m.on) || v.words.length > 0,
    async load(ctx) {
        const c = await modConfig(ctx);
        const isRole = id => ctx.guild.roles.cache.has(id);
        return {
            ...pick(c, ['modules', 'automodAction', 'automodLog']), words: (await rowsOf(ctx, 'wordfilter')).map(r => r.word),
            ignoreRoles: c.automodIgnore.filter(isRole), ignoreChannels: c.automodIgnore.filter(id => ctx.guild.channels.cache.has(id))
        };
    },
    async save(ctx, v) {
        await mod(ctx, c => {
            Object.assign(c, pick(v, ['automodAction', 'automodLog']), { automodIgnore: [...v.ignoreChannels, ...v.ignoreRoles] });
            for (const [key, rule] of Object.entries(v.modules)) Object.assign(c.modules[key], rule);
        });
        await syncRows(ctx, 'wordfilter', 'word', v.words.map(word => ({ word })));
        ctx.client.wordfilters.delete(ctx.guild.id);
    }
});

section('warnings', {
    group: 'Protection', icon: '⚖️', title: 'Warnings', about: 'Punishes automatically when someone collects warnings.',
    fields: [F('list', 'steps', 'Punishments', {
        unique: 'count', max: 15, add: { count: 3, action: 'timeout', time: '1h' }, fields: [
            F('number', 'count', 'Warnings', { min: 1, max: 50 }), F('select', 'action', 'Punishment', { options: punishments(['timeout', 'kick', 'ban']) }),
            F('text', 'time', 'How long', { max: 6, hint: '30m, 1h, 7d. Empty = ban forever' })]
    })],
    on: v => v.steps.length > 0,
    load: async ctx => ({ steps: (await modConfig(ctx)).warnSteps.map(s => ({ count: s.count, action: s.action, time: s.ms ? formatDuration(s.ms) : '' })) }),
    save(ctx, v) {
        const steps = v.steps.map(({ count, action, time }) => {
            const ms = action === 'kick' || !time ? null : parseDuration(time, action === 'timeout' ? 28 * 864e5 : undefined);
            if (action !== 'kick' && (time || action === 'timeout') && !ms) throw new SetupError(`${count} warnings: please enter a time like 30m, 1h or 7d${action === 'timeout' ? ' (at most 28d)' : ''}.`);
            return { count, action, ms };
        }).sort((a, b) => a.count - b.count);
        return mod(ctx, c => { c.warnSteps = steps; });
    }
});

section('modroles', {
    group: 'Protection', icon: '👮', title: 'Mod roles', about: 'Your team can use mod commands without real Discord permissions, with a daily limit.',
    hint: 'Take the real permissions away from these roles in Discord. If an account gets hacked, it can only do this much damage.',
    fields: [F('list', 'roles', 'Roles', {
        unique: 'role', max: 20, fields: [F('role', 'role', 'Role', { required: true, rank: true }),
            ...Object.keys(AREAS).map(area => F('number', area, `${area[0].toUpperCase()}${area.slice(1)} per day`, { min: 0, max: 999 }))]
    })],
    on: v => v.roles.length > 0,
    load: async ctx => ({
        roles: Object.entries((await modConfig(ctx)).modroles).filter(([id]) => ctx.guild.roles.cache.has(id))
            .map(([role, areas]) => ({ role, ...Object.fromEntries(Object.keys(AREAS).map(a => [a, areas[a] || 0])) }))
    }),
    save: (ctx, v) => mod(ctx, c => {
        c.modroles = Object.fromEntries(v.roles.map(({ role, ...areas }) => [role, Object.fromEntries(Object.entries(areas).filter(([, limit]) => limit))])
            .filter(([, areas]) => Object.keys(areas).length));
    })
});

section('jail', {
    group: 'Protection', icon: '🔒', title: 'Jail', about: 'Locks a member away so they only see one channel.',
    fields: [F('role', 'jail_role', 'Jail role'), F('channel', 'jail_channel', 'Jail channel', { send: true }),
        F('text', 'jail_message', 'Message', { max: 1000, long: true, hint: '{user} {server} {reason}' })],
    on: v => Boolean(v.jail_role),
    load: async ctx => ({ jail_message: '', ...pick(await oneOf(ctx, 'jail_settings'), ['jail_role', 'jail_channel', 'jail_message']) }),
    save: (ctx, v) => saveRow(ctx.supabase, 'jail_settings', ['guild_id'], { guild_id: ctx.guild.id, ...v, jail_message: v.jail_message || null })
});

// ===================== MITGLIEDER =====================
section('welcome', {
    group: 'Members', icon: '👋', title: 'Welcome', about: 'Greets new members and gives them a role.',
    fields: [
        F('list', 'messages', 'Welcome messages', {
            unique: 'channel_id', max: 5, add: { message: 'Hey {user.mention}, nice to have you here! You are member number {membercount}.', embed_color: '#5865F2' }, fields: [
                F('channel', 'channel_id', 'Channel', { required: true, send: true }),
                F('text', 'message', 'Text', { required: true, max: 1500, long: true, hint: '{user.mention} {user} {server} {membercount}' }),
                F('text', 'embed_color', 'Color', HEX), F('text', 'image_url', 'Picture', IMAGE)]
        }),
        F('role', 'autorole', 'Role for new members', { give: true }), F('role', 'vanity', 'Role for people who join with your vanity link', { give: true })],
    on: v => v.messages.length > 0 || Boolean(v.autorole),
    async load(ctx) {
        const [messages, auto, vanity] = await Promise.all([rowsOf(ctx, 'welcome_messages'), oneOf(ctx, 'autorole'), oneOf(ctx, 'vanity_role')]);
        return {
            messages: messages.map(m => ({ channel_id: m.channel_id, message: m.message || '', embed_color: m.embed_color || '#5865F2', image_url: m.image_url || '' })),
            autorole: auto?.role_id || null, vanity: vanity?.role_id || null
        };
    },
    async save(ctx, v, before) {
        // im selben Channel nicht zusätzlich die Begrüßung aus dem Message Builder senden
        for (const m of v.messages.filter(x => !before.messages.some(b => b.channel_id === x.channel_id))) await messages.deleteScript(ctx.supabase, ctx.guild.id, m.channel_id);
        await syncRows(ctx, 'welcome_messages', 'channel_id', v.messages.map(m => ({ ...m, embed_color: m.embed_color || '#5865F2', image_url: m.image_url || null, send_as_embed: true })));
        if (v.autorole !== before.autorole) await setRole(ctx, 'autorole', v.autorole);
        if (v.vanity !== before.vanity) await setRole(ctx, 'vanity_role', v.vanity);
    }
});

section('verify', {
    group: 'Members', icon: '🔐', title: 'Verification', about: 'New members press a button and pass a short check to get a role.',
    hint: 'Hide your other channels from @everyone and show them only to the role you choose here.',
    load: async () => ({}), save: async () => {},
    actions: [{
        id: 'send', label: 'Send the button', fields: [F('role', 'role', 'Role after the check', { required: true, give: true }), F('channel', 'channel', 'Channel', { required: true, send: true })],
        async run({ guild }, v) {
            await require('../models/verify').sendPanel(guild.channels.cache.get(v.channel), guild.roles.cache.get(v.role));
            return 'The button was sent.';
        }
    }]
});

section('invites', {
    group: 'Members', icon: '📥', title: 'Invites', about: 'Counts who invited whom and gives rewards.',
    hint: 'Rewards are given after the invited person stayed for one day. Akhi needs Manage Server to see invites.',
    fields: [
        F('channel', 'channel', 'Announce every join in', { send: true }), F('number', 'coins', 'Coins per invite', { min: 0, max: 999999 }),
        F('number', 'minAge', 'Accounts must be this many days old', { min: 0, max: 999 }),
        F('list', 'roles', 'Roles as reward', { unique: 'count', max: 20, add: { count: 5 }, fields: [F('number', 'count', 'Invites', { min: 1, max: 9999 }), F('role', 'role', 'Role', { required: true, give: true })] })],
    on: v => Boolean(v.channel || v.coins || v.roles.length),
    load: async ctx => (await modConfig(ctx)).invites,
    save: (ctx, v) => mod(ctx, c => { c.invites = { ...v, roles: v.roles.sort((a, b) => a.count - b.count) }; })
});

section('img', {
    group: 'Members', icon: '🖼️', title: 'Image permissions', about: 'Members earn the right to send pictures with the img command.',
    hint: 'After saving, press Activate. Then only the role can send pictures, and @everyone cannot.',
    fields: [
        F('role', 'role', 'Role that can send pictures', { give: true }),
        ...Object.entries(img.NUMBERS).map(([key, [label, , max]]) => F('number', key, label, { min: 0, max, hint: '0 = not needed' })),
        F('number', 'invites', 'Invites', { min: 0, max: 9999, hint: '0 = not needed' }),
        F('toggle', 'tag', 'Must wear the server tag'), F('toggle', 'booster', 'Must boost the server'), F('toggle', 'any', 'One requirement is enough')],
    on: v => Boolean(v.role),
    async load(ctx) {
        const values = { ...img.settingsOf(await modConfig(ctx)) };
        delete values.forced;
        return values;
    },
    save: (ctx, v) => mod(ctx, c => {
        const old = img.settingsOf(c);
        c.img = v.role ? { ...old, ...v, forced: old.role === v.role ? old.forced : [] } : null;
    }),
    actions: [{
        id: 'activate', label: 'Activate', confirm: '@everyone can no longer send pictures, only the role you saved. Continue?',
        async run(ctx) {
            const result = await img.activate(ctx.guild, img.settingsOf(await modConfig(ctx)));
            if (result.startsWith('❌')) throw new SetupError(result.slice(2));
            return result.slice(2);
        }
    }]
});

section('leveling', {
    group: 'Members', icon: '📊', title: 'Leveling', about: 'Members get XP for writing and roles as reward.',
    fields: [
        F('toggle', 'enabled', 'Leveling'), F('number', 'rate_min', 'XP per message, at least', { min: 1, max: 1000 }), F('number', 'rate_max', 'XP per message, at most', { min: 1, max: 1000 }),
        F('select', 'message_mode', 'Level-up message', { options: [option('default', 'Text'), option('embed', 'Box'), option('silent', 'None')] }),
        F('channel', 'level_channel', 'Level-up channel', { send: true, hint: 'Empty = where the member is writing' }),
        F('list', 'roles', 'Roles as reward', { unique: 'role_id', max: 50, add: { level: 5 }, fields: [F('number', 'level', 'Level', { min: 1, max: 1000 }), F('role', 'role_id', 'Role', { required: true, give: true })] }),
        F('toggle', 'stack_roles', 'Keep the old roles', { hint: 'Off = only the highest role' }),
        F('channels', 'ignored_channels', 'No XP in these channels', { kind: 'any', max: 50 }), F('roles', 'ignored_roles', 'No XP for these roles')],
    on: v => v.enabled,
    async load(ctx) {
        const [s, roles] = await Promise.all([oneOf(ctx, 'leveling_settings'), rowsOf(ctx, 'level_roles')]);
        return {
            enabled: Boolean(s?.enabled), rate_min: s?.rate_min ?? 15, rate_max: s?.rate_max ?? 25, message_mode: ['embed', 'silent'].includes(s?.message_mode) ? s.message_mode : 'default',
            level_channel: s?.level_channel || null, stack_roles: Boolean(s?.stack_roles), ignored_channels: s?.ignored_channels || [], ignored_roles: s?.ignored_roles || [],
            roles: roles.map(r => ({ level: r.level, role_id: r.role_id })).sort((a, b) => a.level - b.level)
        };
    },
    async save(ctx, { roles, ...v }) {
        if (v.rate_max < v.rate_min) throw new SetupError('The highest XP must not be smaller than the lowest.');
        await saveRow(ctx.supabase, 'leveling_settings', ['guild_id'], { guild_id: ctx.guild.id, ...v });
        await syncRows(ctx, 'level_roles', 'role_id', roles);
    }
});

section('booster', {
    group: 'Members', icon: '🚀', title: 'Booster roles', about: 'Boosters can create their own role with their own name and color.',
    fields: [F('toggle', 'enabled', 'Booster roles'), F('role', 'base_role_id', 'Extra role for every booster', { give: true })],
    on: v => v.enabled,
    async load(ctx) {
        const s = await oneOf(ctx, 'booster_settings');
        return { enabled: s?.enabled !== false, base_role_id: s?.base_role_id || null };
    },
    save: (ctx, v) => saveRow(ctx.supabase, 'booster_settings', ['guild_id'], { guild_id: ctx.guild.id, ...v })
});

// ===================== TEAM & HILFE =====================
const STYLES = [option('1', 'Blue'), option('2', 'Gray'), option('3', 'Green'), option('4', 'Red')];
section('tickets', {
    group: 'Support', icon: '🎫', title: 'Tickets', about: 'Members open a private channel with your team by pressing a button.',
    hint: 'Save first, then send the panel. You only need to send it again when you change the text or the buttons.',
    fields: [
        F('text', 'title', 'Title', { max: 100, required: true }), F('text', 'description', 'Text', { max: 1500, required: true, long: true }),
        F('text', 'color', 'Color', HEX), F('text', 'image', 'Picture', IMAGE),
        F('channel', 'categoryId', 'Category for new tickets', { kind: 'category' }), F('roles', 'staffRoles', 'Team roles', { max: 10, hint: 'They can see all tickets' }),
        F('channel', 'logChannelId', 'Log channel for closed tickets', LOG),
        F('list', 'buttons', 'Buttons', {
            unique: 'key', max: 10, add: { label: 'Support', emoji: '📞', style: '2' }, fields: [
                F('text', 'key', 'ID', { max: 20, hidden: true, pattern: /^[\w-]+$/ }), F('text', 'label', 'Label', { max: 40, required: true }),
                F('text', 'emoji', 'Emoji', { max: 60, pattern: EMOJI, error: 'please use one emoji.' }), F('select', 'style', 'Color', { options: STYLES }),
                F('text', 'welcome', 'First message in the ticket', { max: 1000, long: true })]
        })],
    on: v => Boolean(v.categoryId && v.staffRoles.length),
    async load(ctx) {
        const c = await tickets.getConfig(ctx.supabase, ctx.guild.id);
        return { ...pick(c, ['title', 'description', 'color', 'image', 'categoryId', 'staffRoles', 'logChannelId']), buttons: c.buttons.map(b => ({ ...b, style: String(b.style) })) };
    },
    async save(ctx, v) {
        if (!v.buttons.length) throw new SetupError('You need at least one button.');
        const used = new Set();
        const buttons = v.buttons.map((b, i) => {
            const key = b.key && !used.has(b.key) ? b.key : `${Date.now().toString(36)}${i}`;
            used.add(key);
            return { ...b, key, style: Number(b.style) || ButtonStyle.Secondary };
        });
        const old = await tickets.getConfig(ctx.supabase, ctx.guild.id);
        await tickets.saveConfig(ctx.supabase, ctx.guild.id, { ...old, ...v, color: v.color || '#5865F2', buttons });
    },
    actions: [{
        id: 'send', label: 'Send the panel', fields: [F('channel', 'channel', 'Channel', { required: true, send: true })],
        async run(ctx, v) {
            need(ctx, ['ManageChannels', 'ManageRoles'], 'Manage Channels and Manage Roles');
            const config = await tickets.getConfig(ctx.supabase, ctx.guild.id);
            if (!ctx.guild.channels.cache.has(config.categoryId) || !config.staffRoles.length) throw new SetupError('Please choose a category and team roles, and save first.');
            await ctx.guild.channels.cache.get(v.channel).send({ components: [tickets.panelCard(config)], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
            return 'The panel was sent.';
        }
    }, {
        id: 'category', label: 'Create a category', about: 'Creates "Tickets" and uses it for new tickets.',
        async run(ctx) {
            need(ctx, ['ManageChannels'], 'Manage Channels');
            const category = await ctx.guild.channels.create({ name: 'Tickets', type: ChannelType.GuildCategory, reason: 'Dashboard' });
            await tickets.saveConfig(ctx.supabase, ctx.guild.id, { ...await tickets.getConfig(ctx.supabase, ctx.guild.id), categoryId: category.id });
            return 'Created the category "Tickets".';
        }
    }]
});

section('modmail', {
    group: 'Support', icon: '✉️', title: 'Modmail', about: 'Members send Akhi a DM and your team answers in a private channel.',
    hint: 'Your team answers with the reply command.',
    fields: [F('users', 'blocked', 'Blocked people', { max: 200, hint: 'User IDs. They cannot open modmail' })],
    on: v => v.active,
    async load(ctx) {
        const { modmail } = await modConfig(ctx);
        return { active: Boolean(modmail && ctx.guild.channels.cache.has(modmail.category)), blocked: modmail?.blocked || [] };
    },
    save: (ctx, v) => mod(ctx, c => {
        if (!c.modmail) throw new SetupError('Please turn modmail on first.');
        c.modmail.blocked = v.blocked;
    }),
    actions: [{
        id: 'on', label: 'Turn on', about: 'Creates a private category.', fields: [F('role', 'role', 'Team role', { required: true })],
        async run(ctx, v) {
            need(ctx, ['ManageChannels', 'ManageRoles'], 'Manage Channels and Manage Roles');
            const { modmail } = await modConfig(ctx);
            if (ctx.guild.channels.cache.has(modmail?.category)) throw new SetupError('Modmail is already on.');
            const settings = await require('../models/modmail').createChannels(ctx.guild, ctx.guild.roles.cache.get(v.role), modmail);
            await mod(ctx, c => { c.modmail = settings; });
            return 'Modmail is on.';
        }
    }, { id: 'off', label: 'Turn off', danger: true, confirm: 'Turn modmail off? The channels stay, you can delete them yourself.', run: ctx => mod(ctx, c => { c.modmail = null; return 'Modmail is off.'; }) }]
});

section('team', {
    group: 'Support', icon: '👥', title: 'Team tools', about: 'Ban appeals, weekly team report and automatic backups.',
    fields: [
        F('channel', 'appeals', 'Ban appeals', { ...LOG, hint: 'Banned people can send one appeal to this channel' }),
        F('channel', 'report', 'Weekly team report', { ...LOG, hint: 'Every Monday: who did how much' }),
        F('toggle', 'auto', 'Daily backup of roles and channels'),
        F('roles', 'staff', 'Staff roles', { max: 50, hint: 'Used by the staff commands' })],
    on: v => Boolean(v.appeals || v.report || v.auto),
    async load(ctx) {
        const c = await modConfig(ctx);
        return { appeals: c.appeals, report: c.report, auto: Boolean(c.backup.auto), staff: [...new Set((await rowsOf(ctx, 'staff_roles')).map(r => r.role_id))] };
    },
    async save(ctx, v) {
        await mod(ctx, c => {
            c.appeals = v.appeals;
            if (c.report !== v.report) c.reportSent = null;
            c.report = v.report;
            c.backup.auto = v.auto;
        });
        await syncRows(ctx, 'staff_roles', 'role_id', v.staff.map(id => ({ role_id: id, role_name: ctx.guild.roles.cache.get(id)?.name || 'deleted' })));
    },
    actions: [{
        id: 'backup', label: 'Create a backup now', about: 'Restore it in Discord with the backup command.',
        async run(ctx) {
            await require('../models/backup').createBackup(ctx.guild, ctx.supabase, ctx.user.id, false);
            return 'The backup was created.';
        }
    }]
});

// ===================== SPASS & MEHR =====================
section('starboard', {
    group: 'Extras', icon: '⭐', title: 'Starboard', about: 'Popular messages get their own channel.',
    fields: [
        F('toggle', 'enabled', 'Starboard'), F('channel', 'channel_id', 'Channel', { send: true }),
        F('text', 'emoji', 'Emoji', { max: 60, required: true, pattern: EMOJI, error: 'please use one emoji.' }), F('number', 'threshold', 'Reactions needed', { min: 1, max: 100 }),
        F('toggle', 'self_star', 'Own reactions count'), F('toggle', 'bot_star', 'Messages of bots are allowed')],
    on: v => v.enabled,
    load: async ({ supabase, guild }) => pick(await starboard.loadStarboardSettings(guild.id, supabase), ['enabled', 'channel_id', 'emoji', 'threshold', 'self_star', 'bot_star']),
    save({ supabase, guild }, v) {
        if (v.enabled && !v.channel_id) throw new SetupError('Please choose a channel.');
        return starboard.saveStarboardSettings(guild.id, { ...v, guild_id: guild.id }, supabase);
    }
});

section('counting', {
    group: 'Extras', icon: '🔢', title: 'Counting', about: 'Members count together, and one mistake starts it all over.',
    fields: [
        F('channel', 'channel', 'Channel', { send: true, hint: 'Empty = off' }), F('toggle', 'reset_on_mistake', 'Start over after a mistake'), F('toggle', 'announce_reset', 'Tell everyone about it'),
        F('toggle', 'punish_on_mistake', 'Punish mistakes'), F('select', 'punish_action', 'Punishment', { options: [option('none', 'None'), ...punishments(['timeout', 'kick', 'ban'])] }),
        F('number', 'punish_duration', 'Timeout length (minutes)', { min: 1, max: 40320 }), F('roles', 'allowed_roles', 'Only these roles may count', { hint: 'Empty = everyone' })],
    on: v => Boolean(v.channel),
    async load({ guild, supabase }) {
        const [channel, s] = await Promise.all([counting.getCountingChannel(guild.id, supabase), counting.getCountingSettings(guild.id, supabase)]);
        return {
            channel: channel?.channel_id || null, reset_on_mistake: s.reset_on_mistake !== false, announce_reset: s.announce_reset !== false, punish_on_mistake: Boolean(s.punish_on_mistake),
            punish_action: ['timeout', 'kick', 'ban'].includes(s.punish_action) ? s.punish_action : 'none', punish_duration: s.punish_duration || 5, allowed_roles: s.allowed_roles || []
        };
    },
    async save({ guild, supabase }, { channel, ...v }, before) {
        await saveRow(supabase, 'counting_settings', ['guild_id'], { guild_id: guild.id, ...v });
        if (channel === before.channel) return;
        const table = () => supabase.from('counting_channels');
        if (!channel) await db(table().delete().eq('guild_id', guild.id));
        else if (before.channel) await db(table().update({ channel_id: channel }).eq('guild_id', guild.id));
        else await db(table().insert({ guild_id: guild.id, channel_id: channel, current_number: 1, highest_number: 0, total_counts: 0, enabled: true }));
        counting.forgetCounting(guild.id);
        if (channel && !before.channel) await guild.channels.cache.get(channel)?.send('🎉 Counting starts here! Type **1** to begin.').catch(() => {});
    }
});

section('voice', {
    group: 'Extras', icon: '🎙️', title: 'VoiceMaster', about: 'Members get their own voice channel and can control it.',
    on: v => v.active,
    load: async ({ guild, supabase }) => ({ active: Boolean(await voicemaster.loadConfig(guild.id, supabase)) }), save: async () => {},
    actions: [{
        id: 'on', label: 'Create the channels', about: 'Creates "Join to Create" and a channel with buttons.', confirm: 'Create the channels? Existing VoiceMaster channels are replaced.',
        async run(ctx) {
            need(ctx, ['ManageChannels', 'ManageRoles'], 'Manage Channels and Manage Roles');
            await voicemaster.admin({ guild: ctx.guild, member: ctx.member, client: ctx.client }, 'setup', ctx.supabase);
            return 'VoiceMaster is ready.';
        }
    }, {
        id: 'off', label: 'Remove', danger: true, confirm: 'Delete all VoiceMaster channels?',
        async run({ guild, supabase }) {
            await voicemaster.removeSystem(guild, supabase);
            return 'VoiceMaster was removed.';
        }
    }]
});

section('autoresponder', {
    group: 'Extras', icon: '🤖', title: 'Auto-responder', about: 'Answers when someone writes an exact message.',
    fields: [F('list', 'entries', 'Answers', {
        unique: 'trigger', max: 200, fields: [F('text', 'trigger', 'Message', { max: 100, required: true }), F('text', 'response', 'Answer', { max: 1500, required: true, long: true })]
    })],
    on: v => v.entries.length > 0,
    load: async ctx => ({ entries: (await rowsOf(ctx, 'autoresponder')).map(r => ({ trigger: r.trigger, response: r.response })) }),
    save(ctx, v) {
        const entries = v.entries.map(e => ({ ...e, trigger: e.trigger.toLowerCase() }));
        if (new Set(entries.map(e => e.trigger)).size < entries.length) throw new SetupError('Every message can only be used once.');
        return syncRows(ctx, 'autoresponder', 'trigger', entries);
    }
});

section('sticky', {
    group: 'Extras', icon: '📌', title: 'Sticky messages', about: 'A message that always stays at the bottom of a channel.',
    fields: [F('list', 'entries', 'Messages', {
        unique: 'channel', max: 20, fields: [F('channel', 'channel', 'Channel', { required: true, send: true }), F('text', 'text', 'Text', { max: 1500, required: true, long: true })]
    })],
    on: v => v.entries.length > 0,
    load: async ({ client, guild }) => ({ entries: [...client.stickies].filter(([id]) => guild.channels.cache.has(id)).map(([channel, s]) => ({ channel, text: s.text })) }),
    async save({ client, guild, supabase }, v, before) {
        for (const { channel } of before.entries.filter(o => !v.entries.some(e => e.channel === o.channel))) {
            clearTimeout(client.stickies.get(channel)?.timer);
            client.stickies.delete(channel);
            await state.saveSticky(supabase, guild.id, channel, null);
        }
        for (const { channel, text } of v.entries) {
            const old = client.stickies.get(channel);
            if (old?.text === text) continue;
            if (old) old.text = text;
            else client.stickies.set(channel, { text });
            await state.saveSticky(supabase, guild.id, channel, text);
        }
    }
});

section('shop', {
    group: 'Extras', icon: '🛒', title: 'Shop', about: 'Members buy roles with their coins.',
    fields: [F('list', 'items', 'Roles for sale', {
        unique: 'role_id', max: 25, add: { price: 1000 }, fields: [F('role', 'role_id', 'Role', { required: true, give: true }), F('number', 'price', 'Price in coins', { min: 1, max: 1000000000 })]
    })],
    on: v => v.items.length > 0,
    load: async ctx => ({ items: (await rowsOf(ctx, 'economy_role_shop')).map(r => ({ role_id: r.role_id, price: Number(r.price) })).sort((a, b) => a.price - b.price) }),
    save: (ctx, v) => syncRows(ctx, 'economy_role_shop', 'role_id', v.items)
});
