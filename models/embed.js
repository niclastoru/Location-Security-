const {
    EmbedBuilder, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SectionBuilder, ThumbnailBuilder,
    MediaGalleryBuilder, MediaGalleryItemBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    MessageFlags, PermissionFlagsBits, Events
} = require('discord.js');

const EMBED_KEYS = ['content', 'title', 'description', 'color', 'url', 'author', 'thumbnail', 'image', 'field', 'footer', 'timestamp', 'button'];
const CONTAINER_KEYS = ['color', 'title', 'text', 'image', 'thumbnail', 'button', 'footer'];

// ===================== PARSER =====================
// "key: value" pro Zeile; Zeilen ohne Key gehören zum vorherigen Eintrag
function parse(code, keys) {
    const blocks = [];
    let current = null;
    for (const line of code.split('\n')) {
        if (line.trim() === '---') {
            blocks.push({ key: 'separator', value: '' });
            current = null;
            continue;
        }
        const match = line.match(/^\s*([a-z]+)\s*:\s?(.*)$/i);
        if (match && keys.includes(match[1].toLowerCase())) {
            current = { key: match[1].toLowerCase(), value: match[2] };
            blocks.push(current);
        } else if (current) {
            current.value += `\n${line}`;
        } else if (line.trim()) {
            throw new Error(`Unknown line: \`${line.slice(0, 50)}\``);
        }
    }
    blocks.forEach(b => { b.value = b.value.trim(); });
    return blocks;
}

function url(value) {
    if (!/^https?:\/\/\S+$/.test(value)) throw new Error(`Invalid link: \`${value.slice(0, 60)}\``);
    return value;
}
function color(value) {
    const hex = value.replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(hex)) throw new Error('Color must look like `#FF0000`.');
    return parseInt(hex, 16);
}
// "a | b | c" oder im Script "a && b && c" (dort darf | im Text vorkommen, z. B. für ||Spoiler||)
const partsOf = (block, vars) => (block.args || block.value.split('|')).map(p => fill(p.trim(), vars));
function linkButton([label, link]) {
    if (!label || !link) throw new Error('Buttons look like `button: Label | https://link`');
    return new ButtonBuilder().setLabel(label.slice(0, 80)).setStyle(ButtonStyle.Link).setURL(url(link));
}
function buttonRows(buttons) {
    if (buttons.length > 25) throw new Error('Max. 25 buttons.');
    const rows = [];
    for (let i = 0; i < buttons.length; i += 5) rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
    return rows;
}

// ===================== SCRIPT: {components}$v{text: ...}$v{end} =====================
const isScript = code => /^\{(components|embed)\}/i.test(code);

function parseScript(code) {
    const blocks = [];
    for (const part of code.split('$v').map(p => p.trim()).filter(Boolean)) {
        if (!part.startsWith('{') || !part.endsWith('}')) throw new Error(`Missing { or } near \`${part.slice(0, 40)}\``);
        const inner = part.slice(1, -1);
        const colon = inner.indexOf(':');
        const key = (colon < 0 ? inner : inner.slice(0, colon)).trim().toLowerCase();
        const value = colon < 0 ? '' : inner.slice(colon + 1).trim();
        const args = value.split('&&').map(a => a.trim());

        if (['components', 'embed'].includes(key)) continue;
        if (key === 'end') break;
        if (key === 'section') blocks.push({ key: 'text', value, section: true });
        else if (key === 'accessory') {
            const index = blocks.findLastIndex(b => b.section);
            if (index < 0 || args[0] !== 'thumbnail' || !args[1]) {
                throw new Error('Use `{accessory: thumbnail && url}` after a `{section: ...}`');
            }
            blocks.splice(index, 0, { key: 'thumbnail', value: args[1] });
        } else if (key === 'button') {
            // {button: link && Text && url}: nur das erste "link" ist die Art des Knopfs
            const kind = args.length > 2 ? args.findIndex(a => a.toLowerCase() === 'link') : -1;
            blocks.push({ key, value, args: args.filter((a, i) => i !== kind) });
        } else if (key === 'timestamp') blocks.push({ key, value: value || 'yes' });
        else if (['author', 'footer', 'field'].includes(key)) blocks.push({ key, value, args });
        else blocks.push({ key: key === 'media' ? 'image' : key, value });
    }
    const known = ['container', 'separator', ...EMBED_KEYS, ...CONTAINER_KEYS];
    const unknown = blocks.find(b => !known.includes(b.key));
    if (unknown) throw new Error(`Unknown block: \`{${unknown.key}}\``);
    return blocks;
}

// ===================== PLATZHALTER =====================
async function variables(message) {
    const { guild, author, member } = message;
    const members = guild.members.cache?.size >= guild.memberCount ? guild.members.cache : await guild.members.fetch();
    const position = [...members.values()].sort((a, b) => a.joinedTimestamp - b.joinedTimestamp)
        .findIndex(m => m.id === author.id) + 1;
    const last = position % 100;
    const suffix = last >= 11 && last <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][position % 10] || 'th';
    return {
        'user': author.username, 'user.name': author.username, 'user.id': author.id,
        'user.mention': `<@${author.id}>`, 'user.display_name': member.displayName,
        'user.avatar': member.displayAvatarURL({ size: 512 }),
        'user.join_position': position, 'user.join_position_suffix': `${position}${suffix}`,
        'guild.name': guild.name, 'guild.id': guild.id, 'guild.count': guild.memberCount,
        'guild.icon': guild.iconURL({ size: 512 }) || ''
    };
}
const fill = (value, vars) => value.replace(/\{([a-z_.]+)\}/g, (all, key) => (key in vars ? String(vars[key]) : all));

// ===================== EMBED =====================
function buildEmbed(code, vars) {
    // fertiger JSON-Code (z. B. von Discohook) geht auch
    if (code.startsWith('{') && !isScript(code)) {
        const json = JSON.parse(code);
        return { embeds: (json.embeds || [json.embed || json]).map(e => new EmbedBuilder(e)), content: json.content };
    }
    const embed = new EmbedBuilder();
    const buttons = [];
    let content;
    const blocks = isScript(code) ? parseScript(code) : parse(code, EMBED_KEYS);
    for (const block of blocks) {
        const { key } = block;
        const value = fill(block.value, vars);
        if (key === 'separator' || !value) continue;
        if (key === 'content') content = value;
        if (key === 'title') embed.setTitle(value);
        if (key === 'description') embed.setDescription(value);
        if (key === 'color') embed.setColor(color(value));
        if (key === 'url') embed.setURL(url(value));
        if (key === 'thumbnail') embed.setThumbnail(url(value));
        if (key === 'image') embed.setImage(url(value));
        if (key === 'timestamp' && value.toLowerCase() !== 'no') embed.setTimestamp();
        if (key === 'button') buttons.push(linkButton(partsOf(block, vars)));
        if (key === 'author' || key === 'footer') {
            const [text, icon] = partsOf(block, vars);
            const data = { text, name: text, iconURL: icon ? url(icon) : undefined };
            if (key === 'author') embed.setAuthor({ name: data.name, iconURL: data.iconURL });
            else embed.setFooter({ text: data.text, iconURL: data.iconURL });
        }
        if (key === 'field') {
            const [name, text, inline] = partsOf(block, vars);
            if (!name || !text) throw new Error('Fields look like `field: Name | Text | inline`');
            embed.addFields({ name, value: text, inline: inline?.toLowerCase() === 'inline' });
        }
    }
    return { content, embeds: [embed], components: buttonRows(buttons) };
}

// ===================== CONTAINER =====================
function buildContainer(code, vars) {
    let blocks = isScript(code) ? parseScript(code) : parse(code, CONTAINER_KEYS);
    // alles vor {container} steht über der Box
    const outside = [];
    const start = blocks.findIndex(b => b.key === 'container');
    if (start >= 0) {
        for (const b of blocks.slice(0, start)) {
            if (b.key !== 'text') throw new Error('Only `{text}` can stand above `{container}`.');
            outside.push(new TextDisplayBuilder().setContent(fill(b.value, vars)));
        }
        blocks = [{ key: 'color', value: blocks[start].value }, ...blocks.slice(start + 1)];
    }
    const box = new ContainerBuilder();
    const text = content => new TextDisplayBuilder().setContent(content);
    let thumbnail = null;
    let images = [];
    let buttons = [];
    let count = 0;

    const addText = content => {
        count++;
        if (!thumbnail) return box.addTextDisplayComponents(text(content));
        box.addSectionComponents(new SectionBuilder().addTextDisplayComponents(text(content))
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnail)));
        thumbnail = null;
    };
    // aufeinanderfolgende Bilder und Buttons werden gruppiert
    const flush = (keep) => {
        if (keep !== 'image' && images.length) {
            box.addMediaGalleryComponents(new MediaGalleryBuilder()
                .addItems(images.slice(0, 10).map(link => new MediaGalleryItemBuilder().setURL(link))));
            images = [];
            count++;
        }
        if (keep !== 'button' && buttons.length) {
            box.addActionRowComponents(buttonRows(buttons));
            buttons = [];
            count++;
        }
    };

    for (const block of blocks) {
        const { key } = block;
        const value = fill(block.value, vars);
        flush(key);
        if (key === 'separator') {
            box.addSeparatorComponents(new SeparatorBuilder());
            count++;
        }
        if (!value) continue;
        if (key === 'color') box.setAccentColor(color(value));
        if (key === 'title') addText(`## ${value}`);
        if (key === 'text') addText(value);
        if (key === 'footer') addText(`-# ${value}`);
        if (key === 'thumbnail') thumbnail = url(value);
        if (key === 'image') images.push(url(value));
        if (key === 'button') buttons.push(linkButton(partsOf(block, vars)));
    }
    flush();
    if (thumbnail) throw new Error('Put `thumbnail:` **above** a `title:` or `text:`.');
    if (!count) throw new Error('The container is empty.');
    return { components: [...outside, box], flags: MessageFlags.IsComponentsV2 };
}

// ===================== HELP =====================
const EXAMPLES = {
    ce: `{components}$v{text: {user.mention}}$v{container: #64cad3}$v{section: -# {user.display_name}
### Welcome to {guild.name}!
Hey {user.mention}, you are our **{user.join_position_suffix}** member.
Read the rules and have fun!}$v{accessory: thumbnail && {user.avatar}}$v{separator}$v{text: -# {guild.name} • {guild.count} members}$v{end}`,
    embed: `{embed}$v{color: #64cad3}$v{title: Welcome to {guild.name}!}$v{description: Hey {user.mention}, you are our **{user.join_position_suffix}** member.}$v{thumbnail: {user.avatar}}$v{field: Rules && Read them && inline}$v{footer: {guild.count} members}$v{timestamp}$v{end}`
};

function help(message, name) {
    const prefix = message.client.prefixes.get(message.guild.id) || '!';
    const blocks = name === 'ce'
        ? '`text` `container` `section` `accessory` `separator` `image` `button: label && url` `footer` `end`'
        : '`content` `color` `author` `title` `url` `description` `field` `thumbnail` `image` `footer` `timestamp` `button` `end`';
    const variables = '`{user}` `{user.mention}` `{user.display_name}` `{user.avatar}` `{user.id}` `{user.join_position}` `{user.join_position_suffix}` `{guild.name}` `{guild.count}` `{guild.icon}` `{guild.id}`';
    const box = new ContainerBuilder().setAccentColor(0x5865F2).addTextDisplayComponents(new TextDisplayBuilder()
        .setContent(`## ${name === 'ce' ? 'Container' : 'Embed'} Builder\n\`\`\`\n${prefix}${name} ${EXAMPLES[name]}\n\`\`\`\n**Blocks** (joined with \`$v\`): ${blocks}\n**Variables:** ${variables}\n-# Add #channel after ${prefix}${name} to send it there.`));
    return message.reply({ components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
}

// ===================== COMMANDS =====================
const error = (message, content) => message.reply({ content: `❌ ${content}`, allowedMentions: { parse: [] } });

function builder(name, build, aliases) {
    return {
        aliases, permissions: 'ManageMessages', category: 'Server',
        description: `Create ${name === 'ce' ? 'containers' : 'embeds'}: ${name} help`,
        async execute(message) {
            // Zeilenumbrüche bleiben erhalten
            let code = message.content.replace(/^\S+\s*/, '');
            let channel = message.channel;
            const mention = code.match(/^<#(\d+)>\s*/);
            if (mention) {
                channel = message.guild.channels.cache.get(mention[1]);
                code = code.slice(mention[0].length);
            }
            code = code.replace(/^```(?:json)?\n?|\n?```$/g, '').trim();
            if (!code || code.toLowerCase() === 'help') return help(message, name);

            const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
            if (!channel?.isTextBased() || !channel.permissionsFor(message.member).has(needed)) {
                return error(message, 'You cannot send messages there.');
            }
            try {
                const payload = build(code, await variables(message));
                // {user.mention} darf nur dich selbst pingen
                await channel.send({ ...payload, allowedMentions: { users: [message.author.id] } });
            } catch (e) {
                return error(message, `${e.message.slice(0, 500)}\nUse \`${name} help\` to see the format.`);
            }
            return message.react('✅').catch(() => {});
        }
    };
}

const subCommands = {
    embed: builder('embed', buildEmbed, ['eb', 'embedbuilder']),
    ce: builder('ce', buildContainer, ['container'])
};

// ===================== WELCOME MIT SCRIPT =====================
const BUILDERS = { ce: buildContainer, embed: buildEmbed };

async function db(query) {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
}

const getScripts = (supabase, guildId) =>
    db(supabase.from('welcome_scripts').select('*').eq('guild_id', guildId));
const deleteScript = (supabase, guildId, channelId) =>
    db(supabase.from('welcome_scripts').delete().eq('guild_id', guildId).eq('channel_id', channelId).select());

async function sendWelcome(row, member) {
    const channel = member.guild.channels.cache.get(row.channel_id);
    if (!channel) return false;
    const vars = await variables({ guild: member.guild, author: member.user, member });
    const payload = BUILDERS[row.type](row.script, vars);
    await channel.send({ ...payload, allowedMentions: { users: [member.id] } });
    return true;
}

async function saveScript(supabase, guildId, channelId, type, script) {
    await deleteScript(supabase, guildId, channelId);
    await db(supabase.from('welcome_scripts').insert({ guild_id: guildId, channel_id: channelId, type, script }));
    // sonst käme zusätzlich die alte Begrüßung
    await db(supabase.from('welcome_messages').delete().eq('guild_id', guildId).eq('channel_id', channelId));
}

async function addScript(message, supabase, channelId, type, code) {
    const channel = message.guild.channels.cache.get(channelId);
    if (!channel?.isTextBased()) return error(message, 'Channel not found.');
    const script = code.replace(/^```(?:json)?\n?|\n?```$/g, '').trim();
    try {
        BUILDERS[type](script, await variables(message)); // vor dem Speichern prüfen
    } catch (e) {
        return error(message, `${e.message.slice(0, 500)}\nUse \`${type} help\` to see the format.`);
    }
    await saveScript(supabase, message.guild.id, channelId, type, script);
    return message.reply({ content: `✅ Welcome script saved for ${channel}. Try \`welcome test\`.`, allowedMentions: { parse: [] } });
}

// erweitert die welcome-Befehle aus server.js
function extendWelcome(client) {
    const original = {
        add: client.commands.get('welcome-add'),
        remove: client.commands.get('welcome-remove'),
        main: client.commands.get('welcome')
    };
    if (!original.add || !original.remove || !original.main) return console.warn('⚠️ Welcome-Befehle nicht gefunden');

    const add = async (message, args, context) => {
        const match = message.content.match(/^\S+(?:\s+add)?\s+<#(\d+)>\s+(ce|embed)(?=\s)\s*([\s\S]+)$/i);
        if (match) return addScript(message, context.supabase, match[1], match[2].toLowerCase(), match[3]);
        // normale Textbegrüßung ersetzt ein Script
        const channel = message.mentions.channels.first();
        if (channel) await deleteScript(context.supabase, message.guild.id, channel.id);
        return original.add.execute(message, args, context);
    };
    const remove = async (message, args, context) => {
        const channel = message.mentions.channels.first();
        const removed = channel ? await deleteScript(context.supabase, message.guild.id, channel.id) : [];
        if (removed.length) return message.reply({ content: `✅ Welcome script removed from ${channel}.`, allowedMentions: { parse: [] } });
        return original.remove.execute(message, args, context);
    };
    const main = async (message, args, context) => {
        const action = args[0]?.toLowerCase();
        if (action === 'add' || action === 'remove') {
            message.content = message.content.replace(/^(\S+)\s+(add|remove)/i, '$1-$2');
            return (action === 'add' ? add : remove)(message, args.slice(1), context);
        }
        if (action === 'test') {
            const scripts = await getScripts(context.supabase, message.guild.id);
            for (const row of scripts) {
                await sendWelcome(row, message.member).catch(e => error(message, e.message.slice(0, 500)));
            }
            const normal = await db(context.supabase.from('welcome_messages').select('channel_id').eq('guild_id', message.guild.id));
            if (scripts.length && !normal.length) return message.react('✅').catch(() => {});
        }
        return original.main.execute(message, args, context);
    };

    for (const [command, execute] of [[original.add, add], [original.remove, remove], [original.main, main]]) {
        const wrapped = { ...command, execute };
        for (const [key, value] of client.commands) if (value === command) client.commands.set(key, wrapped);
    }
}

function init(client, supabase) {
    client.on(Events.GuildMemberAdd, async member => {
        try {
            for (const row of await getScripts(supabase, member.guild.id)) await sendWelcome(row, member);
        } catch (e) {
            console.error('Welcome script:', e.message);
        }
    });
    // index.js trennt nur an Leerzeichen: ",ce" mit direktem Zeilenumbruch hier abfangen
    client.on(Events.MessageCreate, async message => {
        if (message.author.bot || !message.guild || client.blacklist.has(message.author.id)) return;
        const prefix = client.prefixes.get(message.guild.id) || (await new Promise(r => setTimeout(r, 1500)),
            client.prefixes.get(message.guild.id) || '!');
        if (!message.content.startsWith(prefix)) return;
        const first = message.content.slice(prefix.length).trim().split(/ +/)[0];
        if (!first.includes('\n')) return;
        const name = first.split('\n')[0].toLowerCase();
        const command = Object.entries(subCommands)
            .find(([key, c]) => key === name || c.aliases.includes(name))?.[1];
        if (!command || client.disabledCommands.get(message.guild.id)?.has(command)) return;
        if (!message.member?.permissions.has(command.permissions)) return;
        command.execute(message).catch(e => console.error('Embed builder:', e.message));
    });
    client.once(Events.ClientReady, () => {
        extendWelcome(client);
    });
}

module.exports = { category: 'Server', subCommands, init, BUILDERS, variables, getScripts, saveScript, deleteScript };
