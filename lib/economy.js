// Gemeinsame Teile von Casino und Economy. Spielgeld ohne echten Wert.
// Tabellen und Buchungen: supabase/economy_cases.sql und supabase/economy_shop.sql
const { ContainerBuilder, TextDisplayBuilder, MessageFlags } = require('discord.js');
const { db } = require('./db');

const COLORS = { win: 0x57F287, lose: 0xED4245, info: 0xFEE75C };
const format = value => Number(value).toLocaleString('en-US');
const money = value => `🪙 **${format(value)}**`;

function card(type, title, body, buttons) {
    const box = new ContainerBuilder().setAccentColor(COLORS[type])
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${title}\n${body}`.slice(0, 3900)));
    if (buttons) box.addActionRowComponents(buttons);
    return { components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
const reply = (message, ...args) => message.reply(card(...args));
const fail = (message, body, title = '❌ Casino') => reply(message, 'lose', title, body);

// ===================== KONTO =====================
const change = (supabase, guildId, userId, delta) =>
    db(supabase.rpc('change_coins', { p_guild: guildId, p_user: userId, p_delta: delta }));
const pay = (supabase, guildId, from, to, amount) =>
    db(supabase.rpc('pay_coins', { p_guild: guildId, p_from: from, p_to: to, p_amount: amount }));
const moveToBank = (supabase, guildId, userId, amount) =>
    db(supabase.rpc('move_to_bank', { p_guild: guildId, p_user: userId, p_amount: amount }));
const getAccount = async (supabase, guildId, userId) =>
    (await db(supabase.from('economy').select('*').eq('guild_id', guildId).eq('user_id', userId).limit(1)))[0];

// null = darf loslegen, sonst Sekunden-Zeitstempel, ab dem es wieder geht
async function startCooldown(supabase, message, kind, seconds) {
    const ready = await db(supabase.rpc('start_cooldown', {
        p_guild: message.guild.id, p_user: message.author.id, p_kind: kind, p_seconds: seconds
    }));
    return ready && Math.ceil(new Date(ready).getTime() / 1000);
}

// Datenbankfehler sollen eine verständliche Antwort geben
const command = (category, description, aliases, execute, permissions) => ({
    description, aliases, category, permissions,
    async execute(message, args, { supabase }) {
        try {
            return await execute(message, args, supabase);
        } catch (error) {
            console.error(`${category}:`, error.message);
            return fail(message, 'This is not available. Did an admin run `supabase/economy_cases.sql` and `supabase/economy_shop.sql`?', `❌ ${category}`);
        }
    }
});

module.exports = { format, money, card, reply, fail, change, pay, moveToBank, getAccount, startCooldown, command };
