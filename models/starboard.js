const { EmbedBuilder } = require('discord.js');
const { db, saveRow } = require('../lib/db');

const starboardSettings = new Map();
const DEFAULTS = { channel_id: null, emoji: '⭐', threshold: 5, self_star: false, bot_star: false, enabled: false };

async function loadStarboardSettings(guildId, supabase) {
    if (!starboardSettings.has(guildId)) {
        const data = await db(supabase.from('starboard_settings').select('*').eq('guild_id', guildId).maybeSingle());
        starboardSettings.set(guildId, { ...DEFAULTS, ...data, guild_id: guildId });
    }
    return { ...starboardSettings.get(guildId) };
}

async function saveStarboardSettings(guildId, settings, supabase) {
    const { channel_id, emoji, threshold, self_star, bot_star, enabled } = settings;
    await saveRow(supabase, 'starboard_settings', ['guild_id'], {
        guild_id: guildId, channel_id, emoji, threshold, self_star, bot_star, enabled,
        updated_at: new Date().toISOString()
    });
    starboardSettings.set(guildId, settings);
}

// ===================== STARBOARD-EINTRÄGE =====================
// Der Footer enthält die Original-ID, so braucht es keine eigene Tabelle
const FOOTER = /^ID: (\d{17,20}) • (\d+) stars$/;
const parsePost = (post, botId) => {
    const match = post.author.id === botId && post.embeds[0]?.footer?.text?.match(FOOTER);
    return match ? { post, id: match[1], stars: Number(match[2]) } : null;
};
async function recentPosts(channel) {
    const messages = await channel.messages.fetch({ limit: 100 });
    return [...messages.values()].map(m => parsePost(m, channel.client.user.id)).filter(Boolean);
}

const known = new Map(); // Original-ID -> Starboard-Nachricht-ID
async function findPost(channel, messageId) {
    if (known.has(messageId)) {
        const post = await channel.messages.fetch(known.get(messageId)).catch(() => null);
        if (post) return post;
        known.delete(messageId);
    }
    return (await recentPosts(channel)).find(p => p.id === messageId)?.post || null;
}

// pro Nachricht nur eine Änderung gleichzeitig, sonst gibt es doppelte Einträge
const locks = new Map();
function locked(id, task) {
    const run = (locks.get(id) || Promise.resolve()).then(task, task);
    const done = run.catch(() => {}).then(() => { if (locks.get(id) === done) locks.delete(id); });
    locks.set(id, done);
    return run;
}

function starEmbed(message, stars) {
    const embed = new EmbedBuilder()
        .setColor(0xFFAC33)
        .setAuthor({ name: message.author.tag, iconURL: message.author.displayAvatarURL() })
        .setDescription(`${message.content ? `${message.content.slice(0, 3500)}\n\n` : ''}[Jump to message](${message.url})`)
        .setFooter({ text: `ID: ${message.id} • ${stars} stars` })
        .setTimestamp(message.createdTimestamp);
    const image = message.attachments.find(a => a.contentType?.startsWith('image/'));
    if (image) embed.setImage(image.url);
    return embed;
}

async function countStars(reaction, message, settings) {
    let stars = reaction.count || 0;
    if (!settings.self_star && stars) {
        const own = await reaction.users.fetch({ limit: 1, after: String(BigInt(message.author.id) - 1n) });
        if (own.has(message.author.id)) stars--;
    }
    return stars;
}

async function handleStarReaction(reaction, user, supabase) {
    const { message } = reaction;
    if (!message.guild || !message.author) return;
    const settings = await loadStarboardSettings(message.guild.id, supabase);
    if (!settings.enabled || !settings.channel_id || reaction.emoji.toString() !== settings.emoji) return;
    if (message.channelId === settings.channel_id) return;
    if (message.author.bot && !settings.bot_star) return;
    const channel = message.guild.channels.cache.get(settings.channel_id);
    if (!channel?.isTextBased() || (message.channel.nsfw && !channel.nsfw)) return;

    await locked(message.id, async () => {
        const stars = await countStars(reaction, message, settings);
        const post = await findPost(channel, message.id);
        if (stars < settings.threshold) {
            if (post) await post.delete();
            known.delete(message.id);
            return;
        }
        const payload = { content: `${settings.emoji} **${stars}** • ${message.channel}`, embeds: [starEmbed(message, stars)], allowedMentions: { parse: [] } };
        const sent = post ? await post.edit(payload) : await channel.send(payload);
        known.set(message.id, sent.id);
    });
}

async function handleMessageDelete(message, supabase) {
    if (!message.guild) return;
    const settings = await loadStarboardSettings(message.guild.id, supabase);
    const channel = settings.enabled && message.guild.channels.cache.get(settings.channel_id);
    // nur bekannte Einträge, damit nicht jede Löschung eine Suche auslöst
    if (!channel || !known.has(message.id)) return;
    await locked(message.id, async () => {
        const post = await findPost(channel, message.id);
        known.delete(message.id);
        await post?.delete();
    });
}

// ===================== BEFEHLE =====================
const answer = (message, color, title, description) => ({
    embeds: [new EmbedBuilder().setColor(color).setTitle(title).setDescription(description)
        .setFooter({ text: message.author.tag }).setTimestamp()]
});
const prefixOf = message => message.client.prefixes.get(message.guild.id) || '!';

async function postsFor(message, supabase) {
    const settings = await loadStarboardSettings(message.guild.id, supabase);
    const channel = settings.channel_id && message.guild.channels.cache.get(settings.channel_id);
    return channel ? recentPosts(channel) : null;
}
const notSetUp = message => answer(message, 0xED4245, '⭐ Starboard', `Not set up. Use \`${prefixOf(message)}starboard #channel\`.`);

async function starboardStats(message, args, { supabase }) {
    const posts = await postsFor(message, supabase);
    if (!posts) return notSetUp(message);
    const total = posts.reduce((sum, p) => sum + p.stars, 0);
    return answer(message, 0xFFAC33, '⭐ Starboard Stats', `**Messages:** ${posts.length}\n**Stars:** ${total}\n-# Latest 100 starboard messages`);
}

async function starboardTop(message, args, { supabase }) {
    const posts = await postsFor(message, supabase);
    if (!posts) return notSetUp(message);
    const list = posts.sort((a, b) => b.stars - a.stars).slice(0, 10)
        .map((p, i) => `**${i + 1}.** ⭐ ${p.stars} • ${p.post.embeds[0].author?.name || 'Unknown'} • [Open](${p.post.url})`);
    return answer(message, 0xFFAC33, '⭐ Starboard Top', list.join('\n') || 'No starred messages yet.');
}

async function starboardSetup(message, args, { supabase }) {
    const channel = message.mentions.channels.first();
    if (!channel?.isTextBased()) return notSetUp(message);
    const settings = await loadStarboardSettings(message.guild.id, supabase);
    settings.channel_id = channel.id;
    settings.enabled = true;
    await saveStarboardSettings(message.guild.id, settings, supabase);
    return answer(message, 0x57F287, '✅ Starboard Configured', `Messages with **${settings.threshold}** ${settings.emoji} will appear in ${channel}.`);
}

async function starboardConfig(message, args, { supabase }) {
    const settings = await loadStarboardSettings(message.guild.id, supabase);
    const option = args[0]?.toLowerCase();
    const value = args[1];

    if (option === 'threshold' || option === 'th') {
        const threshold = Number(value);
        if (!Number.isInteger(threshold) || threshold < 1 || threshold > 100) {
            return answer(message, 0xED4245, '❌ Error', 'Threshold must be between 1 and 100!');
        }
        settings.threshold = threshold;
    } else if (option === 'emoji') {
        if (!/^(<a?:\w+:\d+>|\p{Extended_Pictographic}[\uFE0F\u200D\p{Extended_Pictographic}]*)$/u.test(value || '')) {
            return answer(message, 0xED4245, '❌ Error', 'Please provide a valid emoji.');
        }
        settings.emoji = value;
    } else if (option === 'selfstar') settings.self_star = !settings.self_star;
    else if (option === 'botstar') settings.bot_star = !settings.bot_star;
    else if (option === 'enable') {
        if (!settings.channel_id) return notSetUp(message);
        settings.enabled = true;
    } else if (option === 'disable') settings.enabled = false;
    else {
        const command = `${prefixOf(message)}starboardconfig`;
        return answer(message, 0x5865F2, '⭐ Starboard Config', [
            `\`${command} threshold <1-100>\` – now: **${settings.threshold}**`,
            `\`${command} emoji <emoji>\` – now: ${settings.emoji}`,
            `\`${command} selfstar\` – own stars count: **${settings.self_star ? 'yes' : 'no'}**`,
            `\`${command} botstar\` – bot messages allowed: **${settings.bot_star ? 'yes' : 'no'}**`,
            `\`${command} enable\` / \`disable\` – now: **${settings.enabled ? 'on' : 'off'}**`
        ].join('\n'));
    }
    await saveStarboardSettings(message.guild.id, settings, supabase);
    return answer(message, 0x57F287, '✅ Starboard', `**${option}** updated.`);
}

module.exports = {
    starboardStats, starboardTop, starboardSetup, starboardConfig, handleStarReaction, handleMessageDelete, loadStarboardSettings, saveStarboardSettings
};
