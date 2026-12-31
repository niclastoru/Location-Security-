// !setup: Menü, um die wichtigsten Funktionen Schritt für Schritt einzuschalten
const {
    ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ChannelSelectMenuBuilder,
    RoleSelectMenuBuilder, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, ChannelType, PermissionFlagsBits, MessageFlags, Events
} = require('discord.js');
const { db } = require('../lib/db');
const nuke = require('../lib/antinuke-config');
const mods = require('../lib/mod-config');
const { describeStep } = require('../lib/warns');
const raid = require('./antiraid');
const logs = require('./logs');
const { roleProblem, replaceRow, createTicketPanel, getWelcomes } = require('./server');

const HOUR = 3600000;
const STEPS = [{ count: 3, action: 'timeout', ms: HOUR }, { count: 5, action: 'kick', ms: null }, { count: 7, action: 'ban', ms: 168 * HOUR }];
const FILTERS = { invites: 'Invites', links: 'Links', caps: 'CAPS', emojis: 'Emojis' };

class SetupError extends Error {} // Text ist für den Nutzer gedacht

// ===================== BAUTEILE =====================
const button = (id, label, emoji, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`su_${id}`).setLabel(label).setEmoji(emoji).setStyle(style);
const toggle = (page, on) => (on ? button(`${page}_off`, 'Turn off', '🔴', ButtonStyle.Danger) : button(`${page}_on`, 'Turn on', '🟢', ButtonStyle.Success));
const channelMenu = (page, text) => new ChannelSelectMenuBuilder().setCustomId(`su_${page}_channel`).setPlaceholder(text)
    .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
const roleMenu = (page, text) => new RoleSelectMenuBuilder().setCustomId(`su_${page}_role`).setPlaceholder(text);
const light = on => (on ? '🟢' : '⚪');
const at = (id, none = 'not set') => (id ? `<#${id}>` : none);

function sendProblem(channel, guild) {
    const mine = channel?.permissionsFor(guild.members.me);
    return !mine?.has(['ViewChannel', 'SendMessages']) ? `I cannot write in ${channel}. Please give me access first.` : null;
}
const isPublic = (channel, guild) => channel.permissionsFor(guild.roles.everyone)?.has('ViewChannel');

async function createLogChannel(guild) {
    if (!guild.members.me.permissions.has(['ManageChannels', 'ManageRoles'])) throw new SetupError('I need **Manage Channels** and **Manage Roles** to create a channel.');
    return guild.channels.create({
        name: 'bot-logs', type: ChannelType.GuildText, reason: 'Setup', permissionOverwrites: [
            { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
            { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] }]
    });
}

// ===================== SEITEN =====================
// status(ctx) -> { on, text, ... }   rows(status) -> Zeilen mit Bauteilen   actions[name](ctx, status) -> Hinweistext
// ctx: { guild, member, user, supabase, interaction, prefix }
const mod = (ctx, edit) => mods.updateConfig(ctx.supabase, ctx.guild.id, edit);
const pickChannel = (ctx, secret) => {
    const channel = ctx.interaction.channels.first();
    const problem = sendProblem(channel, ctx.guild) || (secret && isPublic(channel, ctx.guild) ? `Everyone can read ${channel}. Please choose a channel for your team only.` : null);
    if (problem) throw new SetupError(problem);
    return channel;
};
async function needNukeRights(ctx) {
    const { admins } = await nuke.getConfig(ctx.supabase, ctx.guild.id);
    if (ctx.user.id !== ctx.guild.ownerId && !admins.includes(ctx.user.id)) throw new SetupError('Only the server owner and Anti-Nuke admins can change Anti-Nuke.');
}

const PAGES = {
    logs: {
        title: 'Logs', emoji: '📋', about: 'Writes down deleted messages, joins, bans and more in a channel for your team.',
        async status({ guild }) {
            const config = logs.getLogs(guild.id);
            return { on: Object.keys(config).length > 0, text: `Channel: ${at(config.all, Object.keys(config).length ? 'several, see `logs`' : 'not set')}` };
        },
        rows: s => [[channelMenu('logs', 'Choose a channel')], [button('logs_create', 'Create a private channel', '➕', ButtonStyle.Success), ...(s.on ? [toggle('logs', true)] : [])]],
        actions: {
            async channel(ctx) {
                const channel = pickChannel(ctx, true);
                await logs.setChannel(ctx.supabase, ctx.guild.id, 'all', channel.id);
                return `Logs go to ${channel}.`;
            },
            async create(ctx) {
                const channel = await createLogChannel(ctx.guild);
                await logs.setChannel(ctx.supabase, ctx.guild.id, 'all', channel.id);
                return `I created ${channel}. Only administrators can see it. Add your team in the channel settings.`;
            },
            async off(ctx) { await logs.setChannel(ctx.supabase, ctx.guild.id); return 'Logs are off.'; }
        }
    },
    nuke: {
        title: 'Anti-Nuke', emoji: '🛡️', about: 'Stops people with permissions who suddenly ban everyone or delete channels.',
        async status({ guild, supabase }) {
            const c = await nuke.getConfig(supabase, guild.id);
            return { on: c.enabled, text: `Messages go to: ${at(c.log)}\nPeople you trust: \`antinuke whitelist @User\`` };
        },
        rows: s => [[channelMenu('nuke', 'Channel for alerts')], [toggle('nuke', s.on)]],
        actions: {
            async channel(ctx) {
                await needNukeRights(ctx);
                const channel = pickChannel(ctx, true);
                await nuke.updateConfig(ctx.supabase, ctx.guild.id, c => { c.log = channel.id; });
                return `Alerts go to ${channel}.`;
            },
            async on(ctx) {
                await needNukeRights(ctx);
                await nuke.updateConfig(ctx.supabase, ctx.guild.id, c => { c.enabled = true; });
                return 'Anti-Nuke is on. Move my role to the top, or I cannot stop everyone.';
            },
            async off(ctx) { await needNukeRights(ctx); await nuke.updateConfig(ctx.supabase, ctx.guild.id, c => { c.enabled = false; }); return 'Anti-Nuke is off.'; }
        }
    },
    raid: {
        title: 'Anti-Raid', emoji: '🚧', about: 'Stops many joins at once, spam and mass pings.',
        async status({ guild, supabase }) {
            const c = await raid.getConfig(supabase, guild.id);
            return { on: c.enabled, text: `Messages go to: ${at(c.log)}` };
        },
        rows: s => [[channelMenu('raid', 'Channel for alerts')], [toggle('raid', s.on)]],
        actions: {
            async channel(ctx) {
                const channel = pickChannel(ctx, true);
                await raid.updateConfig(ctx.supabase, ctx.guild.id, c => { c.log = channel.id; });
                return `Alerts go to ${channel}.`;
            },
            async on(ctx) { await raid.updateConfig(ctx.supabase, ctx.guild.id, c => { c.enabled = true; }); return 'Anti-Raid is on.'; },
            async off(ctx) { await raid.updateConfig(ctx.supabase, ctx.guild.id, c => { c.enabled = false; }); return 'Anti-Raid is off.'; }
        }
    },
    automod: {
        title: 'AutoMod', emoji: '🧹', about: 'Deletes messages with invites, links, CAPS or too many emojis. Your team is ignored.',
        async status({ guild, supabase }) {
            const c = await mods.getConfig(supabase, guild.id);
            return {
                on: Object.values(c.modules).some(m => m.on), modules: c.modules,
                text: `${Object.entries(FILTERS).map(([key, label]) => `${light(c.modules[key].on)} ${label}`).join(' • ')}\nMessages go to: ${at(c.automodLog)}`
            };
        },
        rows: s => [[channelMenu('automod', 'Channel for messages (optional)')], Object.entries(FILTERS).map(([key, label]) =>
            button(`automod_${key}`, label, s.modules?.[key].on ? '🟢' : '⚪', s.modules?.[key].on ? ButtonStyle.Success : ButtonStyle.Secondary))],
        actions: {
            async channel(ctx) {
                const channel = pickChannel(ctx, true);
                await mod(ctx, c => { c.automodLog = channel.id; });
                return `Messages go to ${channel}.`;
            },
            ...Object.fromEntries(Object.entries(FILTERS).map(([key, label]) => [key, ctx => mod(ctx, c => {
                c.modules[key].on = !c.modules[key].on;
                return `${label}: **${c.modules[key].on ? 'on' : 'off'}**${key === 'links' && c.modules[key].on ? '. Links after `play` are deleted too, so ignore your music channel: `automod ignore #music`' : ''}`;
            })]))
        }
    },
    warns: {
        title: 'Warnings', emoji: '⚖️', about: 'Punishes automatically when someone collects warnings.',
        async status({ guild, supabase }) {
            const { warnSteps } = await mods.getConfig(supabase, guild.id);
            return { on: warnSteps.length > 0, text: warnSteps.map(describeStep).join('\n') || `Suggestion:\n${STEPS.map(describeStep).join('\n')}` };
        },
        rows: s => [[s.on ? toggle('warns', true) : button('warns_on', 'Use suggestion', '🟢', ButtonStyle.Success)]],
        actions: {
            on: ctx => mod(ctx, c => { if (!c.warnSteps.length) c.warnSteps = STEPS; return 'Saved. Change it with `warnpunish`.'; }),
            off: ctx => mod(ctx, c => { c.warnSteps = []; return 'Automatic punishments are off.'; })
        }
    },
    welcome: {
        title: 'Welcome', emoji: '👋', about: 'Greets new members.',
        async status({ guild, supabase }) {
            const list = await getWelcomes(supabase, guild.id);
            return {
                on: list.length > 0, list, text: list.length === 1 ? `Channel: ${at(list[0].channel_id)}\n> ${list[0].message.slice(0, 500).replace(/\n/g, '\n> ')}`
                    : list.length ? `Channels: ${list.map(w => at(w.channel_id)).join(' ')}\nYou have several. Change them with \`welcome\`.` : 'Channel: not set'
            };
        },
        rows: s => (s.list?.length > 1 ? [] : [[channelMenu('welcome', 'Choose a channel')], ...(s.on ? [[button('welcome_text!', 'Change text', '✏️', ButtonStyle.Primary), toggle('welcome', true)]] : [])]),
        modal: { title: 'Welcome text', label: 'Text', hint: '{user.mention} {user} {server} {membercount}', max: 1500, long: true, value: s => s.list[0]?.message },
        actions: {
            async channel(ctx, { list }) {
                const channel = pickChannel(ctx);
                if (list.length > 1) throw new SetupError('You have several welcome messages. Change them with `welcome`.');
                const table = () => ctx.supabase.from('welcome_messages');
                if (list.length) await db(table().update({ channel_id: channel.id }).eq('guild_id', ctx.guild.id).eq('channel_id', list[0].channel_id));
                else {
                    await db(table().insert({
                        guild_id: ctx.guild.id, channel_id: channel.id, embed_color: '#5865F2', send_as_embed: true,
                        message: 'Hey {user.mention}, nice to have you here! You are member number {membercount}.'
                    }));
                }
                return `New members are greeted in ${channel}.`;
            },
            async text(ctx, { list }) {
                if (list.length !== 1) throw new SetupError('Please choose a channel first.');
                await db(ctx.supabase.from('welcome_messages').update({ message: ctx.input }).eq('guild_id', ctx.guild.id).eq('channel_id', list[0].channel_id));
                return 'Text saved. Try it with `welcome test`.';
            },
            async off(ctx, { list }) {
                if (list.length > 1) throw new SetupError('You have several welcome messages. Remove them with `welcome-remove #channel`.');
                await db(ctx.supabase.from('welcome_messages').delete().eq('guild_id', ctx.guild.id));
                return 'The welcome message was removed.';
            }
        }
    },
    autorole: {
        title: 'Auto-Role', emoji: '🏷️', about: 'Gives every new member a role.',
        async status({ guild, supabase }) {
            const [row] = await db(supabase.from('autorole').select('role_id').eq('guild_id', guild.id).limit(1));
            return { on: Boolean(row), text: `Role: ${row ? `<@&${row.role_id}>` : 'not set'}` };
        },
        rows: s => [[roleMenu('autorole', 'Choose a role')], ...(s.on ? [[toggle('autorole', true)]] : [])],
        actions: {
            async role(ctx) {
                const role = ctx.guild.roles.cache.get(ctx.interaction.values[0]);
                const problem = role ? roleProblem({ guild: ctx.guild, member: ctx.member, author: ctx.user }, role) : 'I cannot find this role.';
                if (problem) throw new SetupError(problem);
                await replaceRow(ctx.supabase, 'autorole', ctx.guild.id, { role_id: role.id });
                return `New members get ${role}.`;
            },
            async off(ctx) { await db(ctx.supabase.from('autorole').delete().eq('guild_id', ctx.guild.id)); return 'Auto-Role is off.'; }
        }
    },
    tickets: {
        title: 'Tickets', emoji: '🎫', about: 'Members open a private channel with your team by pressing a button.',
        async status({ guild, supabase }) {
            const panels = (await db(supabase.from('ticket_panels').select('*').eq('guild_id', guild.id))).filter(p => guild.channels.cache.has(p.channel_id));
            const role = teamRoles.get(guild.id);
            return { on: panels.length > 0, text: `Panels: ${panels.map(p => at(p.channel_id)).join(' ') || 'none'}\nTeam role for the new panel: ${role ? `<@&${role}>` : 'choose it first'}\n-# More options: \`ticketpanel\`` };
        },
        rows: () => [[roleMenu('tickets', '1. Choose your team role')], [channelMenu('tickets', '2. Choose the channel for the button')]],
        actions: {
            async role(ctx) {
                const role = ctx.guild.roles.cache.get(ctx.interaction.values[0]);
                if (!role || role.id === ctx.guild.id) throw new SetupError('Everyone would see all tickets. Please choose your team role.');
                teamRoles.set(ctx.guild.id, role.id);
                return `Now choose the channel where the button should be.`;
            },
            async channel(ctx) {
                const role = teamRoles.get(ctx.guild.id);
                if (!role || !ctx.guild.roles.cache.has(role)) throw new SetupError('Please choose your team role first.');
                if (!ctx.guild.members.me.permissions.has(['ManageChannels', 'ManageRoles'])) throw new SetupError('I need **Manage Channels** and **Manage Roles**.');
                const channel = pickChannel(ctx);
                await createTicketPanel(ctx.guild, ctx.supabase, channel, role);
                teamRoles.delete(ctx.guild.id);
                return `The ticket button is in ${channel}.`;
            }
        }
    },
    invites: {
        title: 'Invites', emoji: '📥', about: 'Counts who invited whom. This always runs, here you choose where joins are announced.',
        async status({ guild, supabase }) {
            const { invites: s } = await mods.getConfig(supabase, guild.id);
            const allowed = guild.members.me.permissions.has('ManageGuild');
            return { on: Boolean(s.channel), text: `Channel: ${at(s.channel)}\nCoins and roles as rewards: \`invites help\`${allowed ? '' : '\n⚠️ I need **Manage Server** to see invites.'}` };
        },
        rows: s => [[channelMenu('invites', 'Choose a channel')], ...(s.on ? [[toggle('invites', true)]] : [])],
        actions: {
            async channel(ctx) {
                const channel = pickChannel(ctx);
                await mod(ctx, c => { c.invites.channel = channel.id; });
                return `Joins are announced in ${channel}.`;
            },
            off: ctx => mod(ctx, c => { c.invites.channel = null; return 'Joins are no longer announced. I still count invites.'; })
        }
    },
    prefix: {
        title: 'Prefix', emoji: '⌨️', about: 'The sign in front of every command.',
        async status({ prefix }) { return { on: true, prefix, text: `Now: \`${prefix}\` – for example \`${prefix}help\`` }; },
        rows: () => [[button('prefix_text!', 'Change prefix', '✏️', ButtonStyle.Primary)]],
        modal: { title: 'Prefix', label: 'New prefix', hint: '1 to 5 characters without spaces', max: 5, value: s => s.prefix },
        actions: {
            async text(ctx) {
                if (/\s/.test(ctx.input)) throw new SetupError('The prefix cannot contain spaces.');
                await replaceRow(ctx.supabase, 'custom_prefixes', ctx.guild.id, { prefix: ctx.input });
                ctx.interaction.client.prefixes.set(ctx.guild.id, ctx.input);
                ctx.prefix = ctx.input;
                return `The new prefix is \`${ctx.input}\`.`;
            }
        }
    }
};
const ORDER = Object.keys(PAGES);
const teamRoles = new Map(); // guildId -> gewählte Rolle, bis das Ticket-Panel erstellt ist

// ===================== ANZEIGE =====================
const load = (name, ctx) => PAGES[name].status(ctx).catch(error => {
    console.error(`Setup ${name}:`, error.message);
    return null; // Tabelle fehlt: der Rest vom Menü geht trotzdem
});
const row = parts => new ActionRowBuilder().addComponents(parts);
function build(content, rows) {
    const box = new ContainerBuilder().setAccentColor(0x5865F2).addTextDisplayComponents(new TextDisplayBuilder().setContent(content.slice(0, 3900)));
    for (const parts of rows) box.addActionRowComponents(row(parts));
    return { components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

async function home(ctx, note) {
    const states = await Promise.all(ORDER.map(name => load(name, ctx)));
    const lines = ORDER.map((name, i) => `${states[i] ? light(states[i].on) : '⚠️'} ${PAGES[name].emoji} **${PAGES[name].title}** – ${PAGES[name].about}`);
    return build([
        note && `${note}\n`, `## ⚙️ Setup for ${ctx.guild.name}`, 'Choose something below, or let me turn on the protection for you.', '', ...lines,
        '', '-# **Quick start** creates a private log channel if there is none and turns on Anti-Nuke (owner only), Anti-Raid, the invite filter and punishments for warnings.'
    ].filter(l => l !== null && l !== undefined).join('\n'), [
        [new StringSelectMenuBuilder().setCustomId('su_open').setPlaceholder('What do you want to set up?')
            .addOptions(ORDER.map(name => ({ label: PAGES[name].title, value: name, emoji: { name: PAGES[name].emoji }, description: PAGES[name].about.slice(0, 100) })))],
        [button('quick', 'Quick start', '⚡', ButtonStyle.Success), button(`open_${ORDER[0]}`, 'Step by step', '▶️', ButtonStyle.Primary)]
    ]);
}

async function show(name, ctx, note) {
    const page = PAGES[name];
    const state = await load(name, ctx);
    const index = ORDER.indexOf(name);
    const next = ORDER[index + 1];
    const text = [`${note ? `${note}\n\n` : ''}## ${page.emoji} ${page.title}`, `-# Step ${index + 1} of ${ORDER.length}`, page.about, '',
        state ? `${state.on ? '🟢 **On**' : '⚪ **Off**'}\n${state.text}` : '⚠️ Not available. A table is missing in the database, please tell the bot owner.'].join('\n');
    return build(text, [...(state ? page.rows(state) : []),
        [button('home', 'Overview', '🏠'), next ? button(`open_${next}`, `Next: ${PAGES[next].title}`, '▶️', ButtonStyle.Primary) : button('home_done', 'Done', '✅', ButtonStyle.Success)]]);
}

// ===================== SCHNELLSTART =====================
async function quickStart(ctx) {
    const { guild, supabase, user } = ctx;
    const done = [];
    const attempt = async (label, work) => {
        try {
            done.push(`✅ ${label}${await work() || ''}`);
        } catch (error) {
            if (!(error instanceof SetupError)) console.error('Setup:', error.message);
            done.push(`❌ ${label}: ${error instanceof SetupError ? error.message : 'did not work'}`);
        }
    };
    let logId = logs.getLogs(guild.id).all;
    if (!guild.channels.cache.has(logId)) logId = null;
    if (!logId && !Object.keys(logs.getLogs(guild.id)).length) {
        await attempt('Logs', async () => {
            const channel = await createLogChannel(guild);
            logId = channel.id;
            await logs.setChannel(supabase, guild.id, 'all', logId);
            return `: ${channel}`;
        });
    }
    // vorhandene Einstellungen bleiben, wie sie sind
    if (user.id === guild.ownerId) await attempt('Anti-Nuke', () => nuke.updateConfig(supabase, guild.id, c => { c.enabled = true; c.log ||= logId; }));
    else done.push('➖ Anti-Nuke: only the server owner can turn it on');
    await attempt('Anti-Raid', () => raid.updateConfig(supabase, guild.id, c => { c.enabled = true; c.log ||= logId; }));
    await attempt('Invite filter', () => mod(ctx, c => { c.modules.invites.on = true; c.automodLog ||= logId; }));
    await attempt('Punishments for warnings', () => mod(ctx, c => { if (!c.warnSteps.length) c.warnSteps = STEPS; }));
    return done.join('\n');
}

// ===================== INTERAKTIONEN =====================
const busy = new Set();
async function handle(interaction, supabase) {
    const { guild, member, user, client } = interaction;
    if (!interaction.memberPermissions.has('Administrator')) {
        return interaction.reply({ content: '❌ Only administrators can use the setup.', flags: MessageFlags.Ephemeral });
    }
    const ctx = { guild, member, user, supabase, interaction, prefix: client.prefixes.get(guild.id) || '!' };
    const [, name, action] = interaction.customId.split('_');

    if (action?.endsWith('!')) { // öffnet ein Formular
        const { modal } = PAGES[name];
        const value = modal.value(await PAGES[name].status(ctx));
        const input = new TextInputBuilder().setCustomId('input').setStyle(modal.long ? TextInputStyle.Paragraph : TextInputStyle.Short).setMaxLength(modal.max).setRequired(true);
        if (value) input.setValue(value.slice(0, modal.max));
        return interaction.showModal(new ModalBuilder().setCustomId(`su_${name}_${action.slice(0, -1)}`).setTitle(modal.title)
            .addLabelComponents(new LabelBuilder().setLabel(modal.label).setDescription(modal.hint).setTextInputComponent(input)));
    }
    await interaction.deferUpdate();
    if (name === 'home') return interaction.editReply(await home(ctx, action === 'done' ? '🎉 **All done!**' : null));
    if (name === 'open') return interaction.editReply(await show(action || interaction.values[0], ctx));

    // Doppelklick soll nichts zweimal anlegen
    if (busy.has(guild.id)) return;
    busy.add(guild.id);
    try {
        if (name === 'quick') {
            const result = await quickStart(ctx);
            return await interaction.editReply(await home(ctx, `**Quick start**\n${result}`));
        }
        if (interaction.isModalSubmit()) ctx.input = interaction.fields.getTextInputValue('input').trim();
        let note;
        try {
            if (ctx.input === '') throw new SetupError('Please enter something.');
            note = `✅ ${await PAGES[name].actions[action](ctx, await PAGES[name].status(ctx))}`;
        } catch (error) {
            if (!(error instanceof SetupError)) console.error(`Setup ${name}:`, error);
            note = `❌ ${error instanceof SetupError ? error.message : error.missingTable ? 'A table is missing in the database. Please tell the bot owner.' : 'That did not work. Check my permissions and try again.'}`;
        }
        return await interaction.editReply(await show(name, ctx, note));
    } finally {
        busy.delete(guild.id);
    }
}

function init(client, supabase) {
    client.on(Events.InteractionCreate, async interaction => {
        if (!(interaction.isMessageComponent() || interaction.isModalSubmit()) || !interaction.inCachedGuild() || !interaction.customId.startsWith('su_')) return;
        if (client.blacklist?.has(interaction.user.id)) return;
        try {
            await handle(interaction, supabase);
        } catch (error) {
            console.error('Setup:', error);
            const payload = { content: '❌ Something went wrong. Please try again.', flags: MessageFlags.Ephemeral };
            await (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
        }
    });
    // Neuer Server: kurz zeigen, wie es losgeht
    client.on(Events.GuildCreate, guild => {
        setTimeout(() => {
            const channel = client.guilds.cache.has(guild.id) && guild.systemChannel; // die Server-Whitelist kann ihn schon verlassen haben
            if (!channel || sendProblem(channel, guild)) return;
            channel.send(build(`## 👋 Hi, thanks for adding me!\nAn administrator can set me up with \`${client.prefixes.get(guild.id) || '!'}setup\`.\nAll commands: \`${client.prefixes.get(guild.id) || '!'}help\``, [])).catch(() => {});
        }, 5000).unref();
    });
}

const subCommands = {
    setup: {
        aliases: ['wizard', 'einrichten'], category: 'Admin', permissions: 'Administrator', description: 'Set up the bot step by step with a menu',
        execute: async (message, args, { supabase, client }) => message.reply(await home({
            guild: message.guild, member: message.member, user: message.author, supabase, prefix: client.prefixes.get(message.guild.id) || '!'
        }))
    }
};

module.exports = { category: 'Admin', subCommands, init };
