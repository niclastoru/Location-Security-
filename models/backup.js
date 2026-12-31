// Server-Backup: Rollen, Channels, Rechte und wer welche Rolle hat. Nachrichten lassen sich nicht sichern.
const { ChannelType, OverwriteType, Events } = require('discord.js');
const { db } = require('../lib/db');
const { getConfig, change } = require('../lib/mod-config');
const { confirm } = require('../lib/confirm');
const { grantable } = require('../lib/permissions');
const { reply, usage } = require('./moderation');

const KEEP = 7; // je Server, von Hand erstellte und automatische getrennt
const MAX_MEMBERS = 5000;
const DAY = 864e5;
const REASON = 'Backup restore';

// ===================== SICHERN =====================
async function snapshot(guild) {
    const roles = guild.roles.cache.filter(r => r.id !== guild.id && !r.managed).sort((a, b) => a.position - b.position).map(r => ({
        id: r.id, name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable, permissions: String(r.permissions.bitfield), position: r.position
    }));
    const channels = guild.channels.cache.filter(c => !c.isThread()).sort((a, b) => a.rawPosition - b.rawPosition).map(c => ({
        id: c.id, name: c.name, type: c.type, parent: c.parentId, position: c.rawPosition, topic: c.topic || undefined, nsfw: c.nsfw || undefined,
        slowmode: c.rateLimitPerUser || undefined, bitrate: c.bitrate || undefined, userLimit: c.userLimit || undefined,
        overwrites: c.permissionOverwrites?.cache.map(o => ({ id: o.id, type: o.type, allow: String(o.allow.bitfield), deny: String(o.deny.bitfield) })) || []
    }));
    const members = {};
    if (guild.memberCount <= MAX_MEMBERS) {
        const index = new Map(roles.map((r, i) => [r.id, i]));
        for (const member of (await guild.members.fetch()).values()) {
            const own = member.roles.cache.filter(r => index.has(r.id)).map(r => index.get(r.id));
            if (own.length) members[member.id] = own;
        }
    }
    return { roles, channels, members };
}

async function createBackup(guild, supabase, userId, automatic) {
    const data = await snapshot(guild);
    const summary = `${data.roles.length} roles, ${data.channels.length} channels, roles of ${Object.keys(data.members).length} members`;
    const [row] = await db(supabase.from('server_backups').insert({ guild_id: guild.id, created_by: userId, automatic, summary, data }).select('id'));
    const old = await db(supabase.from('server_backups').select('id').eq('guild_id', guild.id).eq('automatic', automatic).order('id', { ascending: false }).limit(50));
    for (const { id } of old.slice(KEEP)) await db(supabase.from('server_backups').delete().eq('id', id));
    return { id: row.id, summary };
}

// ===================== WIEDERHERSTELLEN =====================
// Es wird nur angelegt, was fehlt. Gelöscht oder überschrieben wird nichts.
function findMissing(guild, data) {
    const ids = new Map([[data.guildId, guild.id]]); // alte ID -> heutige ID
    const used = new Set();
    const match = (items, cache, same) => {
        for (const item of items) if (cache.has(item.id)) { ids.set(item.id, item.id); used.add(item.id); }
        const missing = [];
        for (const item of items) {
            if (ids.has(item.id)) continue;
            // nach einer früheren Wiederherstellung hat der Channel eine neue ID
            const twin = cache.find(c => !used.has(c.id) && same(c, item));
            if (twin) { ids.set(item.id, twin.id); used.add(twin.id); } else missing.push(item);
        }
        return missing;
    };
    const roles = match(data.roles, guild.roles.cache, (r, b) => !r.managed && r.name === b.name && r.id !== guild.id);
    const categories = match(data.channels.filter(c => c.type === ChannelType.GuildCategory), guild.channels.cache, (c, b) => c.type === b.type && c.name === b.name);
    const channels = match(data.channels.filter(c => c.type !== ChannelType.GuildCategory), guild.channels.cache,
        (c, b) => c.type === b.type && c.name === b.name && (c.parentId || null) === (ids.get(b.parent) || null));
    return { ids, roles, categories, channels };
}

async function restore(guild, data, { ids, roles, categories, channels }, progress) {
    const result = { roles: 0, channels: 0, members: 0, failed: 0 };
    const { me } = guild.members;
    const allowed = grantable(me);
    const attempt = async (work, what) => {
        try {
            return await work();
        } catch (error) {
            console.error(`Backup ${what}:`, error.message);
            result.failed++;
            return null;
        }
    };
    const createdRoles = new Set();
    for (const role of roles) {
        const made = await attempt(() => guild.roles.create({
            name: role.name, colors: { primaryColor: role.color }, hoist: role.hoist, mentionable: role.mentionable, reason: REASON,
            permissions: BigInt(role.permissions) & allowed, // mehr Rechte als er selbst hat, kann der Bot nicht vergeben
            position: Math.max(1, Math.min(role.position, me.roles.highest.position - 1))
        }), 'Rolle');
        if (made) { ids.set(role.id, made.id); createdRoles.add(role.id); result.roles++; }
    }
    await progress(result);
    for (const channel of [...categories, ...channels]) {
        const text = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia].includes(channel.type);
        const options = {
            name: channel.name, type: channel.type, parent: ids.get(channel.parent), position: channel.position, reason: REASON,
            topic: channel.topic, nsfw: channel.nsfw, rateLimitPerUser: channel.slowmode, userLimit: channel.userLimit,
            bitrate: channel.bitrate && Math.min(channel.bitrate, guild.maximumBitrate || 96000),
            permissionOverwrites: channel.overwrites.filter(o => o.type === OverwriteType.Member || ids.has(o.id)).map(o => ({
                id: ids.get(o.id) || o.id, type: o.type,
                allow: BigInt(o.allow) & allowed, deny: BigInt(o.deny) & allowed
            }))
        };
        const made = await attempt(() => guild.channels.create(options).catch(error => {
            // ohne Community-Server gibt es keine Ankündigungs- oder Forum-Channels
            if (!text || channel.type === ChannelType.GuildText) throw error;
            return guild.channels.create({ ...options, type: ChannelType.GuildText });
        }), 'Channel');
        if (made) { ids.set(channel.id, made.id); result.channels++; }
    }
    await progress(result);
    // nur neu angelegte Rollen verteilen, bei allen anderen gilt der heutige Stand
    if (createdRoles.size) {
        for (const [userId, indexes] of Object.entries(data.members)) {
            const lost = indexes.map(i => data.roles[i].id).filter(id => createdRoles.has(id)).map(id => ids.get(id));
            if (!lost.length) continue;
            const member = await guild.members.fetch(userId).catch(() => null); // hat den Server verlassen
            if (member && await attempt(() => member.roles.add(lost, REASON), 'Mitglied')) result.members++;
        }
    }
    return result;
}

// ===================== BEFEHL =====================
const busy = new Set();
async function backup(message, args, { supabase }) {
    const { guild, author } = message;
    const action = args[0]?.toLowerCase();
    const id = /^#?\d{1,12}$/.test(args[1] || '') ? Number(args[1].replace('#', '')) : null;
    const mine = columns => supabase.from('server_backups').select(columns).eq('guild_id', guild.id);
    const isOwner = author.id === guild.ownerId;
    try {
        if (action === 'auto') {
            const on = args[1]?.toLowerCase();
            if (!['on', 'off'].includes(on)) return await usage(message, '!backup auto on|off');
            return await change(message, supabase, reply, 'Backup', config => {
                config.backup = { auto: on === 'on' };
                return on === 'on' ? `I save the server once a day and keep the last ${KEEP} backups.` : 'Automatic backups are off.';
            });
        }
        if (action === 'delete' || action === 'restore') {
            if (!isOwner) return await reply(message, 'error', 'Not Allowed', 'Only the server owner can do this.');
            if (!id) return await usage(message, `!backup ${action} <number>`);
        }
        if (action === 'delete') {
            const gone = await db(supabase.from('server_backups').delete().eq('guild_id', guild.id).eq('id', id).select('id'));
            return await reply(message, gone.length ? 'success' : 'error', 'Backup', gone.length ? `#${id} was deleted.` : 'I cannot find this backup. See `!backup list`');
        }
        if (busy.has(guild.id)) return await reply(message, 'info', 'Backup', 'I am still working. Please wait.');
        if (action === 'create') {
            busy.add(guild.id);
            try {
                const made = await createBackup(guild, supabase, author.id, false);
                return await reply(message, 'success', `Backup #${made.id} Saved`, `${made.summary}\nRestore: \`!backup restore ${made.id}\`\n-# Messages cannot be saved.`);
            } finally {
                busy.delete(guild.id);
            }
        }
        if (action === 'restore') {
            const [row] = await db(mine('*').eq('id', id).limit(1));
            if (!row) return await reply(message, 'error', 'Backup', 'I cannot find this backup. See `!backup list`');
            const data = { ...row.data, guildId: guild.id };
            const missing = findMissing(guild, data);
            const total = missing.roles.length + missing.categories.length + missing.channels.length;
            if (!total) return await reply(message, 'success', 'Backup', 'Nothing is missing. All roles and channels of this backup exist.');
            if (!guild.members.me.permissions.has(['ManageChannels', 'ManageRoles'])) return await reply(message, 'error', 'Backup', 'I need **Manage Channels** and **Manage Roles**.');
            const names = list => list.slice(0, 15).map(x => x.name).join(', ') + (list.length > 15 ? ' …' : '');
            busy.add(guild.id);
            try {
                const update = await confirm(message, [
                    `## Restore backup #${id}?`, `From <t:${Math.floor(new Date(row.created_at) / 1000)}:f>`,
                    missing.roles.length && `**Missing roles (${missing.roles.length}):** ${names(missing.roles)}`,
                    missing.categories.length && `**Missing categories (${missing.categories.length}):** ${names(missing.categories)}`,
                    missing.channels.length && `**Missing channels (${missing.channels.length}):** ${names(missing.channels)}`,
                    '-# I only create what is missing. Nothing is deleted. Old messages cannot come back.'
                ].filter(Boolean).join('\n'));
                if (!update) return;
                const r = await restore(guild, data, missing, now => update(0x5865F2, `⏳ ${now.roles} roles and ${now.channels} channels created…`));
                const text = `## ${r.failed ? '⚠️ Partly restored' : '✅ Restored'}\n**${r.roles}** roles, **${r.channels}** channels, **${r.members}** members got their roles back${r.failed ? `\n**${r.failed}** things failed. Move my role to the top and try again.` : ''}`;
                return await update(r.failed ? 0xFEE75C : 0x57F287, text);
            } finally {
                busy.delete(guild.id);
            }
        }
        const rows = await db(mine('id, automatic, summary, created_at').order('id', { ascending: false }).limit(20));
        const { backup: settings } = await getConfig(supabase, guild.id);
        return await reply(message, 'info', 'Backups', `${rows.map(r => `**#${r.id}** <t:${Math.floor(new Date(r.created_at) / 1000)}:R>${r.automatic ? ' (automatic)' : ''}\n-# ${r.summary}`).join('\n') || 'No backups yet.'}\n\n` +
            `Automatic: **${settings.auto ? 'on' : 'off'}**\n\`!backup create\` • \`!backup restore <number>\` • \`!backup delete <number>\` • \`!backup auto on|off\``);
    } catch (error) {
        console.error('Backup:', error);
        return reply(message, 'error', 'Backup', 'That did not work. Did an admin run `supabase/mod_tools.sql`?');
    }
}

async function autoBackups(client, supabase) {
    const rows = await db(supabase.from('mod_config').select('guild_id').eq('config->backup->>auto', 'true').limit(1000));
    for (const { guild_id: guildId } of rows) {
        const guild = client.guilds.cache.get(guildId);
        if (!guild?.available || busy.has(guildId)) continue;
        try {
            const [last] = await db(supabase.from('server_backups').select('created_at').eq('guild_id', guildId).eq('automatic', true).order('id', { ascending: false }).limit(1));
            if (!last || Date.now() - new Date(last.created_at) >= DAY - 60000) await createBackup(guild, supabase, client.user.id, true);
        } catch (error) {
            console.error('Auto-Backup:', error.message);
        }
    }
}

function init(client, supabase) {
    const run = () => autoBackups(client, supabase).catch(error => console.error('Auto-Backup:', error.message));
    client.once(Events.ClientReady, () => {
        setTimeout(run, 60000).unref();
        setInterval(run, 3600000).unref();
    });
}

const subCommands = {
    backup: { aliases: ['backups', 'serverbackup'], category: 'Admin', permissions: 'Administrator', description: 'Save roles and channels and restore them', execute: backup }
};

module.exports = { category: 'Admin', subCommands, init, autoBackups, createBackup };
