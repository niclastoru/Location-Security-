const {
    ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ChannelType, Events
} = require('discord.js');
const { starboardStats, starboardTop, starboardSetup, starboardConfig } = require('./starboard');
const { embedCreate } = require('./embed');

// ===================== UI =====================
const COLORS = { success: [0x57F287, '✅'], error: [0xED4245, '❌'], info: [0x5865F2, '🌐'] };
const text = content => new TextDisplayBuilder().setContent(String(content).slice(0, 3900));
const container = (color, content) => new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(text(content));
const v2 = (box, mentions = { parse: [] }) =>
    ({ components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: mentions });

const reply = (message, type, title, body) => message.reply(v2(
    container(COLORS[type][0], `## ${COLORS[type][1]} ${title}\n${body}`)
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(text(`-# ${message.author.tag}`))));
const ok = (message, title, body) => reply(message, 'success', title, body);
const fail = (message, body) => reply(message, 'error', 'Error', body);
const info = (message, title, body) => reply(message, 'info', title, body);

// ===================== HELPER =====================
async function db(query) {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
}

// löschen + einfügen: funktioniert auch ohne Unique-Constraint
async function replaceRow(supabase, table, guildId, values) {
    await db(supabase.from(table).delete().eq('guild_id', guildId));
    await db(supabase.from(table).insert({ guild_id: guildId, ...values }));
}

async function isBotOwner(message) {
    if (process.env.OWNER_ID) return message.author.id === process.env.OWNER_ID;
    const { owner } = await message.client.application.fetch();
    return owner?.members ? owner.members.has(message.author.id) : owner?.id === message.author.id;
}

const command = (description, aliases, execute, permissions = 'Administrator') =>
    ({ description, aliases, permissions, category: 'Server', execute });

// Rollen, die automatisch vergeben werden, dürfen nicht gefährlich sein
function roleProblem(message, role) {
    if (role.id === message.guild.id || !role.editable) return 'I cannot assign this role (too high or managed).';
    if (role.permissions.any(['Administrator', 'ManageGuild', 'ManageRoles', 'BanMembers', 'KickMembers'])) {
        return 'Roles with moderation permissions cannot be given automatically.';
    }
    if (message.author.id !== message.guild.ownerId && message.member.roles.highest.comparePositionTo(role) <= 0) {
        return 'This role is not below your highest role.';
    }
    return null;
}

function roleCommand(table, title, description, aliases) {
    return command(description, aliases, async (message, args, { supabase }) => {
        const action = args[0]?.toLowerCase();
        const role = message.mentions.roles.first();
        if (action === 'set' && role) {
            const problem = roleProblem(message, role);
            if (problem) return fail(message, problem);
            await replaceRow(supabase, table, message.guild.id, { role_id: role.id });
            return ok(message, `${title} Set`, `${role}`);
        }
        if (action === 'remove' || action === 'delete') {
            await db(supabase.from(table).delete().eq('guild_id', message.guild.id));
            return ok(message, `${title} Removed`, 'Disabled.');
        }
        const data = await db(supabase.from(table).select('role_id').eq('guild_id', message.guild.id).limit(1));
        const name = aliases[0];
        return info(message, title, `Current: ${data[0] ? `<@&${data[0].role_id}>` : 'none'}\n\n\`!${name} set @Role\`\n\`!${name} remove\``);
    });
}

async function setPrefix(message, supabase, prefix) {
    await replaceRow(supabase, 'custom_prefixes', message.guild.id, { prefix });
    message.client.prefixes.set(message.guild.id, prefix);
    return ok(message, 'Prefix', `New prefix: \`${prefix}\``);
}
const showPrefix = message => info(message, 'Prefix', `Current prefix: \`${message.client.prefixes.get(message.guild.id) || '!'}\``);

// gleiches Design wie beim echten Join (index.js)
function welcomeCard(w, member) {
    const values = {
        '{user.mention}': member.toString(), '{user}': member.user.username,
        '{server}': member.guild.name, '{membercount}': member.guild.memberCount
    };
    const body = w.message.replace(/\{(user\.mention|user|server|membercount)\}/g, k => values[k]);
    const color = parseInt(w.embed_color?.replace('#', ''), 16);
    const box = container(Number.isNaN(color) ? 0xFFA500 : color,
        `## Willkommen auf ${member.guild.name}\n${member}\n\n${body}`);
    if (w.image_url) {
        box.addMediaGalleryComponents(new MediaGalleryBuilder()
            .addItems(new MediaGalleryItemBuilder().setURL(w.image_url)));
    }
    return box;
}

const getWelcomes = (supabase, guildId) => db(supabase.from('welcome_messages').select('*').eq('guild_id', guildId));

// ===================== VANITY-ROLLE =====================
function init(client, supabase) {
    const uses = new Map();
    const readUses = async guild =>
        guild.vanityURLCode ? (await guild.fetchVanityData().catch(() => null))?.uses : undefined;

    client.once(Events.ClientReady, async () => {
        for (const guild of client.guilds.cache.values()) uses.set(guild.id, await readUses(guild));
    });
    client.on(Events.GuildMemberAdd, async member => {
        try {
            const before = uses.get(member.guild.id);
            const after = await readUses(member.guild);
            uses.set(member.guild.id, after);
            if (before === undefined || after === undefined || after <= before) return;
            const { data } = await supabase.from('vanity_role').select('role_id').eq('guild_id', member.guild.id).limit(1);
            if (data?.[0]) await member.roles.add(data[0].role_id);
        } catch (error) {
            console.error('Vanity-Role:', error.message);
        }
    });
}

// ===================== COMMANDS =====================
const subCommands = {
    autorole: roleCommand('autorole', 'Auto-Role', 'Role for new members', ['auto-role', 'joinrole']),
    'vanity-role': roleCommand('vanity_role', 'Vanity Role', 'Role for vanity URL joins', ['vanityrole', 'vrole']),

    guildwhitelist: command('Manage server whitelist (bot owner)', ['guild-wl', 'serverwhitelist'], async (message, args, { supabase }) => {
        if (!await isBotOwner(message)) return fail(message, 'Only the bot owner can use this.');
        const action = args[0]?.toLowerCase();
        const id = args[1]?.match(/^\d{17,20}$/)?.[0];
        if (action === 'list') {
            const data = await db(supabase.from('guild_whitelist').select('guild_id'));
            return info(message, 'Guild Whitelist', data.map(g => `🆔 ${g.guild_id}`).join('\n') || 'Empty.');
        }
        if (!['add', 'remove'].includes(action) || !id) return fail(message, '`!guildwhitelist <add|remove|list> [ServerID]`');
        await db(supabase.from('guild_whitelist').delete().eq('guild_id', id));
        if (action === 'add') await db(supabase.from('guild_whitelist').insert({ guild_id: id, added_by: message.author.id }));
        return ok(message, 'Whitelist', `${action === 'add' ? 'Added' : 'Removed'}: ${id}`);
    }),

    prefix: command('Change the prefix', ['setprefix', 'newprefix'], (message, args, { supabase }) => {
        if (!args[0]) return showPrefix(message);
        if (args[0].length > 5) return fail(message, 'Max. 5 characters.');
        return setPrefix(message, supabase, args[0]);
    }),
    'prefix-remove': command('Reset the prefix', ['prefix-delete', 'resetprefix'], (message, args, { supabase }) =>
        setPrefix(message, supabase, '!')),
    'prefix-view': command('Show the prefix', ['prefix-show', 'showprefix'], showPrefix, undefined),

    ticketpanel: command('Create a ticket panel', ['ticket-panel', 'ticketsetup'], async (message, args, { supabase }) => {
        const action = args[0]?.toLowerCase();
        const { guild } = message;

        if (action === 'create' || action === 'setup') {
            const channel = message.mentions.channels.first() || message.channel;
            const query = args.slice(1).filter(a => !/^<[#@]/.test(a)).join(' ').toLowerCase() || 'tickets';
            const category = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory &&
                (c.id === query || c.name.toLowerCase() === query))
                || await guild.channels.create({ name: 'Tickets', type: ChannelType.GuildCategory });

            // Format passt zur index.js: ticket_<typ>_<kategorie>
            const button = new ButtonBuilder().setCustomId(`ticket_support_${category.id}`)
                .setLabel('Open Ticket').setEmoji('🎫').setStyle(ButtonStyle.Primary);
            const box = container(0x5865F2, `## 🎫 Create Ticket\nClick the button to open a ticket!\n-# ${guild.name}`)
                .addActionRowComponents(new ActionRowBuilder().addComponents(button));
            const panel = await channel.send(v2(box));
            await db(supabase.from('ticket_panels').insert({
                guild_id: guild.id, channel_id: channel.id, message_id: panel.id,
                category_id: category.id, support_role_id: message.mentions.roles.first()?.id || null
            }));
            return ok(message, 'Ticket Panel', `Created in ${channel}, category **${category.name}**.`);
        }

        const panels = await db(supabase.from('ticket_panels').select('*').eq('guild_id', guild.id));
        if (action === 'remove' || action === 'delete') {
            for (const p of panels) {
                await guild.channels.cache.get(p.channel_id)?.messages.delete(p.message_id).catch(() => {});
            }
            await db(supabase.from('ticket_panels').delete().eq('guild_id', guild.id));
            return ok(message, 'Ticket Panel', `${panels.length} panel(s) removed.`);
        }
        const list = panels.map(p => `<#${p.channel_id}> → <#${p.category_id}>`).join('\n');
        return info(message, 'Ticket Panel', `${list || 'No panel yet.'}\n\n\`!ticketpanel create [#channel] [category]\`\n\`!ticketpanel remove\``);
    }),

    'welcome-add': command('Set a welcome message', ['welcome-set', 'setwelcome'], async (message, args, { supabase }) => {
        const channel = message.mentions.channels.first();
        // Zeilenumbrüche bleiben erhalten
        const content = message.content.replace(/^\S+\s+<#\d+>\s*/, '').replace(/\s+(add\s+)?embed\s*$/i, '')
            .replace(/^["']|["']$/g, '');
        if (!channel || !args[0]?.startsWith('<#') || !content) {
            return fail(message, '`!welcome-add #channel <Message>`\nPlaceholders: {user} {user.mention} {server} {membercount}');
        }
        const [old] = await db(supabase.from('welcome_messages').select('*')
            .eq('guild_id', message.guild.id).eq('channel_id', channel.id));
        const values = { message: content, send_as_embed: true };
        if (old) {
            await db(supabase.from('welcome_messages').update(values)
                .eq('guild_id', message.guild.id).eq('channel_id', channel.id));
        } else {
            await db(supabase.from('welcome_messages').insert({
                guild_id: message.guild.id, channel_id: channel.id, embed_color: '#FFA500', ...values
            }));
        }
        return ok(message, 'Welcome Saved', `${channel}\n${content}`);
    }),

    'welcome-style': command('Set welcome color and image', ['wstyle'], async (message, args, { supabase }) => {
        const channel = message.mentions.channels.first();
        const color = args.find(a => /^#[0-9a-f]{6}$/i.test(a));
        const image = args.find(a => a.startsWith('https://'));
        if (!channel || (!color && !image)) return fail(message, '`!welcome-style #channel [#FF0000] [https://image-url]`');
        const values = { ...(color && { embed_color: color }), ...(image && { image_url: image }) };
        const data = await db(supabase.from('welcome_messages').update(values)
            .eq('guild_id', message.guild.id).eq('channel_id', channel.id).select());
        return data.length ? ok(message, 'Style Saved', `${channel}`) : fail(message, 'Use `!welcome-add` first.');
    }),

    'welcome-remove': command('Remove a welcome message', ['welcome-delete', 'delwelcome'], async (message, args, { supabase }) => {
        const channel = message.mentions.channels.first();
        if (!channel) return fail(message, '`!welcome-remove #channel`');
        const data = await db(supabase.from('welcome_messages').delete()
            .eq('guild_id', message.guild.id).eq('channel_id', channel.id).select());
        return data.length ? ok(message, 'Welcome Removed', `${channel}`) : fail(message, 'No welcome message there.');
    }),

    'welcome-list': command('List welcome messages', ['welcomes', 'listwelcome'], async (message, args, { supabase }) => {
        const data = await getWelcomes(supabase, message.guild.id);
        return info(message, `Welcome Messages (${data.length})`,
            data.map(w => `<#${w.channel_id}>\n${w.message.slice(0, 100)}`).join('\n\n') || 'None configured.');
    }),

    'welcome-view': command('Preview a welcome message', ['welcome-show', 'showwelcome'], async (message, args, { supabase }) => {
        const channel = message.mentions.channels.first();
        if (!channel) return fail(message, '`!welcome-view #channel`');
        const w = (await getWelcomes(supabase, message.guild.id)).find(r => r.channel_id === channel.id);
        return w ? message.reply(v2(welcomeCard(w, message.member))) : fail(message, 'No welcome message there.');
    }),

    welcome: command('Welcome help and test', ['welcome-info'], async (message, args, { supabase }) => {
        if (args[0]?.toLowerCase() !== 'test') {
            return info(message, 'Welcome Commands',
                '`!welcome-add #channel <Message>`\n`!welcome-style #channel [color] [image]`\n`!welcome-view #channel`\n`!welcome-list`\n`!welcome-remove #channel`\n`!welcome test`');
        }
        const data = await getWelcomes(supabase, message.guild.id);
        let sent = 0;
        for (const w of data) {
            const channel = message.guild.channels.cache.get(w.channel_id);
            if (!channel) continue;
            await channel.send(v2(welcomeCard(w, message.member), { users: [message.author.id] }));
            sent++;
        }
        return sent ? ok(message, 'Test Sent', `${sent} message(s).`) : fail(message, 'No welcome messages configured.');
    }),

    // Starboard und Embed Builder liegen in ihren eigenen Dateien
    starboard: command('Setup starboard', ['sb', 'starboard-setup'], async (m, args, ctx) => m.reply(await starboardSetup(m, args, ctx))),
    starboardconfig: command('Configure starboard', ['sbconfig'], async (m, args, ctx) => m.reply(await starboardConfig(m, args, ctx))),
    starboardstats: command('Starboard stats', ['sbstats', 'sbstat'], async (m, args, ctx) => m.reply(await starboardStats(m, args, ctx)), undefined),
    starboardtop: command('Top starred messages', ['sbtop', 'sbleaderboard'], async (m, args, ctx) => m.reply(await starboardTop(m, args, ctx)), undefined),

    embed: command('Create custom embeds', ['eb', 'embedbuilder'], (message, args, { client, supabase }) => {
        if (args[0]?.toLowerCase() === 'create') return embedCreate(message, args.slice(1), client, supabase);
        return info(message, '🎨 Embed Builder', '`!embed create <name>`\nExample: `!embed create welcome`');
    }, 'ManageMessages')
};

module.exports = { category: 'Server', subCommands, init };
