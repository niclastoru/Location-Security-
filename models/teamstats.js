// Übersicht: Wer im Team hat wie viel gemacht? Auf Wunsch jeden Montag als Bericht.
const { Events } = require('discord.js');
const { db } = require('../lib/db');
const { getConfig, updateConfig, change } = require('../lib/mod-config');
const { card } = require('../lib/confirm');
const { reply, usage } = require('./moderation');

const MAX_ROWS = 10000;
const COUNTED = ['warn', 'timeout', 'kick', 'ban', 'tempban', 'softban', 'hardban', 'jail', 'imagemute', 'reactionmute', 'purge'];

async function readAll(build) {
    const rows = [];
    for (let from = 0; from < MAX_ROWS; from += 1000) {
        const page = await db(build().range(from, from + 999));
        rows.push(...page);
        if (page.length < 1000) break;
    }
    return rows;
}

async function overview(guild, supabase, days) {
    const since = new Date(Date.now() - days * 864e5).toISOString();
    const [cases, tickets] = await Promise.all([
        readAll(() => supabase.from('mod_logs').select('moderator_id, action').eq('guild_id', guild.id).gte('created_at', since).in('action', COUNTED).order('case_id', { ascending: true })),
        // ohne Ticket-System zeigt die Übersicht nur die Fälle
        readAll(() => supabase.from('tickets').select('claimed_by').eq('guild_id', guild.id).gte('claimed_at', since).order('claimed_at', { ascending: true }))
            .catch(error => { console.error('Teamstats Tickets:', error.message); return []; })
    ]);
    const team = new Map();
    const entry = id => team.get(id) || team.set(id, { cases: 0, tickets: 0, actions: {} }).get(id);
    for (const { moderator_id: id, action } of cases) {
        if (id === guild.client.user.id) continue; // AutoMod
        entry(id).cases++;
        entry(id).actions[action] = (entry(id).actions[action] || 0) + 1;
    }
    for (const { claimed_by: id } of tickets) if (id) entry(id).tickets++;
    const ranked = [...team].sort(([, a], [, b]) => b.cases + b.tickets - a.cases - a.tickets).slice(0, 20);
    return ranked.map(([id, t], i) => {
        const details = Object.entries(t.actions).sort((a, b) => b[1] - a[1]).map(([a, n]) => `${n}× ${a}`).join(', ');
        return `${['🥇', '🥈', '🥉'][i] || `**${i + 1}.**`} <@${id}> • **${t.cases}** cases • **${t.tickets}** tickets${details ? `\n-# ${details}` : ''}`;
    }).join('\n') || 'Nobody did anything in this time.';
}

async function teamstats(message, args, { supabase }) {
    const { guild } = message;
    if (args[0]?.toLowerCase() === 'report') {
        const channel = message.mentions.channels.first();
        if (args[1]?.toLowerCase() === 'off') return change(message, supabase, reply, 'Team Report', config => { config.report = null; return 'The weekly report is off.'; });
        if (!channel?.isTextBased()) return usage(message, '!teamstats report #channel|off');
        return change(message, supabase, reply, 'Team Report', config => { config.report = channel.id; return `Every Monday I post the overview in ${channel}.`; });
    }
    const days = args[0] === undefined ? 7 : /^\d{1,3}$/.test(args[0]) ? Number(args[0]) : 0;
    if (days < 1 || days > 365) return usage(message, '!teamstats [1-365 days]  •  !teamstats report #channel|off');
    try {
        return await reply(message, 'info', `Team Stats (${days} days)`, await overview(guild, supabase, days));
    } catch (error) {
        console.error('Teamstats:', error.message);
        return reply(message, 'error', 'Not Available', 'Did an admin run `supabase/economy_cases.sql`?');
    }
}

async function sendReports(client, supabase, now = new Date()) {
    if (now.getUTCDay() !== 1 || now.getUTCHours() < 8) return;
    const today = now.toISOString().slice(0, 10);
    const rows = await db(supabase.from('mod_config').select('guild_id').not('config->report', 'eq', 'null').limit(1000));
    for (const { guild_id: id } of rows) {
        const guild = client.guilds.cache.get(id);
        try {
            const config = guild && await getConfig(supabase, id);
            const channel = guild?.channels.cache.get(config?.report);
            if (!channel || config.reportSent === today) continue;
            const text = await overview(guild, supabase, 7);
            // erst merken, damit ein Neustart keinen zweiten Bericht schickt
            await updateConfig(supabase, id, c => { c.reportSent = today; });
            await channel.send(card(0x5865F2, `## 📊 Team report of the last 7 days\n${text}`));
        } catch (error) {
            console.error('Team-Bericht:', error.message);
        }
    }
}

function init(client, supabase) {
    const run = () => sendReports(client, supabase).catch(error => console.error('Team-Bericht:', error.message));
    client.once(Events.ClientReady, () => {
        run();
        setInterval(run, 30 * 60000).unref();
    });
}

const subCommands = {
    teamstats: { aliases: ['teamreport', 'staffstats'], category: 'Admin', permissions: 'Administrator', description: 'Show what every moderator did', execute: teamstats }
};

module.exports = { category: 'Admin', subCommands, init, sendReports };
