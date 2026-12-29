const { Events } = require('discord.js');
const { db } = require('../lib/db');
const { mod, reply, usage, parseId, getTarget, reasonFrom, logModAction } = require('./moderation');

// ===================== BILD- UND REAKTIONS-MUTE =====================
const MUTES = {
    imagemute: { role: 'Image Muted', deny: { AttachFiles: false, EmbedLinks: false }, text: 'can no longer send images or links with preview' },
    reactionmute: { role: 'Reaction Muted', deny: { AddReactions: false }, text: 'can no longer add reactions' }
};
const findRole = (guild, mute) => guild.roles.cache.find(r => r.name === mute.role);

async function applyTo(channel, role, mute) {
    if (!channel.permissionOverwrites || channel.permissionOverwrites.cache.has(role.id)) return true;
    return channel.permissionOverwrites.create(role, mute.deny).then(() => true, () => false);
}

const muteCommand = (action, aliases) => mod('ModerateMembers', `Stop a user from ${action === 'imagemute' ? 'sending images' : 'adding reactions'}`,
    async (message, args, { supabase }) => {
        const mute = MUTES[action];
        const target = await getTarget(message, args[0], `!${action} @User [Reason]`);
        if (!target) return;
        if (target.permissions.has('Administrator')) return reply(message, 'error', 'Not Possible', 'Administrators ignore channel permissions.');
        const role = findRole(message.guild, mute) ||
            await message.guild.roles.create({ name: mute.role, permissions: [], reason: action });
        if (!role.editable) return reply(message, 'error', 'Not Possible', `The role **${mute.role}** is above my highest role.`);
        if (target.roles.cache.has(role.id)) return reply(message, 'info', 'Already Muted', `**${target.user.tag}**`);

        let failed = 0;
        for (const channel of message.guild.channels.cache.values()) if (!await applyTo(channel, role, mute)) failed++;
        const reason = reasonFrom(args);
        await target.roles.add(role, reason);
        await logModAction(supabase, message, target.id, action, reason, { target_tag: target.user.tag });
        return reply(message, failed ? 'warn' : 'success', mute.role, `**${target.user.tag}** ${mute.text}.\n**Reason:** ${reason}` +
            (failed ? `\n⚠️ I could not change ${failed} channels (missing permission).` : ''));
    }, aliases);

const unmuteCommand = (action, aliases) => mod('ModerateMembers', `Remove an ${action}`.replace('an r', 'a r'), async (message, args, { supabase }) => {
    const target = await getTarget(message, args[0], `!un${action} @User`);
    if (!target) return;
    const role = findRole(message.guild, MUTES[action]);
    if (!role || !target.roles.cache.has(role.id)) return reply(message, 'info', 'Not Muted', `**${target.user.tag}**`);
    if (!role.editable) return reply(message, 'error', 'Not Possible', `The role **${role.name}** is above my highest role.`);
    await target.roles.remove(role);
    await logModAction(supabase, message, target.id, `un${action}`);
    return reply(message, 'success', 'Unmuted', `**${target.user.tag}**`);
}, aliases);

function init(client, supabase) {
    client.on(Events.ChannelCreate, async channel => {
        for (const mute of Object.values(MUTES)) {
            const role = findRole(channel.guild, mute);
            if (role) await applyTo(channel, role, mute);
        }
    });
    // Verlassen und neu beitreten hebt den Mute nicht auf
    client.on(Events.GuildMemberAdd, async member => {
        for (const [action, mute] of Object.entries(MUTES)) {
            const role = findRole(member.guild, mute);
            if (!role) continue;
            try {
                const [last] = await db(supabase.from('mod_logs').select('action').eq('guild_id', member.guild.id)
                    .eq('target_id', member.id).in('action', [action, `un${action}`]).order('case_id', { ascending: false }).limit(1));
                if (last?.action === action) await member.roles.add(role, 'Still muted');
            } catch (error) {
                console.error(`${action}:`, error.message);
            }
        }
    });
}

// ===================== FÄLLE =====================
// Fallnummern: supabase/economy_cases.sql
const when = row => (row.created_at ? `<t:${Math.floor(new Date(row.created_at) / 1000)}:R>` : '');
const caseId = arg => (/^#?\d{1,12}$/.test(arg || '') ? Number(arg.replace('#', '')) : null);
const cases = (permissions, description, execute, aliases) => mod(permissions, description, async (message, ...rest) => {
    try {
        return await execute(message, ...rest);
    } catch (error) {
        console.error('Cases:', error.message);
        return reply(message, 'error', 'Cases Not Available', 'Did an admin run `supabase/economy_cases.sql`?');
    }
}, aliases);

const subCommands = {
    imagemute: muteCommand('imagemute', ['imute', 'imgmute']),
    unimagemute: unmuteCommand('imagemute', ['iunmute', 'unimgmute']),
    reactionmute: muteCommand('reactionmute', ['rmute']),
    unreactionmute: unmuteCommand('reactionmute', ['runmute']),

    case: cases('ModerateMembers', 'Show a moderation case', async (message, args, { supabase }) => {
        const id = caseId(args[0]);
        if (!id) return usage(message, '!case <number>');
        const [row] = await db(supabase.from('mod_logs').select('*').eq('guild_id', message.guild.id).eq('case_id', id).limit(1));
        if (!row) return reply(message, 'error', 'Case Not Found', `#${id}`);
        return reply(message, 'info', `Case #${id}`, [
            `**Action:** ${row.action}`, row.target_id && `**User:** <@${row.target_id}> (\`${row.target_id}\`)`,
            `**Moderator:** <@${row.moderator_id}>`, `**Reason:** ${row.reason || 'N/A'}`, when(row)
        ].filter(Boolean).join('\n'));
    }, ['fall']),

    cases: cases('ModerateMembers', 'Show all cases of a user', async (message, args, { supabase }) => {
        const id = parseId(args[0]);
        if (!id) return usage(message, '!cases @User|ID');
        const rows = await db(supabase.from('mod_logs').select('*').eq('guild_id', message.guild.id).eq('target_id', id)
            .order('case_id', { ascending: false }).limit(15));
        return reply(message, 'info', 'Cases', `<@${id}>\n${rows.map(r =>
            `**#${r.case_id}** ${r.action} • ${String(r.reason || 'N/A').slice(0, 80)} • ${when(r)}`).join('\n') || 'No cases.'}`);
    }, ['modlogs', 'caselist']),

    reason: cases('ModerateMembers', 'Change the reason of a case', async (message, args, { supabase }) => {
        const id = caseId(args[0]);
        if (!id || !args[1]) return usage(message, '!reason <number> <new reason>');
        const [row] = await db(supabase.from('mod_logs').select('moderator_id').eq('guild_id', message.guild.id).eq('case_id', id).limit(1));
        if (!row) return reply(message, 'error', 'Case Not Found', `#${id}`);
        if (row.moderator_id !== message.author.id && !message.member.permissions.has('Administrator')) {
            return reply(message, 'error', 'Not Allowed', 'Only the moderator of this case or an administrator can change it.');
        }
        const reason = reasonFrom(args);
        await db(supabase.from('mod_logs').update({ reason }).eq('guild_id', message.guild.id).eq('case_id', id));
        return reply(message, 'success', `Case #${id} Updated`, `**Reason:** ${reason}`);
    }, ['editreason']),

    modstats: cases('ModerateMembers', 'Show how often a moderator took action', async (message, args, { supabase }) => {
        const id = parseId(args[0]) || message.author.id;
        const count = async action => {
            const { count: total, error } = await supabase.from('mod_logs').select('*', { count: 'exact', head: true })
                .eq('guild_id', message.guild.id).eq('moderator_id', id).eq('action', action);
            if (error) throw new Error(error.message);
            return `**${action}:** ${total}`;
        };
        const lines = await Promise.all(['warn', 'timeout', 'kick', 'ban', 'softban', 'hardban', 'jail', 'imagemute', 'reactionmute'].map(count));
        return reply(message, 'info', 'Moderator Stats', `<@${id}>\n${lines.join('\n')}`);
    }, ['moderatorstats'])
};

module.exports = { category: 'Moderation', subCommands, init };
