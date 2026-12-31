// Bild-Rechte: !img gibt eine Rolle, wenn die eingestellten Bedingungen erfüllt sind
const {
    ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, RoleSelectMenuBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, LabelBuilder,
    TextInputBuilder, TextInputStyle, StringSelectMenuBuilder, MessageFlags, Events
} = require('discord.js');
const { db } = require('../lib/db');
const { getConfig, updateConfig } = require('../lib/mod-config');
const { canManageRole, isDangerousRole } = require('../lib/permissions');
const { reply, usage, parseId, logModAction } = require('./moderation');
const { stats } = require('./invites');

// Einstellungen: { role, messages, level, days, voice, tag, booster, any, forced }
const defaults = () => ({ role: null, messages: 0, level: 0, days: 0, voice: 0, invites: 0, tag: false, booster: false, any: false, forced: [] });
const settingsOf = config => ({ ...defaults(), ...config.img });
const NUMBERS = {
    messages: ['Messages', 'e.g. 200', 1000000], level: ['Level', 'e.g. 5', 1000],
    days: ['Days on this server', 'e.g. 7', 3650], voice: ['Hours in voice', 'e.g. 10', 100000]
};
const hasRules = s => Boolean(s.tag || s.booster || s.invites || Object.keys(NUMBERS).some(key => s[key]));

// ===================== BEDINGUNGEN =====================
// zählt über alle Tage und Channels; Supabase liefert höchstens 1000 Zeilen auf einmal
async function total(supabase, table, field, guildId, userId, needed) {
    let sum = 0;
    for (let from = 0; ; from += 1000) {
        const rows = await db(supabase.from(table).select(field).eq('guild_id', guildId).eq('user_id', userId)
            .order('date', { ascending: false }).order('channel_id', { ascending: true }).range(from, from + 999));
        sum += rows.reduce((all, row) => all + Number(row[field]), 0);
        if (rows.length < 1000 || sum >= needed) return sum;
    }
}
const wearsTag = (user, guildId) => Boolean(user.primaryGuild?.identityEnabled && user.primaryGuild.identityGuildId === guildId);

// Ergebnis: { ok, lines }
async function check(member, s, supabase) {
    const { guild, id } = member;
    const checks = [];
    const add = (ok, text) => checks.push({ ok, text });
    if (s.messages) {
        const count = await total(supabase, 'message_stats', 'message_count', guild.id, id, s.messages);
        add(count >= s.messages, `Messages: **${Math.min(count, s.messages)}/${s.messages}**`);
    }
    if (s.level) {
        const [row] = await db(supabase.from('user_levels').select('level').eq('guild_id', guild.id).eq('user_id', id).limit(1));
        add((row?.level || 0) >= s.level, `Level: **${row?.level || 0}/${s.level}**`);
    }
    if (s.days) {
        const days = Math.floor((Date.now() - member.joinedTimestamp) / 864e5);
        add(days >= s.days, `Days on this server: **${Math.min(days, s.days)}/${s.days}**`);
    }
    if (s.voice) {
        const hours = Math.floor(await total(supabase, 'voice_stats', 'duration', guild.id, id, s.voice * 3600) / 3600);
        add(hours >= s.voice, `Hours in voice: **${Math.min(hours, s.voice)}/${s.voice}**`);
    }
    if (s.invites) {
        const [own] = await stats(supabase, guild.id, id);
        add((own?.total || 0) >= s.invites, `Invites: **${Math.max(0, Math.min(own?.total || 0, s.invites))}/${s.invites}**`);
    }
    if (s.tag) {
        const user = await member.user.fetch(true).catch(() => member.user); // der Tag im Speicher kann alt sein
        add(wearsTag(user, guild.id), 'Wear the tag of this server on your profile');
    }
    if (s.booster) add(Boolean(member.premiumSince), 'Boost this server');
    return {
        ok: checks.length > 0 && (s.any ? checks.some(c => c.ok) : checks.every(c => c.ok)),
        lines: checks.map(c => `${c.ok ? '✅' : '❌'} ${c.text}`).join('\n')
    };
}

// ===================== EINRICHTEN =====================
const describe = s => [
    ...Object.entries(NUMBERS).filter(([key]) => s[key]).map(([key, [label]]) => `• ${label}: **${s[key]}**`),
    s.invites && `• Invites: **${s.invites}**`, s.tag && '• Wears the **server tag**', s.booster && '• **Boosts** the server'
].filter(Boolean).join('\n') || '• None. Only your team can give the role with `!img @User`';

const PICTURES = 'AttachFiles';
// Rollen, mit denen man auch ohne die Bild-Rolle Bilder schicken kann
const openRoles = (guild, s) => guild.roles.cache.filter(r => r.id !== s.role && !r.managed && r.permissions.has(PICTURES) && !isDangerousRole(r));

function panel(guild, s, note) {
    const role = guild.roles.cache.get(s.role);
    const open = role ? openRoles(guild, s) : new Map();
    const list = [...open.values()].slice(0, 10).map(r => (r.id === guild.id ? '@everyone' : `${r}`)).join(' ');
    const warning = !role ? null : !role.permissions.has(PICTURES) || open.has(guild.id)
        ? `⚠️ Not active yet: ${!role.permissions.has(PICTURES) ? `${role} cannot send pictures` : '@everyone can send pictures'}. Press **Activate**.`
        : open.size ? `⚠️ These roles can send pictures too: ${list}` : '✅ Only this role can send pictures.';
    const box = new ContainerBuilder().setAccentColor(0x5865F2)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent([
            note && `**${note}**\n`, '## 🖼️ Image permissions', `**Role:** ${role || 'not chosen yet'}`,
            `**Requirements** (${s.any ? 'one is enough' : 'all needed'}):`, describe(s), warning && `\n${warning}`,
            '-# Members get the role with `!img`, your team gives it with `!img @User`.', '-# Invites as a requirement: `!img setup invites 5` or `off`'
        ].filter(Boolean).join('\n')))
        .addActionRowComponents(new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId('img_role').setPlaceholder('Choose the role')))
        .addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('img_rules').setLabel('Requirements').setEmoji('📋').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId('img_activate').setLabel('Activate').setEmoji('🔒').setStyle(ButtonStyle.Success).setDisabled(!role),
            new ButtonBuilder().setCustomId('img_off').setLabel('Turn off').setEmoji('🗑️').setStyle(ButtonStyle.Danger).setDisabled(!role)));
    return { components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

function rulesModal(s) {
    const options = [['tag', 'Wears the server tag', '🏷️'], ['booster', 'Boosts the server', '🚀'], ['any', 'One requirement is enough', '🔀']];
    // Discord erlaubt 5 Felder: 4 Zahlen und eine Auswahl
    return new ModalBuilder().setCustomId('img_save').setTitle('Requirements').addLabelComponents(
        ...Object.entries(NUMBERS).map(([key, [label, example]]) => {
            const input = new TextInputBuilder().setCustomId(key).setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(7).setPlaceholder(example);
            if (s[key]) input.setValue(String(s[key]));
            return new LabelBuilder().setLabel(label).setDescription('Empty = not needed').setTextInputComponent(input);
        }),
        new LabelBuilder().setLabel('More').setDescription('Choose nothing, one or several').setStringSelectMenuComponent(new StringSelectMenuBuilder()
            .setCustomId('more').setRequired(false).setMinValues(0).setMaxValues(options.length)
            .addOptions(options.map(([value, label, name]) => ({ value, label, emoji: { name }, default: s[value] })))));
}

const save = (supabase, guildId, values) => updateConfig(supabase, guildId, config => {
    config.img = values && { ...settingsOf(config), ...values };
    return settingsOf(config);
});

async function activate(guild, s) {
    const role = guild.roles.cache.get(s.role);
    if (!role?.editable) return '❌ My role must be above the image role.';
    if (!guild.members.me.permissions.has('ManageRoles')) return '❌ I need Manage Roles.';
    // erst der Rolle geben, dann allen anderen nehmen
    if (!role.permissions.has(PICTURES)) await role.setPermissions(role.permissions.add(PICTURES, 'EmbedLinks'), 'Image permissions');
    const { everyone } = guild.roles;
    if (everyone.permissions.has(PICTURES)) await everyone.setPermissions(everyone.permissions.remove(PICTURES), 'Image permissions');
    return '✅ Active: @everyone can no longer send pictures, the role can.';
}

async function handleInteraction(interaction, supabase) {
    const { guild, member, user } = interaction;
    if (!interaction.memberPermissions.has('Administrator')) {
        return interaction.reply({ content: '❌ Only administrators can change this.', flags: MessageFlags.Ephemeral });
    }
    const action = interaction.customId.slice(4);
    if (action === 'rules') return interaction.showModal(rulesModal(settingsOf(await getConfig(supabase, guild.id))));
    await interaction.deferUpdate();
    const show = (s, note) => interaction.editReply(panel(guild, s, note));
    const current = settingsOf(await getConfig(supabase, guild.id));

    if (action === 'role') {
        const role = guild.roles.cache.get(interaction.values[0]);
        if (!role || !canManageRole({ guild, member, author: user }, role)) return show(current, '❌ This role is managed or too high for me or you.');
        if (isDangerousRole(role)) return show(current, '❌ This role has moderator permissions. Please choose another one.');
        return show(await save(supabase, guild.id, { role: role.id, forced: role.id === current.role ? current.forced : [] }), '✅ Role saved.');
    }
    if (action === 'save') {
        const values = {};
        for (const [key, [label, , max]] of Object.entries(NUMBERS)) {
            const input = interaction.fields.getTextInputValue(key).trim();
            if (input && (!/^\d+$/.test(input) || Number(input) > max)) return show(current, `❌ ${label}: please enter a number up to ${max}. Nothing was changed.`);
            values[key] = Number(input);
        }
        const more = interaction.fields.getStringSelectValues('more') || [];
        for (const key of ['tag', 'booster', 'any']) values[key] = more.includes(key);
        return show(await save(supabase, guild.id, values), '✅ Requirements saved.');
    }
    if (action === 'activate') return show(current, await activate(guild, current));
    await save(supabase, guild.id, null);
    return show(defaults(), 'Turned off. Discord permissions stay as they are: allow **Attach Files** for @everyone again if you want.');
}

// ===================== BEFEHL =====================
async function img(message, args, { supabase }) {
    const { guild, member } = message;
    const action = args[0]?.toLowerCase();
    const isAdmin = member.permissions.has('Administrator');
    const s = settingsOf(await getConfig(supabase, guild.id));
    if (action === 'setup' && isAdmin && args[1]?.toLowerCase() === 'invites') {
        const count = args[2]?.toLowerCase() === 'off' ? 0 : /^\d{1,4}$/.test(args[2] || '') ? Number(args[2]) : null;
        if (count === null) return usage(message, '!img setup invites <number|off>');
        return message.reply(panel(guild, await save(supabase, guild.id, { invites: count }), '✅ Requirements saved.'));
    }
    if (action === 'setup') {
        return isAdmin ? message.reply(panel(guild, s)) : reply(message, 'error', 'Not Allowed', 'Only the owner and administrators can use the setup.');
    }
    const role = guild.roles.cache.get(s.role);
    if (!role) return reply(message, 'info', 'Image Permissions', 'Not set up yet. Admins: `!img setup`');
    if (!role.editable || isDangerousRole(role)) return reply(message, 'error', 'Image Permissions', 'I cannot give out this role. An admin should check `!img setup`.');

    const removing = action === 'remove';
    const id = parseId(args[removing ? 1 : 0]);
    if (!action || id === message.author.id && !removing && !isAdmin) {
        if (member.roles.cache.has(role.id)) return reply(message, 'info', 'Image Permissions', 'You can already send pictures.');
        if (!hasRules(s)) return reply(message, 'info', 'Image Permissions', 'Only the team can give you this permission.');
        const result = await check(member, s, supabase);
        if (!result.ok) return reply(message, 'error', 'Not Yet', `${s.any ? 'You need **one** of these' : 'You need **all** of these'}:\n${result.lines}`);
        await member.roles.add(role, 'Image requirements met');
        return reply(message, 'success', 'Image Permissions', `You can send pictures now! ${role}\n${result.lines}`);
    }

    if (!id) return usage(message, '!img  •  !img @User  •  !img remove @User  •  !img setup');
    if (!member.permissions.has('ManageRoles')) return reply(message, 'error', 'Not Allowed', 'You need **Manage Roles** to do this for others. Use `!img` for yourself.');
    const target = await guild.members.fetch(id).catch(() => null);
    if (!target || target.user.bot) return reply(message, 'error', 'Not Found', 'This member is not on the server.');
    const has = target.roles.cache.has(role.id);
    if (removing) {
        if (!has) return reply(message, 'info', 'Image Permissions', `${target} does not have ${role}.`);
        await target.roles.remove(role, `Removed by ${message.author.tag}`);
        if (s.forced.includes(id)) await save(supabase, guild.id, { forced: s.forced.filter(f => f !== id) });
        await logModAction(supabase, message, id, 'img_remove');
        return reply(message, 'success', 'Image Permissions', `${target} can no longer send pictures.`);
    }
    if (has) return reply(message, 'info', 'Image Permissions', `${target} can already send pictures.`);
    // Das Team darf nur vergeben, was verdient ist. Admins können mit "force" eine Ausnahme machen.
    const force = args[1]?.toLowerCase() === 'force';
    if (force && !isAdmin) return reply(message, 'error', 'Not Allowed', 'Only administrators can use `force`.');
    if (hasRules(s) && !force) {
        const result = await check(target, s, supabase);
        if (!result.ok) return reply(message, 'error', 'Not Yet', `${target} needs ${s.any ? '**one**' : '**all**'} of these:\n${result.lines}${isAdmin ? `\n\nGive it anyway: \`!img ${id} force\`` : ''}`);
    }
    await target.roles.add(role, `Given by ${message.author.tag}`);
    if (force) await updateConfig(supabase, guild.id, config => { config.img = { ...settingsOf(config), forced: [...new Set([...settingsOf(config).forced, id])].slice(-1000) }; });
    await logModAction(supabase, message, id, 'img_add');
    return reply(message, 'success', 'Image Permissions', `${target} can send pictures now. ${role}`);
}

// ===================== TAG ABGELEGT =====================
// Sonst könnte man den Tag nur kurz für die Rolle anziehen
async function handleTagLost(client, supabase, before, after) {
    const guildId = before.primaryGuild?.identityGuildId;
    if (!guildId || !wearsTag(before, guildId) || wearsTag(after, guildId)) return;
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return;
    const s = settingsOf(await getConfig(supabase, guildId));
    if (!s.tag || !s.role || s.forced.includes(after.id)) return;
    const member = await guild.members.fetch(after.id).catch(() => null);
    if (!member?.roles.cache.has(s.role) || (await check(member, s, supabase)).ok) return;
    await member.roles.remove(s.role, 'Server tag removed');
}

function init(client, supabase) {
    client.on(Events.UserUpdate, (before, after) =>
        handleTagLost(client, supabase, before, after).catch(error => console.error('Img:', error.message)));
    client.on(Events.InteractionCreate, async interaction => {
        if (!(interaction.isMessageComponent() || interaction.isModalSubmit()) || !interaction.inCachedGuild() || !interaction.customId.startsWith('img_')) return;
        try {
            await handleInteraction(interaction, supabase);
        } catch (error) {
            console.error('Img:', error.message);
            const payload = {
                content: error.missingTable ? '❌ Please run `supabase/mod_tools.sql` in Supabase first.' : '❌ Something went wrong. Check my permissions and try again.',
                flags: MessageFlags.Ephemeral
            };
            await (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
        }
    });
}

const subCommands = {
    img: { aliases: ['image', 'picperms', 'bild'], category: 'Server', description: 'Get the permission to send pictures', execute: img }
};

module.exports = { category: 'Server', subCommands, init, settingsOf, activate, NUMBERS };
