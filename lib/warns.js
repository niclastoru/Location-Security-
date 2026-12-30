// Verwarnung speichern und die eingestellte Stufe anwenden (!warnpunish)
const { db } = require('./db');
const { getConfig } = require('./mod-config');
const { banUser, tempBan } = require('./bans');
const { formatDuration } = require('./duration');

const describeStep = step => `**${step.count}** warnings → **${step.action}**${step.ms ? ` (${formatDuration(step.ms)})` : ''}`;

async function applyStep(supabase, guild, member, step, by) {
    const reason = `${step.count} warnings`;
    if (step.action === 'timeout') return member.timeout(step.ms, reason);
    if (step.action === 'kick') return member.kick(reason);
    // damit Anti-Nuke auch Banns zählt, die jemand über Verwarnungen auslöst
    require('../models/antinuke').noteAction(guild.id, by.id, 'ban', member.id);
    return step.ms ? tempBan(supabase, guild, member.id, Date.now() + step.ms, { reason, by: by.tag })
        : banUser(supabase, guild, member.id, { reason, by: by.tag });
}

const queues = new Map(); // gleichzeitige Verwarnungen dürfen keine Stufe überspringen
function addWarn(supabase, { guild, member, by, reason, log }) {
    const key = `${guild.id}:${member.id}`;
    const job = (queues.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
        await db(supabase.from('warns').insert({ user_id: member.id, moderator_id: by.id, reason, guild_id: guild.id }));
        await log('warn', reason);
        const total = (await db(supabase.from('warns').select('user_id').eq('user_id', member.id).eq('guild_id', guild.id))).length;
        const config = await getConfig(supabase, guild.id).catch(() => null);
        const step = config?.warnSteps.find(s => s.count === total);
        if (!step) return { total, result: null };
        try {
            await applyStep(supabase, guild, member, step, by);
            await log(step.action === 'ban' && step.ms ? 'tempban' : step.action, `${total} warnings`);
            return { total, result: `⚖️ Automatic punishment: ${describeStep(step)}` };
        } catch (error) {
            console.error('Warnstufe:', error.message);
            return { total, result: `⚠️ Automatic punishment **${step.action}** failed. Is my role high enough?` };
        }
    });
    queues.set(key, job);
    const clean = () => { if (queues.get(key) === job) queues.delete(key); };
    job.then(clean, clean);
    return job;
}

module.exports = { addWarn, describeStep };
