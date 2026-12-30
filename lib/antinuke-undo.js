// Macht Schäden rückgängig: gelöschte Channels und Rollen neu anlegen, Angelegtes löschen, Gebannte entbannen.
// Nachrichten in gelöschten Channels sind bei Discord verloren.
const { ChannelType } = require('discord.js');
const { grantable } = require('./permissions');

const REASON = 'Anti-Nuke';
const KEEP = 2 * 60000;
const MAX_ROLE_MEMBERS = 200;
const snapshots = new Map(); // alte ID -> { at, kind, data }
const renewed = new Map(); // alte ID -> { at, id }

function snapshotChannel(channel) {
    if (!channel.guild) return;
    const { guild } = channel;
    snapshots.set(channel.id, {
        at: Date.now(),
        data: {
            name: channel.name, type: channel.type, position: channel.rawPosition, parent: channel.parentId,
            topic: channel.topic || undefined, nsfw: channel.nsfw, rateLimitPerUser: channel.rateLimitPerUser || undefined,
            bitrate: channel.bitrate, userLimit: channel.userLimit,
            overwrites: channel.permissionOverwrites?.cache.map(o => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny })) || []
        },
        children: channel.type === ChannelType.GuildCategory
            ? guild.channels.cache.filter(c => c.parentId === channel.id).map(c => c.id) : []
    });
}

function snapshotRole(role) {
    snapshots.set(role.id, {
        at: Date.now(),
        data: {
            name: role.name, colors: { primaryColor: role.color }, hoist: role.hoist, mentionable: role.mentionable,
            permissions: role.permissions.bitfield, position: role.rawPosition
        },
        managed: role.managed,
        // member.roles kennt die gelöschte Rolle nicht mehr, die Rohdaten schon
        members: role.guild.members.cache.filter(m => m._roles?.includes(role.id)).map(m => m.id)
    });
}

function cleanUp() {
    const now = Date.now();
    for (const map of [snapshots, renewed]) for (const [id, entry] of map) if (now - entry.at > KEEP) map.delete(id);
}

// Audit-Log und Lösch-Ereignis kommen in beliebiger Reihenfolge an
async function getSnapshot(id) {
    for (let i = 0; i < 10 && !snapshots.has(id); i++) await new Promise(resolve => setTimeout(resolve, 200));
    const found = snapshots.get(id);
    if (!found) throw new Error('nothing saved');
    snapshots.delete(id);
    return found;
}
const currentId = id => renewed.get(id)?.id || id;

async function restoreRole(guild, id) {
    const { data, managed, members } = await getSnapshot(id);
    if (managed) throw new Error('managed role');
    const { me } = guild.members;
    const role = await guild.roles.create({
        ...data, permissions: data.permissions & grantable(me),
        position: Math.min(data.position, Math.max(1, me.roles.highest.position - 1)), reason: REASON
    });
    renewed.set(id, { at: Date.now(), id: role.id });
    // Rollen neu zu verteilen dauert, das soll den Rest nicht aufhalten
    (async () => {
        for (const memberId of members.slice(0, MAX_ROLE_MEMBERS)) {
            await guild.members.cache.get(memberId)?.roles.add(role, REASON).catch(() => {});
        }
    })();
}

async function restoreChannel(guild, id) {
    const { data: { overwrites, parent, ...data }, children } = await getSnapshot(id);
    const parentId = currentId(parent);
    const channel = await guild.channels.create({
        ...data, reason: REASON,
        parent: guild.channels.cache.has(parentId) ? parentId : undefined,
        permissionOverwrites: overwrites.map(o => ({ ...o, id: currentId(o.id) }))
            .filter(o => o.type !== 0 || guild.roles.cache.has(o.id))
    });
    renewed.set(id, { at: Date.now(), id: channel.id });
    for (const childId of children) {
        await guild.channels.cache.get(childId)?.setParent(channel.id, { lockPermissions: false, reason: REASON }).catch(() => {});
    }
}

const UNDO = {
    ban: (guild, a) => guild.members.unban(a.targetId, REASON),
    rolecreate: (guild, a) => guild.roles.delete(a.targetId, REASON),
    roledelete: (guild, a) => restoreRole(guild, a.targetId),
    channelcreate: (guild, a) => guild.channels.delete(a.targetId, REASON),
    channeldelete: (guild, a) => restoreChannel(guild, a.targetId),
    webhook: async (guild, a) => (await guild.client.fetchWebhook(a.targetId)).delete(REASON),
    botadd: (guild, a) => guild.members.kick(a.targetId, REASON),
    rolepermissions: (guild, a) => guild.roles.cache.get(a.targetId)?.setPermissions(a.before, REASON),
    memberroles: async (guild, a) => (await guild.members.fetch(a.targetId)).roles.remove(a.roles, REASON)
};
// Rollen vor Kategorien vor Channels, sonst fehlen Rechte und Zuordnung
const rank = a => {
    if (a.kind === 'roledelete') return 0;
    if (a.kind === 'channeldelete') return snapshots.get(a.targetId)?.data.type === ChannelType.GuildCategory ? 1 : 2;
    return 3;
};

const queues = new Map(); // guildId -> laufende Arbeit
function undo(guild, actions) {
    const job = (queues.get(guild.id) || Promise.resolve()).then(async () => {
        const result = { done: 0, failed: 0 };
        for (const action of actions.filter(a => UNDO[a.kind] && !a.undone).sort((a, b) => rank(a) - rank(b))) {
            action.undone = true;
            try {
                await UNDO[action.kind](guild, action);
                result.done++;
            } catch (error) {
                console.error(`Anti-Nuke: ${action.kind} nicht rückgängig:`, error.message);
                result.failed++;
            }
        }
        return result;
    });
    queues.set(guild.id, job);
    return job;
}

module.exports = { REASON, snapshotChannel, snapshotRole, cleanUp, undo };
