// !deletemydata: löscht, was Akhi über einen selbst gespeichert hat. Strafen und Team-Daten bleiben, sonst könnte man sie so loswerden.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events } = require('discord.js');
const { db } = require('../lib/db');
const { card } = require('../lib/confirm');
const { restartVoice } = require('./stats');

const BLUE = 0x5865F2, GREEN = 0x57F287, RED = 0xED4245, YELLOW = 0xFEE75C;
const HOUR = 3600000;
const WAIT = 24 * 3600; // sonst holt man sich !daily immer wieder
const KEPT = [
    '**What stays:** warnings, bans and moderation cases, tickets, team records, how you joined, booster roles, giveaways you entered and server backups. Your server team needs them.',
    'In the friend finder, only your age group stays, to protect younger members. Open match chats stay too.'
].join('\n');

// Supabase oder Postgres: diese Tabelle gibt es nicht, also ist dort auch nichts gespeichert
const noTable = error => /could not find the table|relation .* does not exist/i.test(error.message);

// guildId leer = auf allen Servern. Ergebnis: Namen der Teile, die nicht geklappt haben
async function deleteData(client, supabase, userId, guildId) {
    const only = query => (guildId ? query.eq('guild_id', guildId) : query);
    const remove = (table, column = 'user_id') => () => db(only(supabase.from(table).delete().eq(column, userId)));
    const change = (table, values, column = 'user_id') => () => db(only(supabase.from(table).update(values).eq(column, userId)));
    const steps = [
        ['Levels', remove('user_levels')],
        ['Messages', remove('message_stats')], ['Voice time', remove('voice_stats')], ['Counting', remove('counting_stats')],
        ['Coins', remove('economy')],
        ['Cooldowns', () => db(only(supabase.from('economy_cooldowns').delete().eq('user_id', userId).neq('kind', 'privacy')))],
        ['Profile card', remove('profile_cards')],
        ['Marriage', remove('marriages')], ['Marriage', remove('marriages', 'partner_id')],
        ['AFK', remove('afk_users')],
        ['Quotes', remove('quote_gallery')], ['Quotes', change('quote_gallery', { quoted_by: '' }, 'quoted_by')],
        ['Likes', () => removeLikes(supabase, userId, guildId)],
        ['Friend finder', change('match_profiles', { active: false, looking: [], interests: [], about: '' })],
        ['Friend finder', remove('match_choices')],
        ['Invites', change('invite_joins', { inviter_id: null }, 'inviter_id')], ['Invites', remove('invite_bonus')],
        // gilt für alle Server, also nur löschen, wenn alles weg soll
        ['ListenBrainz', () => (guildId ? null : db(supabase.from('listenbrainz_users').delete().eq('user_id', userId)))],
        ['Reminders', () => removeReminders(client, supabase, userId, guildId)]
    ];
    const failed = new Set();
    for (const [name, step] of steps) {
        try {
            await step();
        } catch (error) {
            if (noTable(error)) continue;
            console.error(`Daten löschen (${name}):`, error.message);
            failed.add(name);
        }
    }
    // was der Bot sich nur im Speicher merkt
    for (const [channelId, snipe] of client.snipes) {
        if (snipe.authorId === userId && (!guildId || client.channels.cache.get(channelId)?.guildId === guildId)) client.snipes.delete(channelId);
    }
    restartVoice(userId, guildId);
    return [...failed];
}

async function removeLikes(supabase, userId, guildId) {
    for (const { quote_id: id } of await db(supabase.from('quote_likes').select('quote_id').eq('user_id', userId))) {
        if (guildId && !(await db(supabase.from('quote_gallery').select('id').eq('id', id).eq('guild_id', guildId))).length) continue;
        await db(supabase.rpc('toggle_quote_like', { p_quote: id, p_user: userId })); // zählt die Likes gleich neu
    }
}

// Erinnerungen haben nur einen Kanal. Den Wecker im Speicher stoppt admin.js.
async function removeReminders(client, supabase, userId, guildId) {
    for (const { id, channel_id: channelId } of await db(supabase.from('reminders').select('id, channel_id').eq('user_id', userId))) {
        if (guildId && client.channels.cache.get(channelId)?.guildId !== guildId) continue;
        client.cancelledReminders.add(id);
        await db(supabase.from('reminders').delete().eq('id', id));
    }
}

// null = darf löschen, sonst Zeitstempel. Ohne die Tabelle gibt es auch keine Münzen, die man ausnutzen könnte.
const startWait = (supabase, userId) => db(supabase.rpc('start_cooldown', { p_guild: 'all', p_user: userId, p_kind: 'privacy', p_seconds: WAIT })).catch(() => null);
const endWait = (supabase, userId) => db(supabase.from('economy_cooldowns').delete().eq('user_id', userId).eq('kind', 'privacy')).catch(() => {});

const busy = new Set();
async function deleteMyData(message, args, { client, supabase }) {
    const { author, guild } = message;
    const button = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
    const sent = await message.reply(card(YELLOW, [
        '## 🗑️ Delete my data',
        '**What gets deleted:** level and XP, coins and bank, message and voice statistics, counting, profile card, marriage, quotes of you, likes, friend finder, your invite count, AFK and reminders. "On all servers" also removes your ListenBrainz name.',
        '', KEPT, '', '⚠️ **This cannot be undone.** Where should I delete it?'
    ].join('\n'), new ActionRowBuilder().addComponents(
        button('dd_guild', 'Only on this server', ButtonStyle.Danger), button('dd_all', 'On all servers', ButtonStyle.Danger), button('dd_no', 'Cancel', ButtonStyle.Secondary))));
    let click;
    try {
        click = await sent.awaitMessageComponent({ filter: i => i.user.id === author.id, time: 60000 });
    } catch {
        const late = card(RED, '❌ Timed out. Nothing was deleted.');
        return sent.edit(late).catch(() => message.reply(late).catch(() => {})); // private Antworten lassen sich so nicht ändern
    }
    if (click.customId === 'dd_no') return click.update(card(BLUE, '✅ Cancelled. Nothing was deleted.'));
    if (busy.has(author.id)) return click.update(card(YELLOW, '⏳ I am already deleting your data.'));
    busy.add(author.id);
    try {
        await click.update(card(BLUE, '⏳ Deleting…'));
        const ready = await startWait(supabase, author.id);
        if (ready) return await click.editReply(card(YELLOW, `⏳ You can do this once a day. Try again <t:${Math.ceil(new Date(ready).getTime() / 1000)}:R>. Nothing was deleted.`));
        const all = click.customId === 'dd_all';
        const failed = await deleteData(client, supabase, author.id, all ? null : guild.id);
        if (failed.length) {
            await endWait(supabase, author.id); // gleich noch einmal versuchen dürfen
            return await click.editReply(card(RED, `⚠️ **Not everything could be deleted:** ${failed.join(', ')}.\nThe rest is gone. Please try again in a few minutes.`));
        }
        return await click.editReply(card(GREEN, [
            `## ✅ Done\nYour data ${all ? 'on all servers' : `on **${guild.name}**`} was deleted.`, '', KEPT, '',
            '-# If you keep using a server with me, new levels and statistics are counted from zero. I remember for one day that you used this command, so nobody can use it to cheat with coins. Messages I already sent to Discord stay there.'
        ].join('\n')));
    } finally {
        busy.delete(author.id);
    }
}

function init(client, supabase) {
    client.cancelledReminders = new Set();
    const cleanUp = () => db(supabase.from('economy_cooldowns').delete().eq('kind', 'privacy').lte('ready_at', new Date().toISOString())).catch(() => {});
    client.once(Events.ClientReady, () => {
        cleanUp();
        setInterval(cleanUp, HOUR).unref();
    });
}

module.exports = {
    category: 'Utility', init, deleteData,
    subCommands: { deletemydata: { aliases: ['deletedata', 'gdpr'], category: 'Utility', description: 'Delete what I saved about you', execute: deleteMyData } }
};
