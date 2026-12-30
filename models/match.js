// Freunde und Zockerpartner finden. Kein Dating: Altersgruppen bleiben getrennt.
// Tabellen: supabase/social_extras.sql
const {
    ContainerBuilder, TextDisplayBuilder, SectionBuilder, ThumbnailBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType,
    ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder, MessageFlags, Events, escapeMarkdown
} = require('discord.js');
const { db, saveRow } = require('../lib/db');
const { checkText } = require('../lib/text-filter');

const AGES = { a: '13–15', b: '16–17', c: '18+' };
const LOOKING = { friends: ['Friends', '👋'], gaming: ['Gaming partner', '🎮'], voice: ['Voice chats', '🎙️'], music: ['Music', '🎵'], learning: ['Learning together', '📚'] };
const DAY = 864e5;

// ===================== UI =====================
const button = (id, label, emoji, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style);
function box(color, content, buttons = [], thumbnail) {
    const text = new TextDisplayBuilder().setContent(content);
    const container = new ContainerBuilder().setAccentColor(color);
    if (thumbnail) container.addSectionComponents(new SectionBuilder().addTextDisplayComponents(text).setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnail)));
    else container.addTextDisplayComponents(text);
    if (buttons.length) container.addActionRowComponents(new ActionRowBuilder().addComponents(buttons));
    return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
const BLUE = 0x5865F2, GREEN = 0x57F287, RED = 0xED4245;
const EDIT = button('mt_edit', 'My profile', '📝', ButtonStyle.Primary);
const FIND = button('mt_find', 'Find people', '🔎', ButtonStyle.Success);
const PAUSE = button('mt_pause', 'Leave', '🚪');
const panel = guild => box(BLUE, [
    `## 🤝 Find friends on ${escapeMarkdown(guild.name)}`,
    '1. Fill in **My profile**',
    '2. Press **Find people** and choose who you like',
    '3. If both say yes, I open a private chat for you two',
    '',
    '-# For friends and gaming only, no dating. You only see people of your age group. Choose your real age.',
    '-# Never share your address, school, phone number or passwords. The server team can read the chats.'
].join('\n'), [EDIT, FIND, PAUSE]);

// ===================== DATEN =====================
const one = async query => (await db(query.limit(1)))[0];
const getConfig = (supabase, guildId) => one(supabase.from('match_config').select('*').eq('guild_id', guildId));
const getProfile = (supabase, guildId, userId) =>
    one(supabase.from('match_profiles').select('*').eq('guild_id', guildId).eq('user_id', userId));
const saveProfile = (supabase, guildId, userId, values) =>
    saveRow(supabase, 'match_profiles', ['guild_id', 'user_id'], { guild_id: guildId, user_id: userId, ...values });
const getChoice = async (supabase, guildId, userId, targetId) => (await one(supabase.from('match_choices').select('choice')
    .eq('guild_id', guildId).eq('user_id', userId).eq('target_id', targetId)))?.choice;
const choose = (supabase, guildId, userId, targetId, choice) => db(supabase.from('match_choices')
    .upsert({ guild_id: guildId, user_id: userId, target_id: targetId, choice }, { onConflict: 'guild_id,user_id,target_id' }));
const pairKey = (a, b) => [a, b].sort();
const ready = profile => Boolean(profile?.active && !profile.banned && profile.age_group);

// ===================== SUCHEN =====================
async function findCandidate(guild, supabase, me) {
    const base = table => supabase.from(table).select('*').eq('guild_id', guild.id);
    const [people, mine, onMe] = await Promise.all([
        db(base('match_profiles').eq('age_group', me.age_group).eq('active', true).eq('banned', false).order('updated_at', { ascending: false }).limit(500)),
        db(base('match_choices').eq('user_id', me.user_id).limit(1000)),
        db(base('match_choices').eq('target_id', me.user_id).limit(1000))
    ]);
    const seen = new Set([me.user_id, ...mine.map(c => c.target_id)]);
    const theirs = new Map(onMe.map(c => [c.user_id, c.choice]));
    const shared = (a, b) => a.filter(x => b.includes(x)).length;
    const ranked = people.filter(p => !seen.has(p.user_id) && !['no', 'block'].includes(theirs.get(p.user_id)))
        .map(p => ({
            p, score: shared(p.looking, me.looking) * 2 + shared(p.interests, me.interests) * 3 + (theirs.get(p.user_id) === 'yes' ? 5 : 0) + Math.random()
        })).sort((a, b) => b.score - a.score);
    for (const { p } of ranked) {
        const member = await guild.members.fetch(p.user_id).catch(() => null); // hat vielleicht den Server verlassen
        if (member) return { profile: p, member };
    }
    return null;
}

function candidateCard({ profile, member }, me) {
    const same = profile.interests.filter(i => me.interests.includes(i));
    return box(BLUE, [
        `## ${escapeMarkdown(member.displayName)}`,
        `**Looking for:** ${profile.looking.map(k => (LOOKING[k] ? `${LOOKING[k][1]} ${LOOKING[k][0]}` : k)).join(', ')}`,
        `**Interests:** ${escapeMarkdown(profile.interests.join(', ')) || '-'}`,
        profile.about ? `**About:** ${escapeMarkdown(profile.about)}` : null,
        same.length ? `\n✨ You both like: **${escapeMarkdown(same.join(', '))}**` : null
    ].filter(l => l !== null).join('\n'), [
        button(`mt_yes_${member.id}`, 'Yes', '👍', ButtonStyle.Success), button(`mt_no_${member.id}`, 'Skip', '⏭️'),
        button(`mt_rep_${member.id}`, 'Report', '🚩', ButtonStyle.Danger)
    ], member.displayAvatarURL({ extension: 'png', size: 256 }));
}

async function showNext(interaction, supabase, me, note) {
    const found = await findCandidate(interaction.guild, supabase, me);
    if (found) await interaction.editReply(candidateCard(found, me));
    else await interaction.editReply(box(BLUE, '## 🔎 Nobody new right now\nCome back later, new people join all the time.', [button('mt_again', 'Show skipped people again', '🔄')]));
    if (note) await interaction.followUp({ ...note, flags: note.flags | MessageFlags.Ephemeral });
}

// ===================== MATCH =====================
const opening = new Set(); // beide drücken gleichzeitig: trotzdem nur ein Chat
async function openChat(guild, supabase, config, a, b) {
    const [first, second] = pairKey(a, b);
    const key = `${guild.id}:${first}:${second}`;
    if (opening.has(key)) return null;
    opening.add(key);
    try {
        const known = await one(supabase.from('match_pairs').select('thread_id').eq('guild_id', guild.id).eq('user_a', first).eq('user_b', second));
        if (known) return known.thread_id;
        const channel = guild.channels.cache.get(config.channel_id);
        if (!channel) throw new Error('Match-Channel fehlt');
        const members = await Promise.all([first, second].map(id => guild.members.fetch(id)));
        const thread = await channel.threads.create({
            name: `🤝 ${members.map(m => m.displayName).join(' & ')}`.slice(0, 100),
            type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 4320, reason: 'Match'
        });
        try {
            for (const id of [first, second]) await thread.members.add(id);
            await db(supabase.from('match_pairs').insert({ guild_id: guild.id, user_a: first, user_b: second, thread_id: thread.id }));
        } catch (error) {
            await thread.delete().catch(() => {});
            throw error;
        }
        await thread.send({
            ...box(GREEN, `## 🎉 It's a match!\n<@${first}> and <@${second}>, you both said yes. Say hi!\n-# Never share your address, school, phone number or passwords. The server team can read this chat.`,
                [button('mt_end', 'End chat', '🚪'), button('mt_rep_thread', 'Report', '🚩', ButtonStyle.Danger)]),
            allowedMentions: { users: [first, second] }
        });
        return thread.id;
    } finally {
        opening.delete(key);
    }
}

const nudged = new Map(); // Server:Nutzer -> letzter Hinweis, höchstens einer am Tag
async function nudge(guild, config, member) {
    const key = `${guild.id}:${member.id}`;
    if (Date.now() - (nudged.get(key) || 0) < DAY) return;
    nudged.set(key, Date.now());
    await member.send(`👋 Someone on **${escapeMarkdown(guild.name)}** would like to get to know you. Press **Find people** in <#${config.channel_id}>.\n-# You can press **Leave** there if you do not want this.`).catch(() => {});
}

async function sayYes(interaction, supabase, me, targetId) {
    const { guild, user } = interaction;
    const target = await getProfile(supabase, guild.id, targetId);
    const member = await guild.members.fetch(targetId).catch(() => null);
    const theirs = await getChoice(supabase, guild.id, targetId, user.id);
    // hat inzwischen verlassen, wurde gesperrt oder ist nicht (mehr) in derselben Altersgruppe
    if (!member || !ready(target) || target.age_group !== me.age_group || theirs === 'block') {
        return showNext(interaction, supabase, me, box(RED, 'This person is no longer available.'));
    }
    const config = await getConfig(supabase, guild.id);
    await choose(supabase, guild.id, user.id, targetId, 'yes');
    // erst nach dem Speichern prüfen, sonst verpassen sich zwei gleichzeitige Ja
    if (await getChoice(supabase, guild.id, targetId, user.id) !== 'yes') {
        await nudge(guild, config, member);
        return showNext(interaction, supabase, me);
    }
    let threadId;
    try {
        threadId = await openChat(guild, supabase, config, user.id, targetId);
    } catch (error) {
        console.error('Match:', error.message);
        await db(supabase.from('match_choices').delete().eq('guild_id', guild.id).eq('user_id', user.id).eq('target_id', targetId));
        return interaction.editReply(box(RED, '❌ It is a match, but I could not open a chat. Please tell an admin to check my permissions, then try again.'));
    }
    return showNext(interaction, supabase, me, box(GREEN, `## 🎉 It's a match!\n${threadId ? `Your chat: <#${threadId}>` : 'Your chat is being opened.'}`));
}

// ===================== FORMULARE =====================
function profileModal(profile) {
    const modal = new ModalBuilder().setCustomId('mt_save').setTitle('Find friends');
    if (!profile?.age_group) {
        modal.addLabelComponents(new LabelBuilder().setLabel('Your real age').setDescription('Cannot be changed later. Wrong age = ban from this feature')
            .setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('age').setRequired(true)
                .addOptions(Object.entries(AGES).map(([value, label]) => ({ value, label })))));
    }
    const input = (id, style, max, value) => {
        const field = new TextInputBuilder().setCustomId(id).setStyle(style).setMaxLength(max).setRequired(id === 'interests');
        return value ? field.setValue(value) : field;
    };
    return modal.addLabelComponents(
        new LabelBuilder().setLabel('What are you looking for?').setStringSelectMenuComponent(new StringSelectMenuBuilder()
            .setCustomId('looking').setMinValues(1).setMaxValues(Object.keys(LOOKING).length).setRequired(true)
            .addOptions(Object.entries(LOOKING).map(([value, [label, name]]) => ({ value, label, emoji: { name }, default: Boolean(profile?.looking?.includes(value)) })))),
        new LabelBuilder().setLabel('Interests').setDescription('Separated by commas: Minecraft, football, anime')
            .setTextInputComponent(input('interests', TextInputStyle.Short, 150, profile?.interests?.join(', '))),
        new LabelBuilder().setLabel('About you').setDescription('No full name, address, school or phone number')
            .setTextInputComponent(input('about', TextInputStyle.Paragraph, 300, profile?.about)));
}

async function submitProfile(interaction, supabase) {
    const { guild, user, fields } = interaction;
    const old = await getProfile(supabase, guild.id, user.id);
    if (old?.banned) return interaction.editReply(box(RED, 'You cannot use this feature on this server.'));
    // Die Altersgruppe bleibt fest, auch wenn ein altes Formular noch offen war
    const age = old?.age_group || (fields.fields.has('age') ? fields.getStringSelectValues('age')[0] : null);
    if (!Object.hasOwn(AGES, age || '')) return interaction.editReply(box(RED, 'Please open **My profile** again and choose your age.'));
    const interests = [...new Set(fields.getTextInputValue('interests').toLowerCase().split(/[,;\n]+/).map(i => i.replace(/\s+/g, ' ').trim().slice(0, 30)).filter(Boolean))].slice(0, 8);
    const about = fields.getTextInputValue('about').replace(/\n{2,}/g, '\n').trim();
    if (!interests.length) return interaction.editReply(box(RED, 'Please enter at least one interest.'));
    const problem = await checkText(supabase, guild.id, about, interests.join(' '))
        || (/(?:\d[\s\-/().]*){7,}|\S+@\S+\.\S+/.test(`${about} ${interests.join(' ')}`) ? 'Please do not share phone numbers or email addresses.' : null);
    if (problem) return interaction.editReply(box(RED, `❌ ${problem}`));
    await saveProfile(supabase, guild.id, user.id, {
        age_group: age, looking: fields.getStringSelectValues('looking').filter(k => Object.hasOwn(LOOKING, k)), interests, about,
        active: true, updated_at: new Date().toISOString()
    });
    return interaction.editReply(box(GREEN, `✅ **Your profile is online.** Age group: ${AGES[age]}`, [FIND, EDIT, PAUSE]));
}

async function threadPartner(interaction, supabase) {
    const pair = await one(supabase.from('match_pairs').select('*').eq('guild_id', interaction.guild.id).eq('thread_id', interaction.channelId));
    if (![pair?.user_a, pair?.user_b].includes(interaction.user.id)) return null;
    return pair.user_a === interaction.user.id ? pair.user_b : pair.user_a;
}

async function submitReport(interaction, supabase, where) {
    const { guild, user } = interaction;
    const targetId = where === 'thread' ? await threadPartner(interaction, supabase) : where;
    if (!targetId) return interaction.editReply(box(RED, 'Only the two people of this chat can report here.'));
    if (await getChoice(supabase, guild.id, user.id, targetId) === 'block') return interaction.editReply(box(BLUE, 'You already reported this person.'));
    const [config, profile] = await Promise.all([getConfig(supabase, guild.id), getProfile(supabase, guild.id, targetId)]);
    const log = guild.channels.cache.get(config?.log_id);
    const sent = await log?.send(box(RED, [
        '## 🚩 Match report',
        `**Reported:** <@${targetId}> (\`${targetId}\`)`, `**By:** <@${user.id}> (\`${user.id}\`)`,
        `**Age group:** ${AGES[profile?.age_group] || '-'}`, `**About:** ${escapeMarkdown(profile?.about || '-')}`,
        where === 'thread' ? `**Chat:** <#${interaction.channelId}>` : null,
        `**Reason:** ${escapeMarkdown(interaction.fields.getTextInputValue('reason'))}`,
        '-# Remove someone from this feature with `!match-ban @User`'
    ].filter(Boolean).join('\n'))).catch(error => console.error('Match-Meldung:', error.message));
    await choose(supabase, guild.id, user.id, targetId, 'block');
    return interaction.editReply(sent ? box(GREEN, '✅ Thank you. The server team was informed, and you will not see this person here again.')
        : box(RED, '⚠️ You will not see this person here again, but I could not reach the server team. Please write to a moderator directly.'));
}

// ===================== INTERAKTIONEN =====================
async function handleInteraction(interaction, supabase) {
    const [, action, target] = interaction.customId.split('_');
    const { guild, user } = interaction;
    const fresh = () => interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (action === 'edit') {
        const profile = await getProfile(supabase, guild.id, user.id);
        return profile?.banned ? interaction.reply({ ...box(RED, 'You cannot use this feature on this server.'), flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral })
            : interaction.showModal(profileModal(profile));
    }
    if (action === 'rep') {
        return interaction.showModal(new ModalBuilder().setCustomId(`mt_report_${target}`).setTitle('Report').addLabelComponents(
            new LabelBuilder().setLabel('What happened?').setTextInputComponent(new TextInputBuilder().setCustomId('reason')
                .setStyle(TextInputStyle.Paragraph).setMinLength(3).setMaxLength(500).setRequired(true))));
    }
    if (action === 'save' || action === 'report') {
        await fresh();
        return action === 'save' ? submitProfile(interaction, supabase) : submitReport(interaction, supabase, target);
    }
    if (action === 'end') {
        await fresh();
        const partner = await threadPartner(interaction, supabase);
        if (!partner && !interaction.memberPermissions.has('ManageThreads')) return interaction.editReply(box(RED, 'This is not your chat.'));
        await interaction.editReply(box(GREEN, 'The chat is closed.'));
        await interaction.channel.send(box(BLUE, '🚪 This chat was closed.'));
        return interaction.channel.edit({ locked: true, archived: true });
    }

    // Diese Knöpfe sitzen auf der eigenen, nur für einen selbst sichtbaren Karte und ersetzen sie
    if (['yes', 'no', 'again'].includes(action)) await interaction.deferUpdate();
    else await fresh();
    const me = await getProfile(supabase, guild.id, user.id);
    if (me?.banned) return interaction.editReply(box(RED, 'You cannot use this feature on this server.'));
    if (action === 'pause') {
        if (me) await saveProfile(supabase, guild.id, user.id, { active: false, looking: [], interests: [], about: '' });
        return interaction.editReply(box(GREEN, '✅ Your profile was removed, only your age group stays saved. Nobody will see you here anymore. You can come back anytime.'));
    }
    if (!ready(me)) return interaction.editReply(box(BLUE, 'Please fill in **My profile** first.', [EDIT]));
    // Eine alte Karte darf eine Meldung nicht überschreiben
    if (['yes', 'no'].includes(action) && await getChoice(supabase, guild.id, user.id, target) === 'block') return showNext(interaction, supabase, me);
    if (action === 'yes') return sayYes(interaction, supabase, me, target);
    if (action === 'no') await choose(supabase, guild.id, user.id, target, 'no');
    if (action === 'again') {
        await db(supabase.from('match_choices').delete().eq('guild_id', guild.id).eq('user_id', user.id).eq('choice', 'no'));
    }
    return showNext(interaction, supabase, me);
}

function init(client, supabase) {
    client.on(Events.InteractionCreate, async interaction => {
        if (!(interaction.isButton() || interaction.isModalSubmit()) || !interaction.inCachedGuild() || !interaction.customId.startsWith('mt_')) return;
        if (client.blacklist?.has(interaction.user.id)) return;
        try {
            await handleInteraction(interaction, supabase);
        } catch (error) {
            console.error('Match:', error);
            const payload = box(RED, '❌ Something went wrong. Please try again.');
            payload.flags |= MessageFlags.Ephemeral;
            await (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
        }
    });
}

// ===================== COMMANDS =====================
const command = (description, aliases, execute, permissions) => ({
    description, aliases, category: 'Social', permissions,
    async execute(message, args, { supabase }) {
        try {
            return await execute(message, args, supabase);
        } catch (error) {
            console.error('Match:', error.message);
            return message.reply(box(RED, '❌ This is not available. Did an admin run `supabase/social_extras.sql`?'));
        }
    }
});
const NEEDED = ['ViewChannel', 'SendMessages', 'CreatePrivateThreads', 'SendMessagesInThreads', 'ManageThreads'];

async function setup(message, args, supabase) {
    const { guild, channel } = message;
    const fail = text => message.reply(box(RED, `## ❌ Match setup\n${text}`));
    const log = message.mentions.channels.first();
    if (!log?.isTextBased() || log.id === channel.id) return fail('Write this in the channel where the panel should be: `!match-setup #mod-channel`\nReports go to the mod channel.');
    if (channel.type !== ChannelType.GuildText) return fail('Please use a normal text channel.');
    if (log.permissionsFor(guild.roles.everyone)?.has('ViewChannel')) return fail(`Everyone can read ${log}. Please choose a channel that only your team can see.`);
    if (!log.permissionsFor(guild.members.me)?.has(['ViewChannel', 'SendMessages'])) return fail(`I cannot write in ${log}.`);
    const missing = NEEDED.filter(p => !channel.permissionsFor(guild.members.me)?.has(p));
    if (missing.length) return fail(`I need these permissions here: **${missing.join(', ')}**`);
    await saveRow(supabase, 'match_config', ['guild_id'], { guild_id: guild.id, channel_id: channel.id, log_id: log.id });
    return channel.send(panel(guild));
}

async function ban(message, args, supabase) {
    const id = args[0]?.match(/^(?:<@!?)?(\d{17,20})>?$/)?.[1];
    if (!id) return message.reply(box(RED, '`!match-ban @User` (use it again to undo)'));
    const banned = !(await getProfile(supabase, message.guild.id, id))?.banned;
    await saveProfile(supabase, message.guild.id, id, banned ? { banned, active: false } : { banned });
    return message.reply(box(GREEN, `✅ <@${id}> ${banned ? 'can no longer use' : 'can use'} the match feature${banned ? '' : ' again'}.`));
}

const subCommands = {
    match: command('Find friends and gaming partners', ['findfriends', 'matching'], async (message, args, supabase) =>
        message.reply(await getConfig(supabase, message.guild.id) ? panel(message.guild) : box(BLUE, 'Not set up yet. Admins: `!match-setup #mod-channel`'))),
    'match-setup': command('Post the match panel in this channel', ['matchsetup'], setup, 'Administrator'),
    'match-ban': command('Block or unblock a user from matching', ['matchban'], ban, 'ModerateMembers'),
    'match-resetage': command('Let a user choose the age group again', ['matchresetage'], async (message, args, supabase) => {
        const id = args[0]?.match(/^(?:<@!?)?(\d{17,20})>?$/)?.[1];
        if (!id || !await getProfile(supabase, message.guild.id, id)) return message.reply(box(RED, 'No profile found. `!match-resetage @User`'));
        await saveProfile(supabase, message.guild.id, id, { age_group: null, active: false });
        return message.reply(box(GREEN, `✅ <@${id}> can choose the age group again.`));
    }, 'ModerateMembers')
};

module.exports = { category: 'Social', subCommands, init, handleInteraction };
