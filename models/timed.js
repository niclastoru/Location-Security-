// Bann und Rolle auf Zeit
const { Events } = require('discord.js');
const { db } = require('../lib/db');
const { canManageRole } = require('../lib/permissions');
const { parseDuration, formatDuration } = require('../lib/duration');
const { tempBan, saveTemp, clearTemp } = require('../lib/bans');
const { mod, reply, usage, parseId, getTarget, reasonFrom, logModAction, getHardBan } = require('./moderation');

const unavailable = message => reply(message, 'error', 'Not Available', 'It could not be saved, so nothing was changed. Did an admin run `supabase/mod_tools.sql`?');

// ===================== ABLAUF =====================
const GONE = [10007, 10011, 10013, 10026]; // Mitglied, Rolle, Nutzer oder Bann gibt es nicht mehr
async function finish(guild, row, supabase) {
    if (row.kind === 'ban') {
        if (!await getHardBan(supabase, guild.id, row.user_id).catch(() => null)) await guild.members.unban(row.user_id, 'Temporary ban is over');
    } else {
        const member = await guild.members.fetch(row.user_id);
        if (member.roles.cache.has(row.role_id)) await member.roles.remove(row.role_id, 'Temporary role is over');
    }
}

let running = false;
async function tick(client, supabase) {
    if (running) return;
    running = true;
    try {
        const rows = await db(supabase.from('temp_actions').select('*').lte('ends_at', new Date().toISOString())
            .order('ends_at', { ascending: true }).limit(100));
        for (const row of rows) {
            const guild = client.guilds.cache.get(row.guild_id);
            if (guild && !guild.available) continue; // Störung bei Discord, später noch einmal
            try {
                if (guild) await finish(guild, row, supabase);
            } catch (error) {
                if (!GONE.includes(error.code)) {
                    console.error(`Auf Zeit (${row.kind}):`, error.message);
                    // später noch einmal versuchen, ohne die anderen aufzuhalten
                    await saveTemp(supabase, row.guild_id, row.user_id, row.kind, Date.now() + 10 * 60000, row.role_id);
                    continue;
                }
            }
            await clearTemp(supabase, row.guild_id, row.user_id, row.kind, row.role_id);
        }
    } finally {
        running = false;
    }
}

function init(client, supabase) {
    let warned = false;
    const run = () => tick(client, supabase).then(() => { warned = false; }, error => {
        if (!warned) console.error('Auf Zeit:', error.message); // nicht alle 30 Sekunden dieselbe Meldung
        warned = true;
    });
    client.once(Events.ClientReady, () => {
        run();
        setInterval(run, 30000).unref();
    });
    // Von Hand entbannt: Der alte Termin darf einen späteren Bann nicht aufheben
    client.on(Events.GuildBanRemove, ban => clearTemp(supabase, ban.guild.id, ban.user.id, 'ban').catch(() => {}));
}

// ===================== COMMANDS =====================
const subCommands = {
    tempban: mod('BanMembers', 'Ban a user for some time', async (message, args, { supabase }) => {
        const help = '!tempban @User <30m|12h|7d|2w> [Reason]';
        const id = parseId(args[0]);
        const ms = parseDuration(args[1]);
        if (!id || !ms) return usage(message, help);
        const inGuild = await message.guild.members.fetch(id).catch(() => null);
        if (inGuild && !await getTarget(message, args[0], help)) return;
        if (id === message.author.id || id === message.client.user.id || (inGuild && !inGuild.bannable)) return reply(message, 'error', 'Cannot Ban', 'My role is too low or this user is not allowed.');
        if (!inGuild && await message.guild.bans.fetch(id).catch(() => null)) return reply(message, 'error', 'Already Banned', 'Unban this user first.');
        const user = await message.client.users.fetch(id).catch(() => null);
        if (!user) return reply(message, 'error', 'Not Found', 'This user does not exist.');
        const reason = reasonFrom(args, 2);
        const until = Date.now() + ms;
        try {
            await tempBan(supabase, message.guild, id, until, { reason, by: message.author.tag });
        } catch (error) {
            console.error('Tempban:', error.message);
            return error.code ? reply(message, 'error', 'Cannot Ban', error.message) : unavailable(message);
        }
        await logModAction(supabase, message, id, 'tempban', reason, { target_tag: user.tag, duration: formatDuration(ms) });
        return reply(message, 'success', 'User Banned', `**${user.tag}** until <t:${Math.floor(until / 1000)}:f>\n**Reason:** ${reason}`);
    }, ['tban']),

    temprole: mod('ManageRoles', 'Give a role for some time', async (message, args, { supabase }) => {
        const help = '!temprole @User <30m|12h|7d|2w> @Role';
        const id = parseId(args[0]);
        const ms = parseDuration(args[1]);
        const query = args.slice(2).join(' ').toLowerCase();
        const roleId = query.match(/^(?:<@&)?(\d{17,20})>?$/)?.[1];
        const role = query && message.guild.roles.cache.find(r => r.id === roleId || r.name.toLowerCase() === query);
        const member = id && await message.guild.members.fetch(id).catch(() => null);
        if (!member || !ms || !role) return usage(message, help);
        if (!canManageRole(message, role)) return reply(message, 'error', 'Not Allowed', 'This role is managed or too high.');
        const until = Date.now() + ms;
        const had = member.roles.cache.has(role.id);
        try {
            await saveTemp(supabase, message.guild.id, id, 'role', until, role.id);
        } catch (error) {
            console.error('Temprole:', error.message);
            return unavailable(message);
        }
        try {
            if (!had) await member.roles.add(role, `Temporary role by ${message.author.tag}`);
        } catch (error) {
            await clearTemp(supabase, message.guild.id, id, 'role', role.id).catch(() => {});
            throw error;
        }
        await logModAction(supabase, message, id, 'temprole', role.name, { duration: formatDuration(ms) });
        return reply(message, 'success', 'Temporary Role', `${member} ${had ? 'keeps' : 'has'} ${role} until <t:${Math.floor(until / 1000)}:f>.`);
    }, ['trole'])
};

module.exports = { category: 'Moderation', subCommands, init, tick };
