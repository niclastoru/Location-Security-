const {
    ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, RoleSelectMenuBuilder,
    StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
    MessageFlags, ChannelType, PermissionFlagsBits, Events
} = require('discord.js');

const MAX_BUTTONS = 10;
const STYLES = {
    blau: ButtonStyle.Primary, blue: ButtonStyle.Primary,
    grau: ButtonStyle.Secondary, gray: ButtonStyle.Secondary,
    'grün': ButtonStyle.Success, green: ButtonStyle.Success,
    rot: ButtonStyle.Danger, red: ButtonStyle.Danger
};

// ===================== UI =====================
const text = content => new TextDisplayBuilder().setContent(String(content).slice(0, 3900));
const row = (...components) => new ActionRowBuilder().addComponents(...components);
const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const card = (color, content) => new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(text(content));
const v2 = (components, mentions = { parse: [] }) =>
    ({ components, flags: MessageFlags.IsComponentsV2, allowedMentions: mentions });
const note = (color, content) => v2([card(color, content)]);
const ok = (message, content) => message.reply(note(0x57F287, `✅ ${content}`));
const fail = (message, content) => message.reply(note(0xED4245, `❌ ${content}`));

// ===================== DATEN =====================
async function db(query) {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
}

const DEFAULTS = () => ({
    title: 'Support Ticket', description: 'Need help? Click a button to open a ticket.',
    color: '#5865F2', image: '', categoryId: null, logChannelId: null, staffRoles: [],
    buttons: [{ key: 'support', label: 'Support', emoji: '📞', style: ButtonStyle.Secondary, welcome: '' }]
});

async function getConfig(supabase, guildId) {
    const [row_] = await db(supabase.from('ticket_panel_config').select('data').eq('guild_id', guildId).limit(1));
    return { ...DEFAULTS(), ...row_?.data };
}
const saveConfig = (supabase, guildId, data) =>
    db(supabase.from('ticket_panel_config').upsert({ guild_id: guildId, data }, { onConflict: 'guild_id' }));

async function getTicket(supabase, channelId) {
    return (await db(supabase.from('tickets').select('*').eq('channel_id', channelId).limit(1)))[0];
}

const isStaff = (member, config) =>
    member.permissions.has(PermissionFlagsBits.ManageChannels) || member.roles.cache.hasAny(...config.staffRoles);

// ===================== PANEL =====================
function panelCard(config, preview = false) {
    const box = card(parseInt(config.color.slice(1), 16), `## ${config.title}\n${config.description}`);
    if (config.image) {
        box.addMediaGalleryComponents(new MediaGalleryBuilder()
            .addItems(new MediaGalleryItemBuilder().setURL(config.image)));
    }
    box.addSeparatorComponents(new SeparatorBuilder());
    for (let i = 0; i < config.buttons.length; i += 5) {
        box.addActionRowComponents(row(...config.buttons.slice(i, i + 5).map(b => {
            const btn = button(`${preview ? 'tkb_preview_' : 'tk_open_'}${b.key}`, b.label, b.style).setDisabled(preview);
            if (b.emoji) btn.setEmoji(b.emoji);
            return btn;
        })));
    }
    return box;
}

function editor(config, target) {
    const select = (builder, id, placeholder, defaults) => {
        builder.setCustomId(id).setPlaceholder(placeholder);
        if (defaults.length) builder.setDefaultChannels?.(...defaults);
        return builder;
    };
    const category = select(new ChannelSelectMenuBuilder().setChannelTypes(ChannelType.GuildCategory),
        'tkb_category', '📁 Category for new tickets', config.categoryId ? [config.categoryId] : []);
    const log = select(new ChannelSelectMenuBuilder().setChannelTypes(ChannelType.GuildText),
        'tkb_log', '📊 Log channel (transcripts)', config.logChannelId ? [config.logChannelId] : []);
    const roles = new RoleSelectMenuBuilder().setCustomId('tkb_roles').setPlaceholder('👥 Staff roles')
        .setMinValues(0).setMaxValues(10);
    if (config.staffRoles.length) roles.setDefaultRoles(...config.staffRoles);

    return v2([
        panelCard(config, true),
        row(button('tkb_text', '✏️ Text & Design', ButtonStyle.Primary), button('tkb_add', '➕ Button'),
            button('tkb_remove', '➖ Button'), button('tkb_send', '🚀 Send', ButtonStyle.Success)),
        row(category), row(roles), row(log),
        text(`-# Panel will be sent to <#${target}> • everything is saved automatically`)
    ]);
}

async function askModal(interaction, title, fields) {
    const id = `tkb_modal_${interaction.id}`;
    const modal = new ModalBuilder().setCustomId(id).setTitle(title).addComponents(
        fields.map(([key, label, value, required, long, max]) => {
            const input = new TextInputBuilder().setCustomId(key).setLabel(label).setRequired(required)
                .setStyle(long ? TextInputStyle.Paragraph : TextInputStyle.Short).setMaxLength(max);
            if (value) input.setValue(value);
            return row(input);
        }));
    await interaction.showModal(modal);
    return interaction.awaitModalSubmit({ filter: i => i.customId === id, time: 300000 }).catch(() => null);
}

async function editText(click, config) {
    const form = await askModal(click, 'Edit panel', [
        ['title', 'Title', config.title, true, false, 100],
        ['description', 'Description', config.description, true, true, 1500],
        ['color', 'Color (e.g. #FF0000)', config.color, false, false, 7],
        ['image', 'Image URL (https://...)', config.image, false, false, 500]
    ]);
    if (!form) return null;
    const get = key => form.fields.getTextInputValue(key).trim();
    config.title = get('title');
    config.description = get('description');
    if (/^#[0-9a-f]{6}$/i.test(get('color'))) config.color = get('color');
    config.image = /^https:\/\/\S+$/.test(get('image')) ? get('image') : '';
    return form;
}

async function addButton(click, config) {
    const form = await askModal(click, 'New button', [
        ['label', 'Label', '', true, false, 40],
        ['emoji', 'Emoji (optional)', '', false, false, 60],
        ['style', 'Color: blue, gray, green, red', 'gray', false, false, 5],
        ['welcome', 'Welcome message in ticket (optional)', '', false, true, 1000]
    ]);
    if (!form) return null;
    const get = key => form.fields.getTextInputValue(key).trim();
    const emoji = get('emoji');
    config.buttons.push({
        key: Date.now().toString(36), label: get('label'),
        emoji: /^(<a?:\w+:\d+>|\p{Extended_Pictographic}[\uFE0F\u200D\p{Extended_Pictographic}]*)$/u.test(emoji) ? emoji : '',
        style: STYLES[get('style').toLowerCase()] || ButtonStyle.Secondary, welcome: get('welcome')
    });
    return form;
}

async function removeButton(click, config) {
    const menu = new StringSelectMenuBuilder().setCustomId('tkb_which').setPlaceholder('Which button?')
        .addOptions(config.buttons.map(b => ({ label: b.label, value: b.key })));
    const response = await click.reply({ components: [row(menu)], flags: MessageFlags.Ephemeral, withResponse: true });
    const pick = await response.resource.message.awaitMessageComponent({ time: 60000 }).catch(() => null);
    if (!pick) return;
    config.buttons = config.buttons.filter(b => b.key !== pick.values[0]);
    await pick.update({ content: '✅ Removed.', components: [] });
}

async function openEditor(message, args, { supabase }) {
    const { guild, author } = message;
    const target = message.mentions.channels.first() || message.channel;
    const config = await getConfig(supabase, guild.id);
    const panel = await message.reply(editor(config, target.id));
    const collector = panel.createMessageComponentCollector({ idle: 600000 });

    collector.on('collect', async click => {
        try {
            if (click.user.id !== author.id) {
                return await click.reply({ content: 'This is not your editor.', flags: MessageFlags.Ephemeral });
            }
            const id = click.customId;
            const refresh = async interaction => {
                await saveConfig(supabase, guild.id, config);
                if (interaction) await interaction.update(editor(config, target.id));
                else await panel.edit(editor(config, target.id));
            };

            if (id === 'tkb_category') config.categoryId = click.values[0];
            if (id === 'tkb_log') config.logChannelId = click.values[0];
            if (id === 'tkb_roles') config.staffRoles = click.values.filter(r => r !== guild.id);
            if (['tkb_category', 'tkb_log', 'tkb_roles'].includes(id)) return await refresh(click);

            if (id === 'tkb_text') {
                const form = await editText(click, config);
                if (form) await refresh(form);
            } else if (id === 'tkb_add') {
                if (config.buttons.length >= MAX_BUTTONS) {
                    return await click.reply({ content: `Max. ${MAX_BUTTONS} buttons.`, flags: MessageFlags.Ephemeral });
                }
                const form = await addButton(click, config);
                if (form) await refresh(form);
            } else if (id === 'tkb_remove') {
                if (config.buttons.length < 2) {
                    return await click.reply({ content: 'At least one button is required.', flags: MessageFlags.Ephemeral });
                }
                await removeButton(click, config);
                await refresh();
            } else if (id === 'tkb_send') {
                if (!config.categoryId || !config.staffRoles.length) {
                    return await click.reply({ content: 'Select a category and staff roles first.', flags: MessageFlags.Ephemeral });
                }
                await click.deferReply({ flags: MessageFlags.Ephemeral });
                await saveConfig(supabase, guild.id, config);
                await target.send(v2([panelCard(config)]));
                await click.editReply(`✅ Panel sent to ${target}`);
            }
        } catch (error) {
            console.error('Ticket editor:', error);
            const reply = { content: '❌ Error, check the console.', flags: MessageFlags.Ephemeral };
            await (click.deferred || click.replied ? click.followUp(reply) : click.reply(reply)).catch(() => {});
        }
    });
}

// ===================== TICKET ÖFFNEN =====================
const opening = new Set();

async function openTicket(interaction, supabase, key) {
    const { guild, user, client } = interaction;
    const lock = `${guild.id}:${user.id}`;
    if (opening.has(lock)) return interaction.editReply('⏳ Your ticket is already being created.');
    opening.add(lock);
    try {
        const config = await getConfig(supabase, guild.id);
        const type = config.buttons.find(b => b.key === key);
        if (!type || !guild.channels.cache.has(config.categoryId)) {
            return await interaction.editReply('❌ Panel is outdated or the category is missing. Please tell an admin.');
        }
        const open = await db(supabase.from('tickets').select('channel_id')
            .eq('guild_id', guild.id).eq('creator_id', user.id).eq('status', 'open'));
        const existing = open.find(t => guild.channels.cache.has(t.channel_id));
        if (existing) return await interaction.editReply(`You already have a ticket: <#${existing.channel_id}>`);

        const [counter] = await db(supabase.from('ticket_counter').select('counter').eq('guild_id', guild.id).limit(1));
        const number = counter?.counter || 1;
        await db(supabase.from('ticket_counter').upsert({ guild_id: guild.id, counter: number + 1 }));

        const access = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles];
        const staff = config.staffRoles.filter(id => guild.roles.cache.has(id));
        const slug = type.label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40) || 'support';
        const channel = await guild.channels.create({
            name: `ticket-${slug}-${number}`, type: ChannelType.GuildText, parent: config.categoryId,
            topic: `${user.id}|${type.label}`,
            permissionOverwrites: [
                { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
                { id: user.id, allow: access },
                { id: client.user.id, allow: [...access, PermissionFlagsBits.ManageChannels] },
                ...staff.map(id => ({ id, allow: access }))
            ]
        });
        try {
            await db(supabase.from('tickets').insert({
                guild_id: guild.id, channel_id: channel.id, creator_id: user.id, creator_tag: user.tag,
                type: type.label, ticket_id: `T-${number}`, status: 'open', created_at: new Date().toISOString()
            }));
        } catch (error) {
            await channel.delete().catch(() => {});
            throw error;
        }
        const box = card(0x57F287, `## 🎫 ${type.label} • T-${number}\n${user} ${staff.map(id => `<@&${id}>`).join(' ')}\n\n${type.welcome || 'Please describe your issue. Support will be with you shortly.'}`)
            .addActionRowComponents(row(button('tk_close', 'Close', ButtonStyle.Danger).setEmoji('🔒'),
                button('tk_claim', 'Claim', ButtonStyle.Primary).setEmoji('📋')));
        await channel.send(v2([box], { users: [user.id], roles: staff }));
        return await interaction.editReply(`✅ Ticket created: ${channel}`);
    } finally {
        opening.delete(lock);
    }
}

// ===================== CLAIM & CLOSE =====================
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

async function claim(channel, member, supabase) {
    const config = await getConfig(supabase, channel.guild.id);
    if (!isStaff(member, config)) return 'Only staff can claim tickets.';
    const data = await db(supabase.from('tickets')
        .update({ claimed_by: member.id, claimed_by_tag: member.user.tag, claimed_at: new Date().toISOString() })
        .eq('channel_id', channel.id).is('claimed_by', null).select());
    if (!data.length) return 'Already claimed or not a ticket.';
    await channel.send(note(0x57F287, `📋 ${member} has claimed this ticket.`));
    return null;
}

async function closeTicket(channel, member, supabase) {
    const ticket = await getTicket(supabase, channel.id);
    const config = await getConfig(supabase, channel.guild.id);
    if (!ticket) return 'This is not a ticket channel.';
    if (member.id !== ticket.creator_id && !isStaff(member, config)) return 'Only staff or the creator can close this.';

    const messages = [];
    let before;
    while (true) {
        const batch = await channel.messages.fetch({ limit: 100, before });
        if (!batch.size) break;
        messages.push(...batch.values());
        before = batch.last().id;
    }
    const rows = messages.reverse().map(m => `<p><b>${escapeHtml(m.author.tag)}</b> <small>${new Date(m.createdTimestamp).toLocaleString('en-GB')}</small><br>${escapeHtml(m.content)} ${m.attachments.map(a => `<a href="${escapeHtml(a.url)}">${escapeHtml(a.name)}</a>`).join(' ')}</p>`).join('\n');
    const html = `<!DOCTYPE html><meta charset="UTF-8"><body style="font-family:sans-serif;background:#1a1b1e;color:#ddd;white-space:pre-wrap"><h2>${escapeHtml(ticket.ticket_id)} • ${escapeHtml(ticket.type)}</h2>${rows}</body>`;
    const filename = `transcript_${ticket.ticket_id}.html`;

    const [settings] = await db(supabase.from('ticket_settings').select('log_channel_id').eq('guild_id', channel.guild.id).limit(1));
    const log = channel.guild.channels.cache.get(config.logChannelId || settings?.log_channel_id);
    if (log) {
        await log.send(note(0x57F287, `## Ticket Closed\n**${ticket.ticket_id}** (${ticket.type})\nCreated by: <@${ticket.creator_id}>\nClosed by: ${member}`));
        await log.send({ files: [{ attachment: Buffer.from(html), name: filename }] });
    }
    await db(supabase.from('tickets').update({
        status: 'closed', closed_at: new Date().toISOString(),
        closed_by: member.id, closed_by_tag: member.user.tag, transcript: filename
    }).eq('id', ticket.id));
    await channel.delete();
    return null;
}

// wird von index.js beim Laden aufgerufen
function init(client, supabase) {
    client.on(Events.InteractionCreate, async interaction => {
        if (!interaction.isButton() || !interaction.customId.startsWith('tk_')) return;
        try {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const id = interaction.customId;
            if (id.startsWith('tk_open_')) return await openTicket(interaction, supabase, id.slice(8));
            const run = id === 'tk_claim' ? claim : closeTicket;
            const problem = await run(interaction.channel, interaction.member, supabase);
            // beim Schließen ist der Channel schon weg
            await interaction.editReply(problem || '✅ Done').catch(() => {});
        } catch (error) {
            console.error('Ticket button:', error);
            await interaction.editReply('❌ Something went wrong.').catch(() => {});
        }
    });
}

// ===================== COMMANDS =====================
const command = (description, aliases, execute, permissions) =>
    ({ description, aliases, permissions, category: 'Tickets', execute });

// nur in Ticket-Channels, optional nur für Staff
const inTicket = (execute, staffOnly = true) => async (message, args, context) => {
    const ticket = await getTicket(context.supabase, message.channel.id);
    if (!ticket) return fail(message, 'Only in ticket channels.');
    const config = await getConfig(context.supabase, message.guild.id);
    if (staffOnly && !isStaff(message.member, config)) return fail(message, 'Staff only.');
    return execute(message, args, context);
};

const runAction = action => inTicket(async (message, args, { supabase }) => {
    const problem = await action(message.channel, message.member, supabase);
    if (problem) return fail(message, problem);
}, false);

async function setAccess(message, args, allow) {
    const target = message.mentions.members.first();
    if (!target) return fail(message, `\`!ticket ${allow ? 'add' : 'remove'} @User\``);
    if (allow) {
        await message.channel.permissionOverwrites.create(target.id, {
            ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true
        });
    } else {
        await message.channel.permissionOverwrites.delete(target.id);
    }
    return ok(message, `${target} ${allow ? 'added' : 'removed'}.`);
}

const close = runAction(closeTicket);
const claimCommand = runAction(claim);

const subCommands = {
    ticketpanel: command('Create your own ticket panel', ['newticket', 'panel'], openEditor, 'Administrator'),

    ticket: command('!ticket add/remove/claim/close', [], (message, args, context) => {
        const action = args[0]?.toLowerCase();
        if (action === 'add' || action === 'remove') return inTicket(m => setAccess(m, args, action === 'add'))(message, args, context);
        if (action === 'claim') return claimCommand(message, args, context);
        if (action === 'close') return close(message, args, context);
        return message.reply(note(0x5865F2, '`!ticket add @User`\n`!ticket remove @User`\n`!ticket claim`\n`!ticket close`\n`!ticketpanel [#channel]`'));
    }),

    close: command('Close the ticket', ['ticketclose'], close),
    claim: command('Claim the ticket', ['claimticket', 'take'], claimCommand),

    note: command('Add a staff note', ['ticketnote'], inTicket(async (message, args, { supabase }) => {
        const content = args.join(' ');
        if (!content) return fail(message, '`!note <text>`');
        await db(supabase.from('ticket_notes').insert({
            ticket_id: message.channel.id, author_id: message.author.id, author_tag: message.author.tag,
            note: content, created_at: new Date().toISOString()
        }));
        await message.delete().catch(() => {});
        return message.author.send(note(0xFEE75C, `📝 Note saved for #${message.channel.name}:\n${content}`)).catch(() => {});
    })),

    snippet: command('Quick replies: !snippet <name> | add <name> <text>', ['quickreply', 'qr'],
        async (message, args, { supabase }) => {
            const config = await getConfig(supabase, message.guild.id);
            if (!isStaff(message.member, config)) return fail(message, 'Staff only.');
            const guildId = message.guild.id;
            if (args[0]?.toLowerCase() === 'add') {
                const name = args[1]?.toLowerCase();
                const content = args.slice(2).join(' ');
                if (!name || !content) return fail(message, '`!snippet add <name> <text>`');
                await db(supabase.from('ticket_snippets').delete().eq('guild_id', guildId).eq('name', name));
                await db(supabase.from('ticket_snippets').insert({
                    guild_id: guildId, name, content, created_by: message.author.id,
                    created_by_tag: message.author.tag, created_at: new Date().toISOString()
                }));
                return ok(message, `Snippet **${name}** saved.`);
            }
            const data = await db(supabase.from('ticket_snippets').select('*').eq('guild_id', guildId));
            const found = data.find(s => s.name === args[0]?.toLowerCase());
            if (found) return message.channel.send({ content: found.content, allowedMentions: { parse: [] } });
            return message.reply(note(0x5865F2, data.map(s => `\`!snippet ${s.name}\``).join('\n') || 'No snippets yet.'));
        }),

    ticketstats: command('Ticket statistics', ['tstat'], async (message, args, { supabase }) => {
        const user = message.mentions.users.first() || message.author;
        const base = () => supabase.from('tickets').select('status').eq('guild_id', message.guild.id);
        const created = await db(base().eq('creator_id', user.id));
        const claimed = await db(base().eq('claimed_by', user.id));
        return message.reply(note(0x5865F2, `## Tickets of ${user.username}\n**Created:** ${created.length}\n**Open:** ${created.filter(t => t.status === 'open').length}\n**Claimed:** ${claimed.length}`));
    })
};

module.exports = { category: 'Tickets', subCommands, init };
