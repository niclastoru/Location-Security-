const { ContainerBuilder, TextDisplayBuilder, MessageFlags } = require('discord.js');

const PINK = 0xFF73FA;
const MAX_SHARES = 10;

// ===================== UI =====================
const reply = (message, title, body, color = PINK) => message.reply({
    components: [new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## ${title}\n${String(body).slice(0, 3800)}\n-# ${message.author.tag}`))],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] }
});
const ok = (message, body) => reply(message, '✅ Done', body, 0x57F287);
const fail = (message, body) => reply(message, '❌ Error', body, 0xED4245);

// ===================== DATEN =====================
async function db(query) {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
}

const getSettings = async (supabase, guildId) =>
    (await db(supabase.from('booster_settings').select('*').eq('guild_id', guildId).limit(1)))[0];

async function saveSettings(supabase, guildId, values) {
    const updated = await db(supabase.from('booster_settings').update(values).eq('guild_id', guildId).select());
    if (!updated.length) await db(supabase.from('booster_settings').insert({ guild_id: guildId, ...values }));
}

const getBoosterRole = async (supabase, guildId, userId) =>
    (await db(supabase.from('booster_roles').select('*').eq('guild_id', guildId).eq('user_id', userId).limit(1)))[0];

const updateRole = (supabase, guildId, userId, values) =>
    db(supabase.from('booster_roles').update(values).eq('guild_id', guildId).eq('user_id', userId));

// Rolle, Eintrag und Freigaben löschen
async function deleteBoosterRole(supabase, guild, userId, roleId) {
    await guild.roles.cache.get(roleId)?.delete('Booster role removed');
    await db(supabase.from('booster_roles').delete().eq('guild_id', guild.id).eq('user_id', userId));
    await db(supabase.from('booster_shares').delete().eq('guild_id', guild.id).eq('owner_id', userId));
}

// ===================== UNTERBEFEHLE =====================
const HELP = [
    '`!br create [Name]` – create your role',
    '`!br color <Hex>` – change color',
    '`!br name <Name>` – rename',
    '`!br icon <Emoji>` – set icon (or attach image)',
    '`!br share @User` / `!br unshare @User`',
    '`!br shares` – show shares',
    '`!br delete` – delete your role',
    '',
    '**Admin**',
    '`!br base @Role` • `!br disable` • `!br remove @User`'
].join('\n');

async function overview({ message, supabase }) {
    const settings = await getSettings(supabase, message.guild.id);
    const roles = await db(supabase.from('booster_roles').select('user_id').eq('guild_id', message.guild.id));
    return reply(message, '🚀 Booster Roles', [
        `**Status:** ${settings?.enabled === false ? '🔴 Disabled' : '🟢 Enabled'}`,
        `**Base role:** ${settings?.base_role_id ? `<@&${settings.base_role_id}>` : 'not set'}`,
        `**Created roles:** ${roles.length}`, '', HELP
    ].join('\n'));
}

// brauchen Boost
async function create({ message, args, supabase }) {
    const { guild, member, author } = message;
    const settings = await getSettings(supabase, guild.id);
    if (settings?.enabled === false) return fail(message, 'Booster roles are disabled.');
    if (await getBoosterRole(supabase, guild.id, author.id)) return fail(message, 'You already have a booster role!');

    const name = (args.join(' ') || `${author.username}'s Role`).slice(0, 100);
    const role = await guild.roles.create({
        name, color: PINK, permissions: [],
        position: Math.max(guild.members.me.roles.highest.position - 1, 1),
        reason: `Booster role for ${author.tag}`
    });
    try {
        await member.roles.add(role);
        await db(supabase.from('booster_roles').insert({
            guild_id: guild.id, user_id: author.id, role_id: role.id, role_name: name, role_color: '#FF73FA'
        }));
    } catch (error) {
        await role.delete().catch(() => {});
        throw error;
    }
    if (settings?.base_role_id) await member.roles.add(settings.base_role_id).catch(() => {});
    return ok(message, `${role} created and assigned to you!`);
}

// brauchen eine eigene Rolle
async function color({ message, args, supabase, role }) {
    const hex = args[0]?.replace('#', '').toUpperCase();
    if (!/^[0-9A-F]{6}$/.test(hex || '')) return fail(message, '`!br color <Hex>` e.g. `!br color FF73FA`');
    await role.setColor(`#${hex}`);
    await updateRole(supabase, message.guild.id, message.author.id, { role_color: `#${hex}` });
    return ok(message, `New color: #${hex}`);
}

async function rename({ message, args, supabase, role }) {
    const name = args.join(' ').slice(0, 100);
    if (!name) return fail(message, '`!br name <New Name>`');
    await role.setName(name);
    await updateRole(supabase, message.guild.id, message.author.id, { role_name: name });
    return ok(message, `Your role is now called **${name}**`);
}

async function icon({ message, args, supabase, role }) {
    if (!message.guild.features.includes('ROLE_ICONS')) return fail(message, 'Role icons need Boost Level 2.');
    const custom = args[0]?.match(/^<a?:\w+:(\d{17,20})>$/);
    const image = custom ? `https://cdn.discordapp.com/emojis/${custom[1]}.png` : message.attachments.first()?.url;
    const unicode = !custom && /\p{Extended_Pictographic}/u.test(args[0] || '') ? args[0] : null;

    if (image) await role.edit({ icon: image, unicodeEmoji: null });
    else if (unicode) await role.edit({ icon: null, unicodeEmoji: unicode });
    else return fail(message, '`!br icon <Emoji>` or attach an image.');

    await updateRole(supabase, message.guild.id, message.author.id, { role_icon: image || unicode });
    return ok(message, 'Icon set!');
}

async function share({ message, supabase, role }) {
    const target = message.mentions.members.first();
    if (!target || target.id === message.author.id) return fail(message, '`!br share @User`');
    const shares = await db(supabase.from('booster_shares').select('shared_with')
        .eq('guild_id', message.guild.id).eq('owner_id', message.author.id));
    if (shares.some(s => s.shared_with === target.id)) return fail(message, `Already shared with ${target}.`);
    if (shares.length >= MAX_SHARES) return fail(message, `Max. ${MAX_SHARES} shares.`);
    await target.roles.add(role);
    await db(supabase.from('booster_shares').insert({
        guild_id: message.guild.id, owner_id: message.author.id, shared_with: target.id
    }));
    return ok(message, `${target} now has your role!`);
}

async function unshare({ message, supabase, role }) {
    const target = message.mentions.users.first();
    if (!target || target.id === message.author.id) return fail(message, '`!br unshare @User`');
    await db(supabase.from('booster_shares').delete()
        .eq('guild_id', message.guild.id).eq('owner_id', message.author.id).eq('shared_with', target.id));
    const member = await message.guild.members.fetch(target.id).catch(() => null);
    await member?.roles.remove(role);
    return ok(message, `${target} no longer has your role.`);
}

async function shares({ message, supabase }) {
    const data = await db(supabase.from('booster_shares').select('shared_with')
        .eq('guild_id', message.guild.id).eq('owner_id', message.author.id));
    return reply(message, '🤝 Shared With', data.map(s => `<@${s.shared_with}>`).join('\n') || 'Nobody.');
}

async function remove({ message, supabase }) {
    const own = await getBoosterRole(supabase, message.guild.id, message.author.id);
    if (!own) return fail(message, 'You don\'t have a booster role!');
    await deleteBoosterRole(supabase, message.guild, message.author.id, own.role_id);
    return ok(message, 'Your booster role was deleted.');
}

// Admin
async function base({ message, supabase }) {
    const role = message.mentions.roles.first();
    if (!role) return fail(message, '`!br base @Role`');
    const tooHigh = message.author.id !== message.guild.ownerId &&
        message.member.roles.highest.comparePositionTo(role) <= 0;
    if (!role.editable || tooHigh || role.permissions.any(['Administrator', 'ManageGuild', 'ManageRoles', 'BanMembers', 'KickMembers'])) {
        return fail(message, 'This role cannot be used (too high, managed or has mod permissions).');
    }
    await saveSettings(supabase, message.guild.id, { base_role_id: role.id, enabled: true });
    await message.guild.members.fetch();
    for (const member of message.guild.members.cache.filter(m => m.premiumSince).values()) {
        await member.roles.add(role).catch(() => {});
    }
    return ok(message, `${role} is now the booster base role.`);
}

async function disableSystem({ message, supabase }) {
    await saveSettings(supabase, message.guild.id, { enabled: false });
    return ok(message, 'Booster roles disabled.');
}

async function adminRemove({ message, supabase }) {
    const target = message.mentions.users.first();
    if (!target) return fail(message, '`!br remove @User`');
    const own = await getBoosterRole(supabase, message.guild.id, target.id);
    if (!own) return fail(message, `${target} has no booster role.`);
    await deleteBoosterRole(supabase, message.guild, target.id, own.role_id);
    return ok(message, `${target}'s booster role was deleted.`);
}

// Name -> [Funktion, Voraussetzung]
const ACTIONS = {
    create: [create, 'booster'], make: [create, 'booster'],
    color: [color, 'own'], name: [rename, 'own'], rename: [rename, 'own'], icon: [icon, 'own'],
    share: [share, 'own'], unshare: [unshare, 'role'], shares: [shares],
    delete: [remove], leave: [remove],
    base: [base, 'Administrator'], disable: [disableSystem, 'Administrator'], off: [disableSystem, 'Administrator'],
    remove: [adminRemove, 'ManageRoles']
};

const subCommands = {
    br: {
        aliases: ['boosterrole'],
        description: 'Booster roles: !br create, color, name, icon, share ...',
        category: 'Booster',
        async execute(message, args, { supabase }) {
            const action = args[0]?.toLowerCase();
            if (!Object.hasOwn(ACTIONS, action || '')) return overview({ message, supabase });
            const [run, needs] = ACTIONS[action];
            const context = { message, args: args.slice(1), supabase };

            if (['booster', 'own'].includes(needs) && !message.member.premiumSince) {
                return fail(message, 'Only server boosters can use this!');
            }
            if (['own', 'role'].includes(needs)) {
                const own = await getBoosterRole(supabase, message.guild.id, message.author.id);
                context.role = own && message.guild.roles.cache.get(own.role_id);
                if (!context.role) return fail(message, 'Create a role first with `!br create`.');
            }
            if (['Administrator', 'ManageRoles'].includes(needs) && !message.member.permissions.has(needs)) {
                return fail(message, `You need **${needs}**.`);
            }
            return run(context);
        }
    }
};

// ===================== BOOST EVENT (von index.js genutzt) =====================
async function handleBoosterUpdate(oldMember, newMember, supabase) {
    if (oldMember.partial) return;
    const started = !oldMember.premiumSince && newMember.premiumSince;
    const stopped = oldMember.premiumSince && !newMember.premiumSince;
    if (!started && !stopped) return;

    const { guild } = newMember;
    const settings = await getSettings(supabase, guild.id);
    if (started) {
        if (settings?.enabled && settings.base_role_id) await newMember.roles.add(settings.base_role_id).catch(() => {});
        return;
    }
    const own = await getBoosterRole(supabase, guild.id, newMember.id);
    if (own) await deleteBoosterRole(supabase, guild, newMember.id, own.role_id);
    if (settings?.base_role_id) await newMember.roles.remove(settings.base_role_id).catch(() => {});
}

module.exports = { category: 'Booster', subCommands, handleBoosterUpdate };
