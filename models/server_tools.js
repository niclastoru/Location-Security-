// Ganzen Server sperren und Rollen an alle verteilen
const { OverwriteType } = require('discord.js');
const { db } = require('../lib/db');
const { canManageRole, isDangerousRole } = require('../lib/permissions');
const { confirm } = require('../lib/confirm');
const { reply, usage, logModAction } = require('./moderation');

const GREEN = 0x57F287, YELLOW = 0xFEE75C, BLUE = 0x5865F2;
const busy = new Set(); // Server, auf denen gerade gearbeitet wird

// ===================== SERVER SPERREN =====================
const LOCKED = ['SendMessages', 'SendMessagesInThreads', 'Connect'];
const STAFF = ['Administrator', 'ManageGuild', 'ManageChannels', 'ManageMessages', 'ModerateMembers'];
const stateOf = (overwrite, permission) => (overwrite?.allow.has(permission) ? true : overwrite?.deny.has(permission) ? false : null);

// Was wird geändert und wie war es vorher? { c: Channel, o: Rolle/Nutzer, t: Typ, isNew, before, after }
function planLockdown(guild) {
    const plan = [];
    const { me } = guild.members;
    for (const channel of guild.channels.cache.values()) {
        if (!channel.permissionOverwrites || channel.isThread()) continue;
        const add = (id, type, wanted) => {
            const overwrite = channel.permissionOverwrites.cache.get(id);
            const before = {}, after = {};
            for (const [permission, value] of Object.entries(wanted)) {
                const old = stateOf(overwrite, permission);
                if (old !== value) [before[permission], after[permission]] = [old, value];
            }
            if (Object.keys(after).length) plan.push({ c: channel.id, o: id, t: type, isNew: !overwrite, before, after });
        };
        // Der Bot muss selbst weiter schreiben und entsperren können
        if (!me.permissions.has('Administrator')) add(me.id, OverwriteType.Member, { SendMessages: true });
        for (const overwrite of channel.permissionOverwrites.cache.values()) {
            const role = overwrite.type === OverwriteType.Role && overwrite.id !== guild.id && guild.roles.cache.get(overwrite.id);
            if (!role || role.managed || role.permissions.any(STAFF)) continue;
            // Eine Mitglieder-Rolle mit eigener Erlaubnis würde die Sperre umgehen
            add(role.id, OverwriteType.Role, Object.fromEntries(LOCKED.filter(p => overwrite.allow.has(p)).map(p => [p, null])));
        }
        add(guild.id, OverwriteType.Role, Object.fromEntries(LOCKED.map(p => [p, false])));
    }
    return plan;
}

async function applyAll(guild, plan, step) {
    const failed = [];
    let done = 0;
    // je Channel nacheinander, damit keine Änderung eine andere überschreibt
    const byChannel = Map.groupBy(plan, entry => entry.c);
    const groups = [...byChannel.values()];
    await Promise.all(Array.from({ length: 4 }, async () => {
        for (let group = groups.shift(); group; group = groups.shift()) {
            for (const entry of group) {
                const channel = guild.channels.cache.get(entry.c);
                if (!channel) continue; // inzwischen gelöscht
                try {
                    await step(channel, entry);
                    done++;
                } catch (error) {
                    console.error('Lockdown:', error.message);
                    failed.push(entry);
                }
            }
        }
    }));
    return { done, failed };
}

const lockStep = (channel, e) => channel.permissionOverwrites.edit(e.o, e.after, { type: e.t, reason: 'Lockdown' });
const unlockStep = (channel, e) => {
    const { cache } = channel.permissionOverwrites;
    const now = cache.get(e.o);
    // Nur zurücknehmen, was noch so ist, wie die Sperre es gesetzt hat
    const back = Object.fromEntries(Object.entries(e.before).filter(([p]) => stateOf(now, p) === e.after[p]));
    if (!Object.keys(back).length) return null;
    const onlyOurs = e.isNew && now && [...now.allow.toArray(), ...now.deny.toArray()].every(p => p in e.after);
    return onlyOurs ? channel.permissionOverwrites.delete(e.o, 'Lockdown is over')
        : channel.permissionOverwrites.edit(e.o, back, { type: e.t, reason: 'Lockdown is over' });
};

async function lockdown(message, args, { supabase }) {
    const { guild } = message;
    const ending = ['end', 'off', 'stop'].includes(args[0]?.toLowerCase());
    let saved;
    try {
        [saved] = await db(supabase.from('server_lockdowns').select('*').eq('guild_id', guild.id).limit(1));
    } catch (error) {
        console.error('Lockdown:', error.message);
        return reply(message, 'error', 'Not Available', 'Nothing was changed. Did an admin run `supabase/mod_tools.sql`?');
    }
    if (ending && !saved) return reply(message, 'info', 'Lockdown', 'The server is not locked.');
    if (!ending && saved) return reply(message, 'info', 'Lockdown', 'The server is already locked. Open it with `!lockdown end`.');
    if (!guild.members.me.permissions.has(['ManageChannels', 'ManageRoles'])) return reply(message, 'error', 'Lockdown', 'I need **Manage Channels** and **Manage Roles**.');
    if (busy.has(guild.id)) return reply(message, 'info', 'Lockdown', 'I am still working on the server. Please wait.');
    busy.add(guild.id);
    try {
        const update = await confirm(message, ending ? '## 🔓 Open the server again?\nEvery channel gets its old permissions back.'
            : '## 🔒 Lock the whole server?\nMembers can no longer write or join voice channels. Administrators still can. `!lockdown end` restores everything.');
        if (!update) return;
        if (ending) {
            const { done, failed } = await applyAll(guild, saved.changes, unlockStep);
            if (failed.length) await db(supabase.from('server_lockdowns').update({ changes: failed }).eq('guild_id', guild.id));
            else await db(supabase.from('server_lockdowns').delete().eq('guild_id', guild.id));
            await logModAction(supabase, message, null, 'lockdown_end');
            return await update(failed.length ? YELLOW : GREEN, failed.length
                ? `## ⚠️ Partly opened\n${done} changes undone, ${failed.length} failed. Check my permissions and use \`!lockdown end\` again.`
                : '## 🔓 The server is open again\nAll permissions are back as before.');
        }
        const plan = planLockdown(guild);
        // Erst merken, dann ändern: Sonst ließe sich nach einem Absturz nichts zurücksetzen
        await db(supabase.from('server_lockdowns').insert({ guild_id: guild.id, changes: plan }));
        const { failed } = await applyAll(guild, plan, lockStep);
        await logModAction(supabase, message, null, 'lockdown', args.join(' ').slice(0, 400) || 'N/A');
        return await update(failed.length ? YELLOW : GREEN, `## 🔒 The server is locked${failed.length ? `\n⚠️ ${failed.length} changes failed. I may not have access to some channels.` : ''}\nOpen it with \`!lockdown end\`.`);
    } finally {
        busy.delete(guild.id);
    }
}

// ===================== ROLLE AN ALLE =====================
const jobs = new Map(); // guildId -> { stop }
async function roleAll(message, args, supabase) {
    const { guild } = message;
    if (!message.member.permissions.has('Administrator')) return reply(message, 'error', 'Not Allowed', 'Only administrators can do this.');
    if (args[0]?.toLowerCase() === 'stop') {
        if (!jobs.has(guild.id)) return reply(message, 'info', 'Role All', 'Nothing is running.');
        jobs.get(guild.id).stop = true;
        return reply(message, 'success', 'Role All', 'Stopping…');
    }
    const removing = args[0]?.toLowerCase() === 'remove';
    const rest = removing ? args.slice(1) : [...args];
    const who = ['humans', 'bots'].includes(rest.at(-1)?.toLowerCase()) ? rest.pop().toLowerCase() : 'all';
    const query = rest.join(' ').toLowerCase();
    const roleId = query.match(/^(?:<@&)?(\d{17,20})>?$/)?.[1];
    const role = query && guild.roles.cache.find(r => r.id === roleId || r.name.toLowerCase() === query);
    if (!role) return usage(message, '!role all [remove] @Role [humans|bots]  •  !role all stop');
    if (!canManageRole(message, role)) return reply(message, 'error', 'Not Allowed', 'This role is managed or too high.');
    if (!removing && isDangerousRole(role)) return reply(message, 'error', 'Not Allowed', 'This role has moderator permissions. I do not give it to everyone.');
    if (jobs.has(guild.id)) return reply(message, 'info', 'Role All', 'I am already working. `!role all stop`');
    const job = { stop: false };
    jobs.set(guild.id, job);
    try {
        const members = [...(await guild.members.fetch()).filter(m => m.roles.cache.has(role.id) === removing &&
            (who === 'all' || m.user.bot === (who === 'bots'))).values()];
        if (!members.length) return await reply(message, 'info', 'Role All', 'Nothing to do.');
        const update = await confirm(message, `## ${removing ? 'Remove' : 'Give'} ${role} ${removing ? 'from' : 'to'} **${members.length}** members?\nThis takes about ${Math.ceil(members.length / 60)} min.`);
        if (!update) return;
        let done = 0, failed = 0, shown = Date.now();
        for (const member of members) {
            if (job.stop) break;
            await member.roles[removing ? 'remove' : 'add'](role, `Role all by ${message.author.tag}`).then(() => done++, () => failed++);
            if (failed >= 10 && !done) break; // Rechte fehlen, weiter probieren bringt nichts
            if (Date.now() - shown > 15000) {
                shown = Date.now();
                await update(BLUE, `⏳ ${done}/${members.length} – stop with \`!role all stop\``);
            }
        }
        await logModAction(supabase, message, null, removing ? 'role_all_remove' : 'role_all_add', role.name, { amount: done });
        return await update(failed ? YELLOW : GREEN, `## ${job.stop ? '🛑 Stopped' : '✅ Done'}\n${role}: **${done}** members changed${failed ? `, **${failed}** failed` : ''}.`);
    } finally {
        jobs.delete(guild.id);
    }
}

const subCommands = {
    lockdown: { aliases: ['lockserver', 'serverlock'], category: 'Admin', permissions: 'Administrator', description: 'Lock the whole server and open it again', execute: lockdown }
};

module.exports = { category: 'Admin', subCommands, roleAll, planLockdown };
