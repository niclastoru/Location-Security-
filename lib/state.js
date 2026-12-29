const { randomUUID } = require('crypto');
const { db } = require('./db');

// Zustand, der Neustarts überleben soll (Tabellen: supabase/bot_state.sql).
// Fehlen die Tabellen, läuft der Bot weiter und merkt sich alles nur bis zum Neustart.
async function attempt(what, query) {
    try {
        return await db(query);
    } catch (error) {
        console.warn(`⚠️ ${what} nicht dauerhaft gespeichert/geladen (supabase/bot_state.sql ausgeführt?): ${error.message}`);
        return null;
    }
}

// ===================== DEAKTIVIERTE BEFEHLE =====================
const loadDisabled = async supabase =>
    await attempt('Deaktivierte Befehle', supabase.from('disabled_commands').select('guild_id, command')) || [];

async function saveDisabled(supabase, guildId, names, disabled) {
    await attempt('Deaktivierte Befehle', supabase.from('disabled_commands').delete().eq('guild_id', guildId).in('command', names));
    if (disabled) await attempt('Deaktivierte Befehle', supabase.from('disabled_commands').insert({ guild_id: guildId, command: names[0] }));
}

// ===================== STICKY =====================
const loadStickies = async supabase =>
    await attempt('Sticky-Nachrichten', supabase.from('sticky_messages').select('channel_id, content')) || [];

async function saveSticky(supabase, guildId, channelId, content) {
    await attempt('Sticky-Nachrichten', supabase.from('sticky_messages').delete().eq('channel_id', channelId));
    if (content) await attempt('Sticky-Nachrichten', supabase.from('sticky_messages').insert({ guild_id: guildId, channel_id: channelId, content }));
}

// ===================== ERINNERUNGEN =====================
const loadReminders = async supabase =>
    await attempt('Erinnerungen', supabase.from('reminders').select('*')) || [];

async function addReminder(supabase, reminder) {
    const row = { id: randomUUID(), ...reminder };
    await attempt('Erinnerungen', supabase.from('reminders').insert(row));
    return row;
}
const deleteReminder = (supabase, id) =>
    attempt('Erinnerungen', supabase.from('reminders').delete().eq('id', id));

module.exports = {
    loadDisabled, saveDisabled, loadStickies, saveSticky, loadReminders, addReminder, deleteReminder
};
