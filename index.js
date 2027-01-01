require('dotenv').config();
const {
    Client, GatewayIntentBits, Partials, Events, Collection, ChannelType, PermissionFlagsBits,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, TextDisplayBuilder,
    SeparatorBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags
} = require('discord.js');
const { createClient } = require('@supabase/supabase-js');
const ws = require('ws'); // WebSocket für Node 20
const fs = require('fs');
const path = require('path');
const { db, saveRow } = require('./lib/db');
const { loadDisabled } = require('./lib/state');
const { startWeb } = require('./lib/web');

const languages = { de: require('./languages/de.js'), en: require('./languages/en.js') };

const { vmCache, handleVoiceMasterButton, handleJoinToCreate } = require('./models/voicemaster');
const { handleGiveawayReaction } = require('./models/giveaway');
const { logEvent } = require('./models/logs');
const { handleLevelingMessage } = require('./models/leveling');
const { handleAfkReturn } = require('./models/misc');
const { handleBoosterUpdate } = require('./models/booster');
const { trackMessage, trackVoiceStart, trackVoiceEnd } = require('./models/stats');
const { handleStarReaction, handleMessageDelete } = require('./models/starboard');
const { handleCountingMessage } = require('./models/counting');
const { handleGameButtons } = require('./models/games');
const { noteCommand } = require('./models/antinuke');
const automod = require('./models/automod');
const modrole = require('./models/modrole');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY, {
    realtime: { transport: ws }
});

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildPresences,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.GuildModeration,  // Ban-Logs
        GatewayIntentBits.GuildExpressions, // Emoji-Logs
        GatewayIntentBits.GuildInvites,     // Invite-Logs
        GatewayIntentBits.DirectMessages    // Modmail
    ],
    // nötig für Reaktionen auf alte Nachrichten und Austritte nicht gecachter Nutzer
    partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User, Partials.GuildMember],
    // niemals @everyone, @here oder Rollen pingen, außer eine Nachricht erlaubt es ausdrücklich
    allowedMentions: { parse: ['users'], repliedUser: true }
});

client.setMaxListeners(50); // viele Dateien hören auf dieselben Ereignisse
client.commands = new Collection();
client.categories = new Collection();
client.prefixes = new Map();
client.languages = new Map();
client.snipes = new Map();
client.disabledCommands = new Map(); // guildId -> Set von Befehlen
client.wordfilters = new Map();
client.blacklist = new Set(); // Nutzer, die den Bot nicht benutzen dürfen

// Ein Fehler in einem Event darf die anderen nicht stoppen
const on = (event, handler) => client.on(event, async (...args) => {
    try {
        await handler(...args);
    } catch (error) {
        console.error(`[${event}]`, error);
    }
});

// ========== EMBED HELPER (werden von anderen Dateien genutzt) ==========
const STYLE = {
    success: [0x00FF00, '✅'], error: [0xFF0000, '❌'],
    info: [0x0099FF, 'ℹ️'], warn: [0xFFA500, '⚠️']
};
const makeEmbed = (type, title, description) => {
    const [color, icon] = STYLE[type] || STYLE.info;
    return { color, title: `${icon} ${title}`, description, timestamp: new Date().toISOString() };
};
global.embed = Object.fromEntries(Object.keys(STYLE).map(t => [t, (title, desc) => makeEmbed(t, title, desc)]));

// ========== CONTAINER HELPER ==========
const text = content => new TextDisplayBuilder().setContent(content);
const container = (color, content) => new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(text(content));
const v2 = (box, extraFlags = 0) => ({
    components: [box],
    flags: MessageFlags.IsComponentsV2 | extraFlags,
    allowedMentions: { parse: ['users'] }
});
const notice = (type, content) => v2(container(STYLE[type][0], `${STYLE[type][1]} ${content}`));

// ========== SPRACHE & PREFIX ==========
async function getLanguage(guildId) {
    if (!guildId) return 'de';
    if (client.languages.has(guildId)) return client.languages.get(guildId);
    const { data, error } = await supabase.from('server_languages').select('language').eq('guild_id', guildId).maybeSingle();
    if (error) return 'de'; // nicht cachen, beim nächsten Mal neu versuchen
    const lang = data?.language || 'de';
    client.languages.set(guildId, lang);
    return lang;
}

global.t = async (guildId, key, replacements = {}) => {
    const lang = await getLanguage(guildId);
    let result = languages[lang]?.[key] || languages.de[key] || key;
    for (const [k, v] of Object.entries(replacements)) result = result.replaceAll(`{${k}}`, () => String(v));
    return result;
};

global.tEmbed = async (guildId, type, titleKey, descKey, replacements = {}) =>
    makeEmbed(type, await global.t(guildId, titleKey, replacements), await global.t(guildId, descKey, replacements));

async function getPrefix(guildId) {
    if (client.prefixes.has(guildId)) return client.prefixes.get(guildId);
    const { data, error } = await supabase.from('custom_prefixes').select('prefix').eq('guild_id', guildId).maybeSingle();
    if (error) return '!'; // nicht cachen, beim nächsten Mal neu versuchen
    const prefix = data?.prefix || '!';
    client.prefixes.set(guildId, prefix);
    return prefix;
}

// ========== COMMAND LOADER ==========
const owners = new Map(); // Befehl -> Datei
function register(name, command, category, file) {
    for (const key of [name, ...(command.aliases || [])]) {
        const existing = client.commands.get(key);
        if (existing && existing !== command) console.warn(`⚠️ Doppelt: ${key} (${owners.get(key)} -> ${file})`);
        owners.set(key, file);
        client.commands.set(key, command);
    }
    if (!client.categories.has(category)) client.categories.set(category, []);
    client.categories.get(category).push({ ...command, name });
}

function loadCommands() {
    const modelsPath = path.join(__dirname, 'models');
    for (const file of fs.readdirSync(modelsPath).filter(f => f.endsWith('.js'))) {
        const mod = require(path.join(modelsPath, file));
        if (mod.subCommands) {
            for (const [name, cmd] of Object.entries(mod.subCommands)) {
                register(name, cmd, cmd.category || mod.category || 'Sonstiges', file);
            }
        } else if (mod.name) {
            register(mod.name, mod, mod.category || 'Sonstiges', file);
        }
        // Module mit eigenen Events starten (z. B. Anti-Nuke)
        if (typeof mod.init === 'function') mod.init(client, supabase);
    }
    console.log(`📦 ${client.commands.size} Befehle/Aliase geladen`);
}
loadCommands();

// ========== READY ==========
client.once(Events.ClientReady, async () => {
    console.log(`✅ ${client.user.tag} ist online auf ${client.guilds.cache.size} Servern`);

    const { data: langs } = await supabase.from('server_languages').select('*');
    langs?.forEach(l => client.languages.set(l.guild_id, l.language));

    const { data: prefixes } = await supabase.from('custom_prefixes').select('*');
    prefixes?.forEach(p => client.prefixes.set(p.guild_id, p.prefix));

    const { data: blacklist, error: blacklistError } = await supabase.from('blacklist').select('user_id');
    if (blacklistError) console.error('Blacklist laden:', blacklistError.message);
    blacklist?.forEach(b => client.blacklist.add(b.user_id));

    for (const { guild_id, command } of await loadDisabled(supabase)) {
        if (!client.commands.has(command)) continue;
        if (!client.disabledCommands.has(guild_id)) client.disabledCommands.set(guild_id, new Set());
        client.disabledCommands.get(guild_id).add(client.commands.get(command));
    }

    // wer beim Start schon im Voice ist, wird ab jetzt gezählt
    for (const guild of client.guilds.cache.values()) {
        for (const state of guild.voiceStates.cache.values()) await trackVoiceStart(state);
    }

    const { data: configs } = await supabase.from('voicemaster_config').select('*');
    for (const cfg of configs || []) {
        const { data: channels } = await supabase.from('voicemaster_channels').select('*').eq('guild_id', cfg.guild_id);
        vmCache.set(cfg.guild_id, {
            jtcChannel: cfg.jtc_channel,
            interfaceChannel: cfg.interface_channel,
            voiceChannels: new Map((channels || []).map(c => [c.channel_id, c.owner_id]))
        });
    }
});

// ========== SERVER-WHITELIST ==========
// Ist die Liste leer, darf jeder Server den Bot nutzen. Bestehende Server bleiben unberührt.
on('guildCreate', async guild => {
    const allowed = await db(supabase.from('guild_whitelist').select('guild_id'));
    if (!allowed.length || allowed.some(g => g.guild_id === guild.id)) return;
    console.log(`Server ${guild.id} ist nicht auf der Whitelist, verlasse ihn`);
    await guild.leave();
});

// ========== WORDFILTER ==========
async function isFiltered(message) {
    if (message.member?.permissions.has(PermissionFlagsBits.ManageMessages)) return false;
    const guildId = message.guild.id;
    if (!client.wordfilters.has(guildId)) {
        const { data, error } = await supabase.from('wordfilter').select('word').eq('guild_id', guildId);
        if (error) return false;
        client.wordfilters.set(guildId, data.map(w => w.word));
    }
    const words = message.content.toLowerCase().split(/[^\p{L}\p{N}]+/u);
    if (!client.wordfilters.get(guildId).some(w => words.includes(w))) return false;
    await message.delete().catch(() => {});
    return true;
}

// ========== BEFEHL AUSFÜHREN ==========
// gilt für Befehle mit Prefix und für Slash-Commands (models/slash.js)
async function runCommand(message, command, commandName, args) {
    if (client.disabledCommands.get(message.guild.id)?.has(command)) {
        return message.reply(notice('warn', 'This command is disabled on this server.'));
    }

    if (command.permissions && !message.member.permissions.has(command.permissions)) {
        const allowed = await modrole.mayUse(message, command, args, supabase);
        if (!allowed.ok) {
            const title = await global.t(message.guild.id, 'no_permission');
            const info = allowed.text || await global.t(message.guild.id, 'error_user_missing_perms', { permissions: command.permissions });
            return message.reply(notice('error', `**${title}**\n${info}`));
        }
    }

    try {
        noteCommand(message, command, args);
        await command.execute(message, args, { client, supabase });
    } catch (error) {
        console.error(`Fehler bei ${commandName}:`, error);
        await message.channel.send(notice('error', await global.t(message.guild.id, 'command_error'))).catch(() => {});
    }
}
client.runCommand = runCommand;
client.isBlockedText = async message => await isFiltered(message) || await automod.checkMessage(message, supabase);

// ========== MESSAGES ==========
on('messageCreate', async message => {
    if (message.author.bot || !message.guild) return;
    if (await isFiltered(message)) return;
    if (await automod.checkMessage(message, supabase).catch(error => console.error('AutoMod:', error.message))) return;

    const results = await Promise.allSettled(
        [trackMessage, handleAfkReturn, handleLevelingMessage, handleCountingMessage]
            .map(async handler => handler(message, supabase))
    );
    results.filter(r => r.status === 'rejected').forEach(r => console.error(r.reason));

    const prefix = await getPrefix(message.guild.id);

    if (!message.content.startsWith(prefix)) {
        if (!message.content || message.content.length > 100) return;
        const { data } = await supabase.from('autoresponder').select('response')
            .eq('guild_id', message.guild.id).eq('trigger', message.content.toLowerCase()).limit(1);
        if (data?.[0]) await message.reply({ content: data[0].response, allowedMentions: { parse: [] } });
        return;
    }

    const args = message.content.slice(prefix.length).trim().split(/ +/);
    const commandName = args.shift().toLowerCase();
    const command = client.commands.get(commandName);
    if (!command || client.blacklist.has(message.author.id)) return;

    await runCommand(message, command, commandName, args);
});

// ========== TICKETS ==========
const ephemeral = (type, content) => {
    const payload = notice(type, content);
    payload.flags |= MessageFlags.Ephemeral;
    return payload;
};
// Mods oder Mitglieder einer Rolle, die im Ticket-Channel freigeschaltet ist
const isStaff = (member, channel) => member.permissions.has(PermissionFlagsBits.ManageChannels) ||
    channel.permissionOverwrites.cache.some(o => o.id !== channel.guild.id &&
        o.allow.has(PermissionFlagsBits.ViewChannel) && member.roles.cache.has(o.id));
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const openingTickets = new Set();
async function handleTicketButton(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    // Doppelklick soll keine zwei Tickets öffnen
    const lock = `${interaction.guild.id}:${interaction.user.id}`;
    if (openingTickets.has(lock)) return interaction.editReply(notice('warn', 'Your ticket is already being created.'));
    openingTickets.add(lock);
    try {
        await openTicket(interaction);
    } finally {
        openingTickets.delete(lock);
    }
}

async function openTicket(interaction) {
    const done = (type, content) => interaction.editReply(notice(type, content));

    const [, type, categoryId] = interaction.customId.split('_');
    const { guild, user } = interaction;
    const category = guild.channels.cache.get(categoryId);
    if (!category) return done('error', 'Category not found! Please contact an admin.');

    const { data: open } = await supabase.from('tickets').select('channel_id')
        .eq('guild_id', guild.id).eq('creator_id', user.id).eq('status', 'open');
    const existing = open?.find(t => guild.channels.cache.has(t.channel_id));
    if (existing) return done('warn', `You already have a ticket: <#${existing.channel_id}>`);

    const { data: counter } = await supabase.from('ticket_counter').select('counter')
        .eq('guild_id', guild.id).maybeSingle();
    const number = counter?.counter || 1;
    await saveRow(supabase, 'ticket_counter', ['guild_id'], { guild_id: guild.id, counter: number + 1 });

    const { data: panel } = await supabase.from('ticket_panels').select('support_role_id')
        .eq('guild_id', guild.id).eq('message_id', interaction.message.id).maybeSingle();
    const supportRole = guild.roles.cache.get(panel?.support_role_id);

    const access = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles];
    const channel = await guild.channels.create({
        name: `ticket-${type}-${number}`,
        type: ChannelType.GuildText,
        parent: category.id,
        permissionOverwrites: [
            { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
            { id: user.id, allow: access },
            ...(supportRole ? [{ id: supportRole.id, allow: access }] : []),
            { id: client.user.id, allow: [...access, PermissionFlagsBits.ManageChannels] }
        ]
    });

    const ticketId = `${type.toUpperCase()}-${number}`;
    const { error } = await supabase.from('tickets').insert({
        guild_id: guild.id, channel_id: channel.id, creator_id: user.id, creator_tag: user.tag,
        type, ticket_id: ticketId, status: 'open', created_at: new Date().toISOString()
    });
    if (error) {
        await channel.delete().catch(() => {});
        throw new Error(error.message);
    }

    const box = container(0x57F287, `## 🎫 Ticket ${ticketId}\nHello ${user},\nSupport will be with you shortly. Please describe your issue.`)
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(text(`-# Created <t:${Math.floor(Date.now() / 1000)}:F>`))
        .addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('ticket_close').setLabel('Close Ticket').setStyle(ButtonStyle.Danger).setEmoji('🔒'),
            new ButtonBuilder().setCustomId('ticket_claim').setLabel('Claim').setStyle(ButtonStyle.Primary).setEmoji('📋')
        ));
    await channel.send(v2(box));
    await done('success', `Ticket created: ${channel}`);
}

async function handleTicketClose(interaction) {
    const { channel, guild, user } = interaction;
    if (!channel.name.startsWith('ticket-')) return interaction.reply(ephemeral('error', 'This is not a ticket channel!'));
    await interaction.reply(ephemeral('info', 'Closing ticket...'));

    const { data: ticket, error } = await supabase.from('tickets').select('*').eq('channel_id', channel.id).maybeSingle();
    // Bei Datenbankfehlern nichts löschen
    if (error) throw new Error(error.message);

    if (ticket) {
        const messages = [];
        let before;
        while (true) {
            const batch = await channel.messages.fetch({ limit: 100, before });
            if (!batch.size) break;
            messages.push(...batch.values());
            before = batch.last().id;
        }
        messages.reverse();

        const rows = messages.map(m => `<div class="m"><b>${escapeHtml(m.author.tag)}</b> <small>${new Date(m.createdTimestamp).toLocaleString('de-DE')}</small><div>${escapeHtml(m.content || '(no text)')}</div>${m.attachments.map(a => `<a href="${escapeHtml(a.url)}">${escapeHtml(a.name)}</a>`).join(' ')}</div>`).join('\n');
        const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${escapeHtml(ticket.ticket_id)}</title><style>body{font-family:Arial,sans-serif;background:#1a1b1e;color:#dcddde;padding:20px}.m{background:#2f3136;margin-bottom:10px;padding:10px;border-left:3px solid #5865f2;white-space:pre-wrap}a{color:#00a8fc}</style></head><body><h1>Ticket ${escapeHtml(ticket.ticket_id)}</h1><p>Created by: ${escapeHtml(ticket.creator_tag)}</p>${rows}</body></html>`;
        const filename = `transcript_${channel.id}.html`;

        const { data: settings } = await supabase.from('ticket_settings').select('log_channel_id')
            .eq('guild_id', guild.id).maybeSingle();
        const { data: panelConfig } = await supabase.from('ticket_panel_config').select('data')
            .eq('guild_id', guild.id).maybeSingle();
        const logChannel = guild.channels.cache.get(settings?.log_channel_id || panelConfig?.data?.logChannelId);
        if (logChannel) {
            await logChannel.send(v2(container(0x57F287,
                `## Ticket Closed\n**${ticket.ticket_id}** (${ticket.type})\nCreated by: ${ticket.creator_tag}\nClosed by: ${user.tag}`)));
            await logChannel.send({ files: [{ attachment: Buffer.from(html), name: filename }] });
        }

        await supabase.from('tickets').update({
            status: 'closed', closed_at: new Date().toISOString(),
            closed_by: user.id, closed_by_tag: user.tag, transcript: filename
        }).eq('id', ticket.id);
    }
    await channel.delete();
}

async function handleTicketClaim(interaction) {
    const { channel, member, user } = interaction;
    if (!channel.name.startsWith('ticket-')) return interaction.reply(ephemeral('error', 'This is not a ticket channel!'));
    if (!isStaff(member, channel)) return interaction.reply(ephemeral('error', 'Only staff can claim tickets!'));
    await interaction.deferReply();

    // nur setzen, wenn noch niemand geclaimt hat
    const { data, error } = await supabase.from('tickets')
        .update({ claimed_by: user.id, claimed_by_tag: user.tag, claimed_at: new Date().toISOString() })
        .eq('channel_id', channel.id).is('claimed_by', null).select();
    if (error) throw new Error(error.message);
    if (!data.length) return interaction.editReply(notice('warn', 'This ticket has already been claimed.'));

    await interaction.editReply(notice('success', `${user} has claimed this ticket!`));
    if (!channel.name.includes('-claimed')) channel.setName(`${channel.name}-claimed`).catch(() => {});
}

// ========== INTERACTIONS ==========
on('interactionCreate', async interaction => {
    if (!interaction.isButton()) return;
    const id = interaction.customId;

    try {
        if (/^(memory|rps|pp)_/.test(id)) return await handleGameButtons(interaction);
        if (id.startsWith('vm_')) return await handleVoiceMasterButton(interaction, client, supabase);
        if (id === 'ticket_close') return await handleTicketClose(interaction);
        if (id === 'ticket_claim') return await handleTicketClaim(interaction);
        if (id.startsWith('ticket_')) return await handleTicketButton(interaction);
    } catch (error) {
        console.error(`Button ${id}:`, error);
        const payload = ephemeral('error', 'Something went wrong.');
        const send = interaction.deferred || interaction.replied ? interaction.followUp(payload) : interaction.reply(payload);
        await send.catch(() => {});
    }
});

// ========== MEMBER UPDATE ==========
on('guildMemberUpdate', async (oldMember, newMember) => {
    await handleBoosterUpdate(oldMember, newMember, supabase);
    if (oldMember.partial) return; // alter Stand unbekannt, sonst würden alle Rollen als neu geloggt
    await logEvent.memberNicknameChange(oldMember, newMember);

    for (const role of newMember.roles.cache.filter(r => !oldMember.roles.cache.has(r.id)).values()) {
        await logEvent.memberRoleAdd(newMember, role);
    }
    for (const role of oldMember.roles.cache.filter(r => !newMember.roles.cache.has(r.id)).values()) {
        await logEvent.memberRoleRemove(newMember, role);
    }
});

// ========== VOICE ==========
on('voiceStateUpdate', async (oldState, newState) => {
    const before = oldState.channelId;
    const after = newState.channelId;
    if (before === after) return; // Mute, Deaf usw.

    // beim Wechsel wird die Zeit pro Channel gezählt
    if (before) await trackVoiceEnd(oldState, supabase);
    if (after) await trackVoiceStart(newState, supabase);

    // auch beim Wechsel aus einem anderen Channel
    if (after) await handleJoinToCreate(newState, client, supabase);

    const old = oldState.channel;
    const cfg = vmCache.get(oldState.guild.id);
    if (old && old.members.size === 0 && cfg?.voiceChannels.has(old.id)) {
        cfg.voiceChannels.delete(old.id);
        await supabase.from('voicemaster_channels').delete().eq('channel_id', old.id);
        await old.delete().catch(() => {});
    }

    if (!before) await logEvent.voiceJoin(newState);
    else if (!after) await logEvent.voiceLeave(oldState);
    else await logEvent.voiceMove(oldState, newState);
});

// ========== REACTIONS ==========
async function reactionRole(reaction, user, add) {
    const { guild, id } = reaction.message;
    if (!guild) return;
    const { data } = await supabase.from('reaction_roles').select('role_id')
        .eq('guild_id', guild.id).eq('message_id', id).eq('emoji', reaction.emoji.toString());
    if (!data?.length) return;
    const member = await guild.members.fetch(user.id);
    for (const row of data) await member.roles[add ? 'add' : 'remove'](row.role_id);
}

for (const [event, add] of [['messageReactionAdd', true], ['messageReactionRemove', false]]) {
    on(event, async (reaction, user) => {
        if (user.bot) return;
        if (user.partial) await user.fetch();
        if (user.bot) return;
        if (reaction.partial) await reaction.fetch();
        if (reaction.message.partial) await reaction.message.fetch();

        const results = await Promise.allSettled([
            (async () => handleGiveawayReaction(reaction, user, client, supabase, add))(),
            (async () => handleStarReaction(reaction, user, supabase, client, add))(),
            reactionRole(reaction, user, add)
        ]);
        results.filter(r => r.status === 'rejected').forEach(r => console.error(r.reason));
    });
}

// ========== LOGGING ==========
on('messageDelete', async message => {
    if (!message.guild) return;
    if (message.author && !message.author.bot && (message.content || message.attachments.size)) {
        client.snipes.set(message.channel.id, {
            authorId: message.author.id, // für !deletemydata
            author: message.author.tag,
            avatar: message.author.displayAvatarURL(),
            content: message.content || null,
            attachments: message.attachments.size ? message.attachments.map(a => a.url) : null,
            time: new Date().toLocaleTimeString('de-DE')
        });
    }
    await logEvent.messageDelete(message);
    await handleMessageDelete(message, supabase);
});

on('messageUpdate', async (o, n) => {
    if (n.guild && n.author && !n.author.bot && await isFiltered(n)) return;
    await logEvent.messageEdit(o, n);
});
on('messageDeleteBulk', (messages, channel) => logEvent.messageDeleteBulk(messages, channel));

// ========== MEMBER JOIN / LEAVE ==========
on('guildMemberAdd', async member => {
    await logEvent.memberJoin(member);

    // Autorole zuerst, damit ein Welcome-Fehler sie nicht verhindert
    const { data: autorole } = await supabase.from('autorole').select('role_id')
        .eq('guild_id', member.guild.id).maybeSingle();
    if (autorole) await member.roles.add(autorole.role_id).catch(e => console.error('Autorole:', e.message));

    const { data: welcomes } = await supabase.from('welcome_messages')
        .select('channel_id, message, embed_color, image_url').eq('guild_id', member.guild.id);

    for (const w of welcomes || []) {
        const channel = member.guild.channels.cache.get(w.channel_id);
        if (!channel) continue;
        const values = {
            '{user.mention}': member.toString(), '{user}': member.user.username,
            '{server}': member.guild.name, '{membercount}': member.guild.memberCount
        };
        const welcome = (w.message || '').replace(/\{(user\.mention|user|server|membercount)\}/g, k => values[k]);
        try {
            const color = parseInt(w.embed_color?.replace('#', ''), 16);
            const box = container(Number.isNaN(color) ? 0xFFA500 : color,
                `## Willkommen auf ${member.guild.name}\n${member}\n\n${welcome}`);
            if (w.image_url) {
                box.addMediaGalleryComponents(new MediaGalleryBuilder()
                    .addItems(new MediaGalleryItemBuilder().setURL(w.image_url)));
            }
            await channel.send(v2(box));
        } catch (error) {
            console.error('Welcome:', error);
            await channel.send(`Willkommen ${member}!`).catch(() => {});
        }
    }
});

on('guildMemberRemove', member => logEvent.memberLeave(member));

on('guildBanAdd', async ban => {
    const entry = (await ban.guild.fetchAuditLogs({ type: 22, limit: 5 }).catch(() => null))
        ?.entries.find(e => e.targetId === ban.user.id);
    await logEvent.memberBan(ban.guild, ban.user, entry?.executor, entry?.reason);
});

on('guildBanRemove', async ban => {
    const entry = (await ban.guild.fetchAuditLogs({ type: 23, limit: 5 }).catch(() => null))
        ?.entries.find(e => e.targetId === ban.user.id);
    await logEvent.memberUnban(ban.guild, ban.user, entry?.executor);
});

for (const event of ['channelCreate', 'channelDelete', 'roleCreate', 'roleDelete', 'emojiCreate', 'emojiDelete', 'inviteCreate', 'inviteDelete']) {
    on(event, item => logEvent[event](item));
}
on('channelUpdate', (o, n) => logEvent.channelUpdate(o, n));
on('roleUpdate', (o, n) => logEvent.roleUpdate(o, n));

// ========== ERRORS & LOGIN ==========
process.on('unhandledRejection', error => console.error('Unhandled rejection:', error));
process.on('uncaughtException', error => console.error('Uncaught exception:', error));

startWeb(client, supabase); // Schnittstelle für die Webseite

client.login(process.env.TOKEN).catch(error => {
    console.error('Login fehlgeschlagen:', error.message);
    process.exit(1);
});
