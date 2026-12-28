const {
    ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    ModalBuilder, TextInputBuilder, TextInputStyle, UserSelectMenuBuilder,
    MessageFlags, ChannelType, PermissionFlagsBits: P, Events
} = require('discord.js');

const vmCache = new Map();

// ===================== UI =====================
const text = content => new TextDisplayBuilder().setContent(content);
const card = (color, content) => new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(text(content));
const v2 = (components, extra = 0) =>
    ({ components, flags: MessageFlags.IsComponentsV2 | extra, allowedMentions: { parse: [] } });
const result = (ok, content) => v2([card(ok ? 0x57F287 : 0xED4245, `${ok ? '✅' : '❌'} ${content}`)]);
const good = content => ({ ok: true, content });
const bad = content => ({ ok: false, content });

// ===================== DATEN =====================
async function db(query) {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
}

async function loadConfig(guildId, supabase) {
    if (vmCache.has(guildId)) return vmCache.get(guildId);
    const [row] = await db(supabase.from('voicemaster_config').select('*').eq('guild_id', guildId).limit(1));
    if (!row) return null;
    const channels = await db(supabase.from('voicemaster_channels').select('*').eq('guild_id', guildId));
    const config = {
        jtcChannel: row.jtc_channel,
        interfaceChannel: row.interface_channel,
        voiceChannels: new Map(channels.map(c => [c.channel_id, c.owner_id]))
    };
    vmCache.set(guildId, config);
    return config;
}

async function setOwner(supabase, config, channel, userId) {
    await db(supabase.from('voicemaster_channels').update({ owner_id: userId }).eq('channel_id', channel.id));
    const previous = config.voiceChannels.get(channel.id);
    config.voiceChannels.set(channel.id, userId);
    if (previous) await channel.permissionOverwrites.delete(previous).catch(() => {});
    await channel.permissionOverwrites.edit(userId, { ViewChannel: true, Connect: true, Speak: true, Stream: true });
}

// ===================== AKTIONEN (Buttons und Befehle) =====================
const overwrite = (permission, value, message) => async ({ channel }) => {
    await channel.permissionOverwrites.edit(channel.guild.roles.everyone, { [permission]: value });
    return good(message);
};

const changeLimit = delta => async ({ channel }) => {
    const limit = Math.min(Math.max(channel.userLimit + delta, 0), 99);
    await channel.setUserLimit(limit);
    return good(`User limit: **${limit || 'unlimited'}**`);
};

const ACTIONS = {
    lock: overwrite('Connect', false, '🔒 Channel locked.'),
    unlock: overwrite('Connect', null, '🔓 Channel unlocked.'),
    hide: overwrite('ViewChannel', false, '👻 Channel hidden.'),
    reveal: overwrite('ViewChannel', null, '👁️ Channel visible.'),
    plus: changeLimit(1),
    minus: changeLimit(-1),
    limit: async ({ channel, value }) => {
        const limit = Number(value);
        if (value === '' || !Number.isInteger(limit) || limit < 0 || limit > 99) return bad('Limit must be 0-99.');
        await channel.setUserLimit(limit);
        return good(`User limit: **${limit || 'unlimited'}**`);
    },
    rename: async ({ channel, value }) => {
        if (!value) return bad('Please enter a name.');
        // Discord erlaubt nur 2 Umbenennungen pro 10 Minuten
        const done = await Promise.race([
            channel.setName(`🎤 ${value}`.slice(0, 100)).then(() => true),
            new Promise(resolve => setTimeout(resolve, 2500, false))
        ]);
        return done ? good('Channel renamed.') : good('Rename queued (Discord limits renames to 2 per 10 minutes).');
    },
    claim: async ({ channel, member, config, supabase }) => {
        const owner = config.voiceChannels.get(channel.id);
        if (channel.members.has(owner)) return bad('The owner is still in the channel.');
        await setOwner(supabase, config, channel, member.id);
        return good('👑 You are now the owner.');
    },
    transfer: async ({ channel, member, config, supabase, target }) => {
        if (!target || target.id === member.id || target.voice.channelId !== channel.id) {
            return bad('Choose someone who is in your channel.');
        }
        await setOwner(supabase, config, channel, target.id);
        return good(`${target} is now the owner.`);
    },
    ban: async ({ channel, member, target }) => {
        if (!target || target.id === member.id) return bad('Choose another user.');
        if (target.permissions.has(P.Administrator)) return bad('You cannot ban an admin.');
        await channel.permissionOverwrites.edit(target.id, { Connect: false });
        if (target.voice.channelId === channel.id) await target.voice.disconnect();
        return good(`${target} is banned from your channel.`);
    },
    unban: async ({ channel, target }) => {
        if (!target) return bad('Choose a user.');
        await channel.permissionOverwrites.delete(target.id);
        return good(`${target} is unbanned.`);
    },
    kick: async ({ channel, member, target }) => {
        if (!target || target.id === member.id || target.voice.channelId !== channel.id) {
            return bad('Choose someone who is in your channel.');
        }
        await target.voice.disconnect();
        return good(`${target} was disconnected.`);
    },
    delete: async ({ channel, config, supabase }) => {
        await db(supabase.from('voicemaster_channels').delete().eq('channel_id', channel.id));
        config.voiceChannels.delete(channel.id);
        await channel.delete();
        return good('Channel deleted.');
    },
    activity: async ({ channel }) => {
        const invite = await channel.createInvite({ targetApplication: '880218394199220334', targetType: 2, maxAge: 300 });
        return good(`🎮 [Open YouTube Together](https://discord.gg/${invite.code})`);
    },
    info: async ({ channel, config }) => {
        const owner = config.voiceChannels.get(channel.id);
        const locked = !channel.permissionsFor(channel.guild.roles.everyone).has(P.Connect);
        return good(`**${channel.name}**\n👑 ${owner ? `<@${owner}>` : 'No owner'}\n👥 ${channel.members.size}/${channel.userLimit || '∞'}\n🎵 ${channel.bitrate / 1000} kbps\n${locked ? '🔒 Locked' : '🔓 Public'}`);
    }
};
const ANYONE = ['claim', 'info'];

async function runAction(name, member, supabase, extra = {}) {
    const channel = member.voice.channel;
    const config = await loadConfig(member.guild.id, supabase);
    if (!config) return bad('VoiceMaster is not set up.');
    if (!channel || !config.voiceChannels.has(channel.id)) return bad('Join a VoiceMaster channel first.');
    if (!ANYONE.includes(name) && config.voiceChannels.get(channel.id) !== member.id) {
        return bad('Only the channel owner can do that.');
    }
    return ACTIONS[name]({ channel, member, config, supabase, ...extra });
}

// ===================== INTERFACE =====================
// [Button-ID, Emoji, Beschreibung]
const BUTTONS = [
    ['lock', '🔒', 'Lock'], ['unlock', '🔓', 'Unlock'], ['hide', '👻', 'Hide'], ['reveal', '👁️', 'Reveal'], ['rename', '✏️', 'Rename'],
    ['limit_plus', '⬆️', 'Limit up'], ['limit_minus', '⬇️', 'Limit down'], ['claim', '👑', 'Claim'], ['transfer', '➡️', 'Transfer'], ['delete', '🗑️', 'Delete'],
    ['disconnect', '👢', 'Disconnect user'], ['activity', '🎮', 'Activity'], ['info', 'ℹ️', 'Info']
];

function interfaceCard() {
    const lines = BUTTONS.map(([, emoji, label]) => `${emoji} ${label}`);
    const box = card(0x5865F2, '## 🎙️ VoiceMaster\nJoin **➕ Join to Create**, then control your channel here.')
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(text(lines.join(' • ')))
        .addSeparatorComponents(new SeparatorBuilder());
    for (let i = 0; i < BUTTONS.length; i += 5) {
        box.addActionRowComponents(new ActionRowBuilder().addComponents(BUTTONS.slice(i, i + 5).map(([id, emoji]) =>
            new ButtonBuilder().setCustomId(`vm_${id}`).setEmoji(emoji).setStyle(ButtonStyle.Secondary))));
    }
    return box;
}

// wird von index.js aufgerufen
async function handleVoiceMasterButton(interaction, client, supabase) {
    const id = interaction.customId.slice(3);
    const name = { limit_plus: 'plus', limit_minus: 'minus', disconnect: 'kick' }[id] || id;
    const { member, guild } = interaction;

    // Modal muss vor jeder anderen Antwort kommen
    if (name === 'rename') {
        const modalId = `vm_modal_${interaction.id}`;
        await interaction.showModal(new ModalBuilder().setCustomId(modalId).setTitle('Rename channel').addComponents(
            new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('New name')
                .setStyle(TextInputStyle.Short).setMaxLength(90).setRequired(true))));
        const form = await interaction.awaitModalSubmit({ time: 120000, filter: i => i.customId === modalId }).catch(() => null);
        if (!form) return;
        await form.deferReply({ flags: MessageFlags.Ephemeral });
        const r = await runAction('rename', form.member, supabase, { value: form.fields.getTextInputValue('name').trim() });
        return form.editReply(result(r.ok, r.content));
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!ACTIONS[name]) return interaction.editReply(result(false, 'Unknown button. Ask an admin to run `voicemaster panel`.'));

    if (name === 'transfer' || name === 'kick') {
        const menu = new UserSelectMenuBuilder().setCustomId('vmpick').setPlaceholder('Choose a user');
        const reply = await interaction.editReply(v2([card(0x5865F2, name === 'kick' ? '👢 Disconnect who?' : '➡️ New owner?')
            .addActionRowComponents(new ActionRowBuilder().addComponents(menu))]));
        const pick = await reply.awaitMessageComponent({ time: 60000 }).catch(() => null);
        if (!pick) return interaction.editReply(result(false, 'Timed out.'));
        await pick.deferUpdate();
        const target = await guild.members.fetch(pick.values[0]);
        const r = await runAction(name, member, supabase, { target });
        return interaction.editReply(result(r.ok, r.content));
    }

    const r = await runAction(name, member, supabase);
    return interaction.editReply(result(r.ok, r.content));
}

// ===================== JOIN TO CREATE =====================
const creating = new Set();

async function handleJoinToCreate(newState, client, supabase) {
    const { guild, member, channelId } = newState;
    const config = channelId && await loadConfig(guild.id, supabase);
    if (!config || channelId !== config.jtcChannel || creating.has(member.id)) return;
    creating.add(member.id);
    let channel;
    try {
        const parent = newState.channel.parent;
        // Rechte der Kategorie übernehmen, damit private Kategorien privat bleiben
        const inherited = parent?.permissionOverwrites.cache
            .filter(o => o.id !== member.id && o.id !== client.user.id)
            .map(o => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny })) || [];
        channel = await guild.channels.create({
            name: `🎤 ${member.user.username}'s Channel`.slice(0, 100),
            type: ChannelType.GuildVoice,
            parent,
            permissionOverwrites: [
                ...inherited,
                { id: member.id, allow: [P.ViewChannel, P.Connect, P.Speak, P.Stream] },
                { id: client.user.id, allow: [P.ViewChannel, P.Connect, P.ManageChannels] }
            ]
        });
        await db(supabase.from('voicemaster_channels').insert({
            guild_id: guild.id, channel_id: channel.id, owner_id: member.id
        }));
        config.voiceChannels.set(channel.id, member.id);
        await member.voice.setChannel(channel);
    } catch (error) {
        console.error('VoiceMaster:', error.message);
        if (channel) {
            config.voiceChannels.delete(channel.id);
            await channel.delete().catch(() => {});
            await supabase.from('voicemaster_channels').delete().eq('channel_id', channel.id);
        }
    } finally {
        creating.delete(member.id);
    }
}

// leere Channels nach einem Neustart aufräumen
function init(client, supabase) {
    client.once(Events.ClientReady, () => setTimeout(async () => {
        for (const [guildId, config] of vmCache) {
            for (const channelId of config.voiceChannels.keys()) {
                const channel = client.guilds.cache.get(guildId)?.channels.cache.get(channelId);
                if (channel?.members.size) continue;
                await channel?.delete().catch(() => {});
                await supabase.from('voicemaster_channels').delete().eq('channel_id', channelId);
                config.voiceChannels.delete(channelId);
            }
        }
    }, 10000));
}

// ===================== SETUP =====================
async function removeSystem(guild, supabase) {
    const config = await loadConfig(guild.id, supabase);
    if (!config) return;
    for (const id of [config.jtcChannel, config.interfaceChannel, ...config.voiceChannels.keys()]) {
        await guild.channels.cache.get(id)?.delete().catch(() => {});
    }
    await db(supabase.from('voicemaster_config').delete().eq('guild_id', guild.id));
    await db(supabase.from('voicemaster_channels').delete().eq('guild_id', guild.id));
    vmCache.delete(guild.id);
}

async function admin(message, action, supabase) {
    if (!message.member.permissions.has(P.Administrator)) return result(false, 'You need **Administrator**.');
    const { guild, client } = message;
    if (action === 'panel') {
        await message.channel.send(v2([interfaceCard()]));
        return result(true, 'Panel sent.');
    }
    await removeSystem(guild, supabase);
    if (action === 'reset') return result(true, 'VoiceMaster has been reset.');

    const jtc = await guild.channels.create({ name: '➕ Join to Create', type: ChannelType.GuildVoice, userLimit: 1 });
    const panel = await guild.channels.create({
        name: '🎤｜interface', type: ChannelType.GuildText,
        permissionOverwrites: [
            { id: guild.id, allow: [P.ViewChannel], deny: [P.SendMessages] },
            { id: client.user.id, allow: [P.ViewChannel, P.SendMessages] }
        ]
    });
    await panel.send(v2([interfaceCard()]));
    await db(supabase.from('voicemaster_config').insert({
        guild_id: guild.id, jtc_channel: jtc.id, interface_channel: panel.id
    }));
    vmCache.set(guild.id, { jtcChannel: jtc.id, interfaceChannel: panel.id, voiceChannels: new Map() });
    return result(true, `Setup complete!\n**Join to Create:** ${jtc}\n**Interface:** ${panel}`);
}

// ===================== COMMANDS =====================
const USER_ACTIONS = ['lock', 'unlock', 'hide', 'reveal', 'claim', 'transfer', 'limit', 'rename', 'ban', 'unban', 'kick', 'delete', 'info'];
const HELP = `## 🎙️ VoiceMaster\n${USER_ACTIONS.map(a => `\`vm ${a}\``).join(' ')}\n\n**Admin:** \`vm setup\` \`vm panel\` \`vm reset\``;

async function userCommand(message, action, args, supabase) {
    const id = args[0]?.match(/^(?:<@!?)?(\d{17,20})>?$/)?.[1];
    const target = id && await message.guild.members.fetch(id).catch(() => null);
    const r = await runAction(action, message.member, supabase, { target, value: args.join(' ').trim() });
    return message.reply(result(r.ok, r.content));
}

const command = (description, aliases, execute) => ({ description, aliases, category: 'Voicemaster', execute });

const subCommands = {
    voicemaster: command('VoiceMaster: vm help', ['vm'], async (message, args, { supabase }) => {
        const action = args[0]?.toLowerCase();
        if (['setup', 'panel', 'reset'].includes(action)) return message.reply(await admin(message, action, supabase));
        if (USER_ACTIONS.includes(action)) return userCommand(message, action, args.slice(1), supabase);
        return message.reply(v2([card(0x5865F2, HELP)]));
    })
};

// Kurzformen: vlock, vunlock, vhide ...
for (const [name, action] of [['vlock', 'lock'], ['vunlock', 'unlock'], ['vhide', 'hide'], ['vunhide', 'reveal'],
    ['vclaim', 'claim'], ['vtransfer', 'transfer'], ['vlimit', 'limit'], ['vrename', 'rename'], ['vban', 'ban'], ['vunban', 'unban']]) {
    subCommands[name] = command(`Voice: ${action}`, [], (message, args, { supabase }) =>
        userCommand(message, action, args, supabase));
}

module.exports = {
    category: 'Voicemaster', subCommands, init,
    handleVoiceMasterButton, handleJoinToCreate, vmCache, loadConfig
};
