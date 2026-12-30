const sharp = require('sharp');
const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, FileUploadBuilder,
    MessageFlags, Events
} = require('discord.js');
const { db, saveRow } = require('../lib/db');
const { clean, text, compact, loadImage, textImage } = require('../lib/draw');
const { getAccount } = require('../lib/economy');
const { checkText } = require('../lib/text-filter');

const W = 1000, H = 600;
const DEFAULT_COLOR = '#8b5cf6';
const COLORS = {
    red: '#ef4444', orange: '#f97316', gold: '#fbbf24', yellow: '#fde047', green: '#22c55e', blue: '#3b82f6',
    purple: '#8b5cf6', pink: '#ec4899', white: '#ffffff'
};
const LIMITS = { bio: 120, song: 60 };
const MAX_FILE = 10 * 1024 * 1024;

// ===================== DATEN =====================
// Fehlt ein Teil (z. B. Economy nicht eingerichtet), zeigt die Karte den Rest
const optional = promise => promise.catch(error => {
    console.error('Profile:', error.message);
    return null;
});
const getCard = async (supabase, guildId, userId, columns = '*') =>
    (await db(supabase.from('profile_cards').select(columns).eq('guild_id', guildId).eq('user_id', userId).limit(1)))[0];
const first = async query => (await db(query.limit(1)))[0];

async function collect(supabase, member) {
    const { guild, id } = member;
    const mine = table => supabase.from(table).select('*').eq('guild_id', guild.id).eq('user_id', id);
    const [card, level, account, marriage] = await Promise.all([
        getCard(supabase, guild.id, id), optional(first(mine('user_levels'))),
        optional(getAccount(supabase, guild.id, id)), optional(first(mine('marriages')))
    ]);
    const partner = marriage && await member.client.users.fetch(marriage.partner_id).catch(() => null);
    const coins = Number(account?.total ?? account?.coins ?? 0);
    const years = member.joinedTimestamp ? Math.floor((Date.now() - member.joinedTimestamp) / (365 * 864e5)) : 0;
    const badges = [
        id === guild.ownerId && ['OWNER', '#fbbf24'],
        id !== guild.ownerId && member.permissions.has('ManageMessages') && ['TEAM', '#3b82f6'],
        member.premiumSince && ['BOOSTER', '#f47fff'],
        level?.level >= 50 ? ['LEGEND', '#ef4444'] : level?.level >= 20 && ['ACTIVE', '#22c55e'],
        coins >= 50000 ? ['TYCOON', '#fbbf24'] : coins >= 10000 && ['RICH', '#fbbf24'],
        partner && ['MARRIED', '#ec4899'],
        years >= 1 && [`${years} YEAR${years > 1 ? 'S' : ''}`, '#94a3b8']
    ].filter(Boolean).slice(0, 6);
    return { member, card: card || {}, level, coins, partner, badges };
}

// ===================== BILD =====================
async function renderCard({ member, card, level, coins, partner, badges }) {
    const color = card.color || DEFAULT_COLOR;
    const needed = Math.max((level?.level || 1) * 500, 1);
    const progress = Math.min(Math.max((level?.xp || 0) / needed, 0), 1);
    const joined = member.joinedAt ? member.joinedAt.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '-';
    const stats = [['Level', String(level?.level || 1)], ['Total XP', compact(level?.total_xp || 0)], ['Coins', compact(coins)], ['Joined', joined]];

    let badgeX = 262;
    const pills = badges.map(([label, tone]) => {
        const width = label.length * 11 + 26, x = badgeX;
        badgeX += width + 10;
        return x + width > W - 40 ? '' : `<rect x="${x}" y="182" width="${width}" height="30" rx="15" fill="${tone}" fill-opacity="0.22" stroke="${tone}"/>` +
            text(x + width / 2, 203, label, 15, { anchor: 'middle' });
    }).join('');
    const tiles = stats.map(([label, value], i) => {
        const x = 40 + i * 235;
        return `<rect x="${x}" y="400" width="215" height="90" rx="16" fill="#000" fill-opacity="0.45" stroke="#fff" stroke-opacity="0.12"/>` +
            text(x + 107, 445, clean(value, 14), 30, { anchor: 'middle' }) + text(x + 107, 473, label, 16, { anchor: 'middle', bold: false, opacity: 0.7 });
    }).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
        <defs><radialGradient id="glow" cx="0.9" cy="0.05" r="1"><stop offset="0" stop-color="${color}" stop-opacity="0.55"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>
        <linearGradient id="dark" x2="0" y2="1"><stop offset="0" stop-color="#08090c" stop-opacity="0.45"/><stop offset="1" stop-color="#08090c" stop-opacity="0.8"/></linearGradient></defs>
        <rect width="${W}" height="${H}" fill="url(#${card.background ? 'dark' : 'glow'})"/>
        <circle cx="140" cy="140" r="98" fill="${color}"/>
        ${text(262, 138, `@${clean(member.user.username, 32)}`, 20, { bold: false, opacity: 0.75 })}
        ${partner ? text(262, 167, `Married to ${clean(partner.displayName || partner.username, 28)}`, 18, { color: '#f9a8d4' }) : ''}
        ${pills}
        <rect x="40" y="262" width="920" height="118" rx="16" fill="#000" fill-opacity="0.45" stroke="#fff" stroke-opacity="0.12"/>
        ${card.song ? `<path transform="translate(62 344)" fill="${color}" d="M4 14a5 4 0 1 0 5 4V4l10-3v10a5 4 0 1 0 3 4V-5L6 0v14z"/>` : ''}
        ${tiles}
        ${text(40, 530, 'Next level', 16, { bold: false, opacity: 0.7 })}
        ${text(960, 530, `${compact(level?.xp || 0)} / ${compact(needed)} XP`, 16, { anchor: 'end' })}
        <rect x="40" y="544" width="920" height="20" rx="10" fill="#fff" fill-opacity="0.15"/>
        ${progress ? `<rect x="40" y="544" width="${Math.max(20, 920 * progress)}" height="20" rx="10" fill="${color}"/>` : ''}
    </svg>`;

    const [avatar, name, bio, song] = await Promise.all([
        loadImage(member.displayAvatarURL({ extension: 'png', size: 512 }), 184, 184, 92),
        textImage(member.displayName, { width: 690, height: 52, size: 40, bold: true }),
        textImage(card.bio || 'No bio yet', { width: 876, height: card.song ? 58 : 94, size: 22, color: card.bio ? '#ffffff' : '#9ca3af' }),
        card.song ? textImage(card.song, { width: 830, height: 26, size: 18 }) : null
    ]);
    const layers = [
        { input: Buffer.from(svg), left: 0, top: 0 }, { input: avatar, left: 48, top: 48 },
        name && { input: name.input, left: 262, top: 104 - name.height },
        bio && { input: bio.input, left: 62, top: 276 },
        song && { input: song.input, left: 96, top: 342 }
    ].filter(Boolean);
    const mask = Buffer.from(`<svg width="${W}" height="${H}"><rect width="${W}" height="${H}" rx="28"/></svg>`);
    const base = card.background ? sharp(Buffer.from(card.background, 'base64')).resize(W, H)
        : sharp({ create: { width: W, height: H, channels: 4, background: '#12131a' } });
    const flat = await base.ensureAlpha().composite(layers).png().toBuffer();
    return sharp(flat).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
}

// ===================== ÄNDERN =====================
class InputError extends Error {}

const oneLine = value => value.replace(/[\p{Cc}\s]+/gu, ' ').trim();
function readText(field, value) {
    const result = oneLine(value || '');
    if ([...result].length > LIMITS[field]) throw new InputError(`Too long, max. ${LIMITS[field]} characters.`);
    return result || null;
}
function readColor(value) {
    const word = (value || '').trim().toLowerCase();
    if (!word) return null;
    const color = COLORS[Object.keys(COLORS).find(name => name === word)] || (/^#?[0-9a-f]{6}$/.test(word) ? `#${word.replace('#', '')}` : null);
    if (!color) throw new InputError(`Unknown color. Use ${Object.keys(COLORS).map(c => `\`${c}\``).join(' ')} or a code like \`#ff0055\`.`);
    return color;
}
// Lädt nur Dateien, die bei Discord hochgeladen wurden, und speichert sie verkleinert
async function readBackground(file) {
    if (!file) throw new InputError('Attach a picture to your message: `!profile background` + picture');
    if (file.size > MAX_FILE) throw new InputError('The picture is too big (max. 10 MB).');
    try {
        const res = await fetch(file.url, { signal: AbortSignal.timeout(10000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const image = sharp(Buffer.from(await res.arrayBuffer()), { limitInputPixels: 5e7 });
        const { format } = await image.metadata();
        if (!['jpeg', 'png', 'webp', 'gif'].includes(format)) throw new Error(`Format ${format}`);
        return (await image.rotate().resize(W, H, { fit: 'cover' }).flatten({ background: '#12131a' }).webp({ quality: 72 }).toBuffer()).toString('base64');
    } catch (error) {
        console.warn('Profile Hintergrund:', error.message);
        throw new InputError('I cannot read this picture. Please use a JPG, PNG, WEBP or GIF.');
    }
}

async function save(supabase, guildId, userId, values) {
    const problem = values.bio || values.song ? await checkText(supabase, guildId, values.bio, values.song) : null;
    if (problem) throw new InputError(problem);
    await saveRow(supabase, 'profile_cards', ['guild_id', 'user_id'], { guild_id: guildId, user_id: userId, ...values });
}

// ===================== COMMAND =====================
const hint = (message, content) => message.reply({ content, allowedMentions: { parse: [] } });
const explain = error => {
    if (error instanceof InputError) return `❌ ${error.message}`;
    console.error('Profile:', error.message);
    return '❌ This is not available. Did an admin run `supabase/social_extras.sql`?';
};
const HELP = [
    '**Your profile card**',
    '`!profile [@User]` – show a card, press **Edit** on your own one',
    '`!profile bio <text>` • `!profile song <name>` • `!profile color <color>`',
    '`!profile background` + picture • `!profile background remove`',
    '`!profile reset` – delete your settings (moderators: `!profile reset @User`)'
].join('\n');

const SETTERS = {
    bio: rest => ({ bio: readText('bio', rest) }),
    song: rest => ({ song: readText('song', rest) }),
    color: rest => ({ color: readColor(rest) }),
    background: async (rest, message) => ({ background: rest.toLowerCase() === 'remove' ? null : await readBackground(message.attachments.first()) })
};

const busy = new Set();
async function profile(message, args, { supabase }) {
    const action = args[0]?.toLowerCase();
    const { guild, author } = message;
    if (action === 'help') return hint(message, HELP);
    if (busy.has(author.id)) return hint(message, '⏳ One at a time.');
    busy.add(author.id);
    try {
        if (Object.hasOwn(SETTERS, action || '')) {
            await save(supabase, guild.id, author.id, await SETTERS[action](args.slice(1).join(' ').trim(), message));
            return await hint(message, `✅ Saved. See it with \`!profile\`.`);
        }
        const user = message.mentions.users.first();
        if (action === 'reset') {
            if (user && user.id !== author.id && !message.member.permissions.has('ManageMessages')) return await hint(message, '❌ Only moderators can reset other profiles.');
            await db(supabase.from('profile_cards').delete().eq('guild_id', guild.id).eq('user_id', (user || author).id));
            return await hint(message, '✅ The profile card was reset.');
        }
        if (action && !user) return await hint(message, HELP);
        const member = user ? await guild.members.fetch(user.id).catch(() => null) : message.member;
        if (!member || member.user.bot) return await hint(message, '❌ This user has no profile here.');
        await message.channel.sendTyping().catch(() => {});
        const image = await renderCard(await collect(supabase, member));
        const own = member.id === author.id;
        return await message.reply({
            files: [{ attachment: image, name: 'profile.png' }], allowedMentions: { parse: [] },
            components: own ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`pf_edit_${author.id}`)
                .setLabel('Edit').setEmoji('🎨').setStyle(ButtonStyle.Secondary))] : []
        });
    } catch (error) {
        return await hint(message, explain(error));
    } finally {
        busy.delete(author.id);
    }
}

// ===================== KNOPF & FORMULAR =====================
const field = (id, label, description, value, max) => {
    const input = new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(max);
    if (value) input.setValue(value);
    return new LabelBuilder().setLabel(label).setDescription(description).setTextInputComponent(input);
};

async function handleInteraction(interaction, supabase) {
    const { guild, user } = interaction;
    if (interaction.isButton()) {
        if (interaction.customId !== `pf_edit_${user.id}`) {
            return interaction.reply({ content: 'This is not your card. Use `!profile` to get your own.', flags: MessageFlags.Ephemeral });
        }
        const card = await getCard(supabase, guild.id, user.id, 'bio, song, color') || {};
        return interaction.showModal(new ModalBuilder().setCustomId('pf_save').setTitle('Edit your card').addLabelComponents(
            field('bio', 'Bio', 'A short text about you', card.bio, LIMITS.bio),
            field('song', 'Favourite song', 'Song and artist', card.song, LIMITS.song),
            field('color', 'Color', 'red, blue, pink, gold … or a code like #ff0055', card.color, 20),
            new LabelBuilder().setLabel('Background').setDescription('Leave empty to keep the current one')
                .setFileUploadComponent(new FileUploadBuilder().setCustomId('background').setRequired(false).setMaxValues(1))));
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const values = {
        bio: readText('bio', interaction.fields.getTextInputValue('bio')),
        song: readText('song', interaction.fields.getTextInputValue('song')),
        color: readColor(interaction.fields.getTextInputValue('color'))
    };
    const file = interaction.fields.getUploadedFiles('background')?.first();
    if (file) values.background = await readBackground(file);
    await save(supabase, guild.id, user.id, values);
    const member = await guild.members.fetch(user.id);
    return interaction.editReply({ content: '✅ Saved. This is your new card:', files: [{ attachment: await renderCard(await collect(supabase, member)), name: 'profile.png' }] });
}

function init(client, supabase) {
    client.on(Events.InteractionCreate, async interaction => {
        if (!(interaction.isButton() || interaction.isModalSubmit()) || !interaction.inCachedGuild() || !interaction.customId.startsWith('pf_')) return;
        if (client.blacklist?.has(interaction.user.id)) return;
        try {
            await handleInteraction(interaction, supabase);
        } catch (error) {
            const content = explain(error);
            await (interaction.deferred ? interaction.editReply({ content }) : interaction.reply({ content, flags: MessageFlags.Ephemeral })).catch(() => {});
        }
    });
}

const subCommands = {
    profile: { aliases: ['profil', 'pf'], category: 'Social', description: 'Show and design your profile card', execute: profile }
};

module.exports = { category: 'Social', subCommands, init, renderCard };
