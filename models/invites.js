// Einladungs-Tracker: Wer hat wen eingeladen? Belohnung gibt es erst, wenn jemand einen Tag geblieben ist.
const { Events, escapeMarkdown } = require('discord.js');
const { db } = require('../lib/db');
const { getConfig, change } = require('../lib/mod-config');
const { canManageRole, isDangerousRole } = require('../lib/permissions');
const { change: changeCoins } = require('../lib/economy');
const { reply, usage, parseId } = require('./moderation');

const DAY = 864e5;

// ===================== WELCHE EINLADUNG? =====================
// Discord sagt nicht, womit jemand beigetreten ist. Man erkennt es daran, welcher Zähler gestiegen ist.
const known = new Map(); // guildId -> Map(Code -> { uses, maxUses, inviterId, deletedAt })
const VANITY = ' vanity';

async function readInvites(guild) {
    const result = new Map((await guild.invites.fetch({ cache: false })).map(i =>
        [i.code, { uses: i.uses || 0, maxUses: i.maxUses || 0, inviterId: i.inviterId || i.inviter?.id || null }]));
    if (guild.vanityURLCode) {
        const data = await guild.fetchVanityData().catch(() => null);
        if (data) result.set(VANITY, { uses: data.uses, maxUses: 0, inviterId: null });
    }
    return result;
}
const canRead = guild => guild.members.me?.permissions.has('ManageGuild');

async function detect(guild, more) {
    const before = known.get(guild.id);
    const now = await readInvites(guild);
    if (!before) {
        known.set(guild.id, now);
        return null;
    }
    let code = [...now.keys()].find(c => now.get(c).uses > (before.get(c)?.uses ?? 0));
    // Einladungen mit begrenzter Nutzung verschwinden nach dem letzten Beitritt
    code ??= [...before.keys()].find(c => {
        const old = before.get(c);
        return !now.has(c) && old.maxUses && old.uses === old.maxUses - 1 && (!old.deletedAt || Date.now() - old.deletedAt < 15000);
    });
    const found = code === undefined ? null : { code, inviterId: (now.get(code) || before.get(code)).inviterId };
    if (more) {
        // Der nächste wartende Beitritt soll seinen Zähler noch finden
        if (code !== undefined) before.set(code, { ...(now.get(code) || before.get(code)), uses: (before.get(code)?.uses ?? 0) + 1 });
    } else known.set(guild.id, now);
    return found;
}

// ===================== BEITRITT & AUSTRITT =====================
const waiting = new Map(); // guildId -> { job, count }: Beitritte nacheinander prüfen
function inOrder(guildId, work) {
    const entry = waiting.get(guildId) || { job: Promise.resolve(), count: 0 };
    waiting.set(guildId, entry);
    entry.count++;
    entry.job = entry.job.catch(() => {}).then(() => work(entry.count > 1)).finally(() => {
        if (--entry.count === 0) waiting.delete(guildId);
    });
    return entry.job;
}

const stats = async (supabase, guildId, userId, limit = 1) =>
    await db(supabase.rpc('invite_stats', { p_guild: guildId, p_user: userId, p_limit: limit })) || [];

async function handleJoin(member, supabase) {
    const { guild, user } = member;
    if (user.bot || !canRead(guild)) return;
    const invite = await inOrder(guild.id, more => detect(guild, more));
    const { invites: s } = await getConfig(supabase, guild.id);
    const [old] = await db(supabase.from('invite_joins').select('*').eq('guild_id', guild.id).eq('user_id', member.id).limit(1));
    if (old) {
        // Wer wiederkommt, zählt weiter für denselben Einlader und nie doppelt
        await db(supabase.from('invite_joins').update({ has_left: false }).eq('guild_id', guild.id).eq('user_id', member.id));
    } else {
        await db(supabase.from('invite_joins').insert({
            guild_id: guild.id, user_id: member.id, inviter_id: invite?.inviterId || null, code: invite?.code.trim() || null,
            fake: invite?.inviterId === member.id || Date.now() - user.createdTimestamp < s.minAge * DAY
        }));
    }
    const channel = guild.channels.cache.get(s.channel);
    if (!channel) return;
    const inviter = old ? old.inviter_id : invite?.inviterId;
    const [own] = inviter ? await stats(supabase, guild.id, inviter) : [];
    const text = inviter ? `invited by <@${inviter}> (**${own?.total || 0}** invites)`
        : invite?.code === VANITY ? 'joined with the server link' : 'I could not see who invited them';
    await channel.send({ content: `📥 ${member} (${escapeMarkdown(user.username)}) – ${text}${old ? ' • was here before' : ''}`, allowedMentions: { parse: [] } }).catch(() => {});
}

const handleLeave = (member, supabase) => db(supabase.from('invite_joins').update({ has_left: true })
    .eq('guild_id', member.guild.id).eq('user_id', member.id));

// ===================== BELOHNUNG =====================
let paying = false;
async function confirmJoins(client, supabase) {
    if (paying) return;
    paying = true;
    try {
        const rows = await db(supabase.from('invite_joins').select('guild_id, user_id, inviter_id, fake').eq('confirmed', false).eq('has_left', false)
            .lte('joined_at', new Date(Date.now() - DAY).toISOString()).order('joined_at', { ascending: true }).limit(200));
        for (const row of rows) {
            // Nur wer den Eintrag selbst umstellt, zahlt aus. So gibt es nie doppelt Münzen.
            const mine = await db(supabase.from('invite_joins').update({ confirmed: true })
                .eq('guild_id', row.guild_id).eq('user_id', row.user_id).eq('confirmed', false).eq('has_left', false).select());
            const guild = client.guilds.cache.get(row.guild_id);
            if (!mine.length || !guild || !row.inviter_id || row.fake) continue;
            try {
                const { invites: s } = await getConfig(supabase, guild.id);
                if (s.coins) await changeCoins(supabase, guild.id, row.inviter_id, s.coins);
                if (s.roles.length) await giveRoles(guild, supabase, row.inviter_id, s);
            } catch (error) {
                console.error('Einladungs-Belohnung:', error.message);
            }
        }
    } finally {
        paying = false;
    }
}

async function giveRoles(guild, supabase, userId, s) {
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) return;
    const [own] = await stats(supabase, guild.id, userId);
    const earned = s.roles.filter(r => (own?.confirmed || 0) >= r.count).map(r => guild.roles.cache.get(r.role))
        .filter(r => r?.editable && !isDangerousRole(r) && !member.roles.cache.has(r.id));
    if (earned.length) await member.roles.add(earned, 'Invite reward');
}

function init(client, supabase) {
    const safe = work => (...args) => work(...args).catch(error => console.error('Einladungen:', error.message));
    const load = safe(async guild => { if (canRead(guild)) known.set(guild.id, await readInvites(guild)); });
    client.once(Events.ClientReady, async () => {
        for (const guild of client.guilds.cache.values()) await load(guild);
        const pay = safe(() => confirmJoins(client, supabase));
        pay();
        setInterval(pay, 10 * 60000).unref();
    });
    client.on(Events.GuildCreate, load);
    client.on(Events.GuildDelete, guild => known.delete(guild.id));
    client.on(Events.InviteCreate, invite => known.get(invite.guild?.id)?.set(invite.code,
        { uses: invite.uses || 0, maxUses: invite.maxUses || 0, inviterId: invite.inviterId || invite.inviter?.id || null }));
    client.on(Events.InviteDelete, invite => {
        const entry = known.get(invite.guild?.id)?.get(invite.code);
        if (entry) entry.deletedAt = Date.now();
    });
    client.on(Events.GuildMemberAdd, safe(member => handleJoin(member, supabase)));
    client.on(Events.GuildMemberRemove, safe(member => handleLeave(member, supabase)));
}

// ===================== BEFEHLE =====================
const settingsText = s => [
    `Channel: ${s.channel ? `<#${s.channel}>` : 'off'}`, `Coins per invite: **${s.coins || 'off'}**`, `Accounts must be at least **${s.minAge}** days old to count`,
    `Roles: ${s.roles.map(r => `**${r.count}** → <@&${r.role}>`).join(', ') || 'none'}`, '-# Rewards are given after the invited person stayed for one day.'
].join('\n');
const HELP = [
    '`!invites [@User]` • `!invites top` • `!inviter @User`', '**Administrators:**',
    '`!invites channel #channel|off` – announce every join', '`!invites coins <amount|off>` • `!invites age <days>`',
    '`!invites role <invites> @Role` • `!invites role <invites> off`', '`!invites bonus @User <amount>` – e.g. 5 or -5'
].join('\n');

const ADMIN = {
    channel(message, args, save) {
        const channel = message.mentions.channels.first();
        const off = args[0]?.toLowerCase() === 'off';
        if (!off && !channel?.isTextBased()) return usage(message, '!invites channel #channel|off');
        return save(s => { s.channel = off ? null : channel.id; });
    },
    coins(message, args, save) {
        const amount = args[0]?.toLowerCase() === 'off' ? 0 : /^\d{1,6}$/.test(args[0] || '') ? Number(args[0]) : null;
        return amount === null ? usage(message, '!invites coins <amount|off>') : save(s => { s.coins = amount; });
    },
    age(message, args, save) {
        const days = /^\d{1,3}$/.test(args[0] || '') ? Number(args[0]) : null;
        return days === null ? usage(message, '!invites age <0-999 days>') : save(s => { s.minAge = days; });
    },
    role(message, args, save) {
        const count = /^\d{1,4}$/.test(args[0] || '') ? Number(args[0]) : 0;
        const off = args[1]?.toLowerCase() === 'off';
        const role = message.mentions.roles.first();
        if (!count || (!off && !role)) return usage(message, '!invites role <invites> @Role|off');
        if (!off && (!canManageRole(message, role) || isDangerousRole(role))) return reply(message, 'error', 'Not Allowed', 'This role is too high, managed or has moderator permissions.');
        return save(s => {
            s.roles = s.roles.filter(r => r.count !== count);
            if (!off) s.roles = [...s.roles, { count, role: role.id }].sort((a, b) => a.count - b.count).slice(0, 20);
        });
    },
    async bonus(message, args, save, supabase) {
        const id = parseId(args[0]);
        const amount = /^-?\d{1,4}$/.test(args[1] || '') ? Number(args[1]) : 0;
        if (!id || !amount) return usage(message, '!invites bonus @User <amount>');
        await db(supabase.rpc('add_invite_bonus', { p_guild: message.guild.id, p_user: id, p_amount: amount }));
        const [own] = await stats(supabase, message.guild.id, id);
        return reply(message, 'success', 'Invites', `<@${id}> has **${own?.total || 0}** invites now.`);
    }
};

async function top(message, supabase) {
    const rows = (await stats(supabase, message.guild.id, null, 15)).filter(r => r.total > 0);
    return reply(message, 'info', 'Top Inviters', rows.map((r, i) =>
        `${['🥇', '🥈', '🥉'][i] || `**${i + 1}.**`} <@${r.user_id}> • **${r.total}** invites`).join('\n') || 'Nobody has invited anyone yet.');
}

async function invites(message, args, supabase) {
    const action = args[0]?.toLowerCase();
    if (action === 'top') return top(message, supabase);
    if (action === 'help') return reply(message, 'info', 'Invites', HELP);
    if (Object.hasOwn(ADMIN, action || '') || action === 'settings') {
        if (!message.member.permissions.has('Administrator')) return reply(message, 'error', 'Not Allowed', 'Only administrators can change this.');
        if (action === 'settings') return reply(message, 'info', 'Invite Settings', `${settingsText((await getConfig(supabase, message.guild.id)).invites)}\n\n${HELP}`);
        const save = edit => change(message, supabase, reply, 'Invites Saved', config => { edit(config.invites); return settingsText(config.invites); });
        return ADMIN[action](message, args.slice(1), save, supabase);
    }
    const id = action ? parseId(args[0]) : message.author.id;
    if (!id) return usage(message, '!invites [@User]  •  !invites top  •  !invites help');
    const [own] = await stats(supabase, message.guild.id, id);
    const s = own || { total: 0, active: 0, gone: 0, fake: 0, bonus: 0 };
    return reply(message, 'info', 'Invites', `<@${id}> has **${s.total}** invites\n✅ ${s.active} stayed • 📤 ${s.gone} left • 🚫 ${s.fake} too new${s.bonus ? ` • 🎁 ${s.bonus} bonus` : ''}` +
        (canRead(message.guild) ? '' : '\n⚠️ I need **Manage Server** to see new invites.'));
}

async function inviter(message, args, supabase) {
    const id = args[0] ? parseId(args[0]) : message.author.id;
    if (!id) return usage(message, '!inviter @User');
    const [row] = await db(supabase.from('invite_joins').select('*').eq('guild_id', message.guild.id).eq('user_id', id).limit(1));
    return reply(message, 'info', 'Inviter', !row ? `I do not know this about <@${id}>. I only count since I am tracking invites.`
        : row.inviter_id ? `<@${id}> was invited by <@${row.inviter_id}> • <t:${Math.floor(new Date(row.joined_at) / 1000)}:R>`
            : row.code === VANITY.trim() ? `<@${id}> joined with the server link.` : `I could not see who invited <@${id}>.`);
}

const command = (description, aliases, execute) => ({
    description, aliases, category: 'Server',
    async execute(message, args, { supabase }) {
        try {
            return await execute(message, args, supabase);
        } catch (error) {
            console.error('Einladungen:', error.message);
            return reply(message, 'error', 'Not Available', 'Did an admin run `supabase/invites.sql`?');
        }
    }
});
const subCommands = {
    invites: command('Show invites, see !invites help', ['invite', 'einladungen'], invites),
    inviter: command('Show who invited a member', ['invitedby'], inviter),
    invitetop: command('Show the top inviters', ['topinvites', 'inviteleaderboard'], (message, args, supabase) => top(message, supabase))
};

module.exports = { category: 'Server', subCommands, init, confirmJoins, stats };
