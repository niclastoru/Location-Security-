// Slash-Commands: führen dieselben Befehle aus wie mit Prefix. Dafür bekommt der Befehl ein Objekt, das wie eine Nachricht aussieht.
const { ApplicationCommandOptionType: T, ApplicationCommandType, InteractionContextType, ApplicationIntegrationType, PermissionsBitField, Collection, MessageFlags, Events } = require('discord.js');
const { VOICES } = require('../lib/voices');

// ===================== LISTE =====================
const option = (type, name, description, extra = {}) => ({ type, name, description, required: true, ...extra });
const optional = o => ({ ...o, required: false });
const choice = (...values) => ({ choices: values.map(v => ({ name: v, value: v })) });
const member = (text = 'Member') => option(T.User, 'user', text);
const reason = optional(option(T.String, 'reason', 'Why?', { max_length: 400 }));
const bet = option(T.String, 'bet', 'How many coins? A number, half or all', { max_length: 9 });

// Name: [Befehl des Bots, Beschreibung, Optionen in der Reihenfolge der Argumente, Besonderheiten]
// raw: Nachrichten in den Kanal bleiben eigene Nachrichten    secret: die Antwort sieht nur, wer den Befehl benutzt
const LIST = {
    help: ['help', 'Show all commands or look up one', [optional(option(T.String, 'command', 'Name of a command', { autocomplete: true, max_length: 50 }))]],
    setup: ['setup', 'Set up the bot step by step with a menu'],

    ban: ['ban', 'Ban a user', [member(), reason]],
    unban: ['unban', 'Unban a user', [option(T.String, 'id', 'ID of the user', { min_length: 17, max_length: 20 })]],
    kick: ['kick', 'Kick a member', [member(), reason]],
    timeout: ['timeout', 'Put a member in timeout', [member(), option(T.String, 'time', 'How long? For example 10m, 1h or 7d', { max_length: 8 }), reason]],
    untimeout: ['untimeout', 'Remove a timeout', [member()]],
    warn: ['warn', 'Warn a member', [member(), reason]],
    warnings: ['history', 'Show the warnings of a member', [optional(member())]],
    purge: ['purge', 'Delete many messages at once', [
        option(T.Integer, 'amount', 'How many messages?', { min_value: 1, max_value: 100 }), optional(member('Only messages of this user')),
        optional(option(T.String, 'type', 'Only messages of this kind', choice('bots', 'humans', 'links', 'images', 'embeds', 'invites')))], { secret: true }],
    lock: ['lock', 'Lock this channel'],
    unlock: ['unlock', 'Unlock this channel'],
    slowmode: ['slowmode', 'Set the slowmode of this channel', [option(T.Integer, 'seconds', '0 turns it off', { min_value: 0, max_value: 21600 })]],
    ticketpanel: ['ticketpanel', 'Create your own ticket panel', [optional(option(T.Channel, 'channel', 'Where should the panel go?', { channel_types: [0, 5] }))]],
    giveaway: ['gstart', 'Start a giveaway', [
        option(T.String, 'time', 'How long? For example 30m, 2h or 1d', { max_length: 8 }), option(T.Integer, 'winners', 'How many winners?', { min_value: 1, max_value: 10 }),
        option(T.String, 'prize', 'What can people win?', { max_length: 100 }), optional(option(T.Channel, 'channel', 'Where? Without it: here', { channel_types: [0, 5] }))], { raw: true, secret: true }],

    play: ['play', 'Play a song in your voice channel', [option(T.String, 'song', 'Name of the song or artist', { max_length: 200 })], { raw: true }],
    radio: ['radio', 'Play a live radio station', [optional(option(T.String, 'station', 'Name or genre', { max_length: 100 }))], { raw: true }],
    lyrics: ['lyrics', 'Show the lyrics of the current or any song', [optional(option(T.String, 'song', 'Name of the song', { max_length: 200 }))]],
    nowplaying: ['nowplaying', 'Show the current song'],
    queue: ['queue', 'Show the next songs'],
    skip: ['skip', 'Skip the current song'],
    pause: ['pause', 'Pause the music'],
    resume: ['resume', 'Resume the music'],
    stop: ['stop', 'Stop the music'],
    volume: ['volume', 'Change the volume', [option(T.Integer, 'percent', '0 to 200', { min_value: 0, max_value: 200 })]],

    profile: ['profile', 'Show a profile card', [optional(member())]],
    tts: ['tts', 'Read a text out loud', [option(T.String, 'text', 'What should I say?', { max_length: 300 }),
        optional(option(T.String, 'voice', 'Which voice?', { choices: Object.entries(VOICES).map(([id, v]) => ({ name: `${v.label} (${v.language})`, value: `--${id}` })) })),
        optional(option(T.String, 'where', 'Audio file or your voice channel?', { choices: [{ name: 'Audio file', value: '--file' }, { name: 'My voice channel', value: '--vc' }] }))]],
    tweet: ['tweet', 'Turn your text into a post', [option(T.String, 'text', 'What do you want to post?', { max_length: 280 })]],
    wanted: ['wanted', 'Make a wanted poster of someone', [optional(member())]],
    text: ['text', 'Write in a funny style', [option(T.String, 'style', 'Which style?', choice('mock', 'reverse', 'flip', 'clap', 'uwu', 'fancy', 'gothic', 'bubble', 'wide')), option(T.String, 'text', 'Your text', { max_length: 300 })]],
    spotify: ['spotify', 'Show what someone is playing on Spotify', [optional(member())]],
    fm: ['fm', 'Show what someone is listening to (ListenBrainz)', [optional(member())]],
    fmtop: ['fmtop', 'Show the top artists, songs or albums of someone (ListenBrainz)', [
        optional(option(T.String, 'type', 'Artists, songs or albums?', choice('artists', 'songs', 'albums'))),
        optional(option(T.String, 'time', 'Which time?', choice('week', 'month', 'year', 'all'))), optional(member())]],
    fmset: ['fmset', 'Connect your ListenBrainz account', [option(T.String, 'name', 'Your ListenBrainz name, or remove', { max_length: 64 })], { secret: true }],
    level: ['level', 'Show level and XP', [optional(member())]],
    leaderboard: ['leaderboard', 'Show the most active members', [optional(option(T.String, 'type', 'Messages or voice?', choice('messages', 'voice')))]],
    ship: ['ship', 'How well do two people match?', [member('First person'), optional(option(T.User, 'second', 'Second person. Without it: you'))]],
    aura: ['aura', 'Check the aura of someone', [optional(member())]],
    rizz: ['rizz', 'Check the rizz of someone', [optional(member())]],
    afk: ['afk', 'Tell others that you are away', [optional(option(T.String, 'reason', 'Why?', { max_length: 200 }))]],
    remind: ['remind', 'Set a reminder', [option(T.String, 'time', 'When? For example 10m, 2h or 1d', { max_length: 8 }), option(T.String, 'text', 'What should I remind you of?', { max_length: 500 })]],

    balance: ['balance', 'Show coins', [optional(member())]],
    daily: ['daily', 'Get free coins every day'],
    work: ['work', 'Earn coins every hour'],
    pay: ['pay', 'Give coins to someone', [member(), option(T.Integer, 'amount', 'How many coins?', { min_value: 1, max_value: 999999999 })]],
    slots: ['slots', 'Play the slot machine', [bet]],
    blackjack: ['blackjack', 'Play Blackjack against the bot', [bet]],
    roulette: ['roulette', 'Bet on a color, even/odd or a number', [option(T.String, 'on', 'red, black, even, odd or a number from 0 to 36', { max_length: 5 }), bet]],

    deletemydata: ['deletemydata', 'Delete what I saved about you', [], { secret: true }],
    google: ['google', 'Search something and swipe through pictures', [option(T.String, 'search', 'What are you looking for?', { max_length: 200 })]],
    avatar: ['useravatar', 'Show a profile picture', [optional(member())]],
    userinfo: ['userinfo', 'Show information about a member', [optional(member())]],
    serverinfo: ['serverinfo', 'Show information about this server']
};
const QUOTE = 'Quote this message'; // Rechtsklick oder langes Drücken auf eine Nachricht

// ===================== ANMELDEN BEI DISCORD =====================
function definitions(client) {
    const shared = command => ({
        contexts: [InteractionContextType.Guild],
        integrationTypes: [ApplicationIntegrationType.GuildInstall],
        // Mitglieder ohne das Recht sehen den Befehl nicht. Geprüft wird trotzdem bei jedem Aufruf.
        default_member_permissions: command.permissions ? String(new PermissionsBitField(command.permissions).bitfield) : null
    });
    const list = [];
    for (const [name, [target, description, options = []]] of Object.entries(LIST)) {
        const command = client.commands.get(target);
        if (!command) { console.warn(`⚠️ Slash-Command /${name}: ${target} gibt es nicht`); continue; }
        list.push({ name, description, options, ...shared(command) });
    }
    if (client.commands.has('quote')) list.push({ name: QUOTE, type: ApplicationCommandType.Message, ...shared(client.commands.get('quote')) });
    return list;
}

// ===================== AUS EINEM SLASH-COMMAND WIRD EINE NACHRICHT =====================
const clean = (payload, flags) => {
    const body = typeof payload === 'string' ? { content: payload } : { ...payload };
    return flags ? { ...body, flags: Number(body.flags || 0) | flags } : body;
};

function createMessage(interaction, name, command, { raw, secret } = {}) {
    const { client, guild, member: author, user } = interaction;
    const args = [];
    const mentions = { users: new Collection(), members: new Collection(), roles: new Collection(), channels: new Collection(), everyone: false };
    const texts = []; // was der Nutzer selbst geschrieben hat
    for (const { name: key } of LIST[name]?.[2] || []) {
        const given = interaction.options.get(key);
        if (!given) continue;
        if (given.user) {
            mentions.users.set(given.user.id, given.user);
            if (given.member) mentions.members.set(given.user.id, given.member);
            args.push(`<@${given.user.id}>`);
        } else if (given.channel) {
            mentions.channels.set(given.channel.id, guild.channels.cache.get(given.channel.id) || given.channel);
            args.push(`<#${given.channel.id}>`);
        } else {
            if (given.type === T.String) texts.push(given.value);
            args.push(...String(given.value).trim().split(/\s+/).filter(Boolean));
        }
    }

    const state = { answers: 0, done: false, reaction: null };
    let first = Promise.resolve();
    // Die erste Antwort ersetzt "denkt nach …", alle weiteren kommen darunter
    const answer = payload => {
        const isFirst = state.answers++ === 0;
        if (isFirst) return (first = interaction.editReply(clean(payload)));
        return first.catch(() => {}).then(() => interaction.followUp(clean(payload, secret ? MessageFlags.Ephemeral : 0)));
    };
    const { channel } = interaction;
    const view = raw ? channel : new Proxy(channel, {
        get(target, key) {
            // nach dem Befehl ist die Interaktion irgendwann abgelaufen, dann normal schreiben
            if (key === 'send') return payload => (state.done ? target.send(payload) : answer(payload));
            const value = Reflect.get(target, key, target);
            return typeof value === 'function' ? value.bind(target) : value;
        }
    });
    const source = interaction.isMessageContextMenuCommand() ? interaction.targetMessage : null;
    return {
        state, texts, args,
        message: {
            id: interaction.id, client, guild, guildId: guild.id, channel: view, channelId: channel.id, member: author, author: user, mentions,
            content: `${client.prefixes.get(guild.id) || '!'}${[command, ...args].join(' ')}`, createdTimestamp: interaction.createdTimestamp, createdAt: interaction.createdAt,
            attachments: new Collection(), embeds: [], webhookId: null, url: `https://discord.com/channels/${guild.id}/${channel.id}`,
            reference: source ? { messageId: source.id, channelId: source.channelId, guildId: guild.id } : null,
            fetchReference: async () => source,
            reply: answer,
            react: async emoji => { state.reaction = String(emoji); },
            delete: async () => {}
        }
    };
}

// ===================== AUSFÜHREN =====================
async function run(interaction, client) {
    const name = interaction.isMessageContextMenuCommand() ? 'quote' : interaction.commandName;
    const [target, , , settings = {}] = LIST[name] || ['quote'];
    const command = client.commands.get(target);
    const refuse = content => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    if (!command) return refuse('❌ This command does not exist anymore.');

    // wer hier nicht schreiben darf (Jail, gesperrter Kanal), darf auch den Bot nicht für sich schreiben lassen
    const needed = ['ViewChannel', interaction.channel?.isThread() ? 'SendMessagesInThreads' : 'SendMessages'];
    if (!interaction.channel || !interaction.appPermissions.has(needed)) return refuse('❌ I cannot write in this channel.');
    if (!interaction.memberPermissions.has(needed)) return refuse('❌ You cannot write in this channel.');

    await interaction.deferReply(settings.secret ? { flags: MessageFlags.Ephemeral } : {});
    const { message, args, state, texts } = createMessage(interaction, name, target, settings);
    try {
        if (texts.length && await client.isBlockedText(message)) {
            if (!state.answers) await message.reply('❌ This text contains something that is not allowed here.');
            return;
        }
        await client.runCommand(message, command, target, args);
        // manche Befehle antworten nur mit einer Reaktion oder gar nicht
        // (raw: dann steht schon eine Nachricht im Kanal, zum Beispiel ein Fehler)
        if (!state.answers) await (settings.raw ? interaction.deleteReply() : message.reply(state.reaction || '✅ Done.'));
    } finally {
        state.done = true;
    }
}

async function suggest(interaction, client) {
    const typed = interaction.options.getFocused().toLowerCase();
    const names = require('./help').uniqueCommands(client).filter(c => c.category !== 'Developer').map(c => c.name);
    const found = [...names.filter(n => n.startsWith(typed)), ...names.filter(n => !n.startsWith(typed) && n.includes(typed))];
    await interaction.respond(found.slice(0, 25).map(n => ({ name: n, value: n })));
}

function init(client) {
    client.once(Events.ClientReady, async () => {
        try {
            const sent = await client.application.commands.set(definitions(client));
            console.log(`⚡ ${sent.size} Slash-Commands bereit`);
        } catch (error) {
            console.error('Slash-Commands anmelden:', error.message);
        }
    });
    client.on(Events.InteractionCreate, async interaction => {
        if (!interaction.inCachedGuild() || client.blacklist?.has(interaction.user.id)) {
            if (interaction.isCommand()) await interaction.reply({ content: '❌ You cannot use me here.', flags: MessageFlags.Ephemeral }).catch(() => {});
            return;
        }
        if (interaction.isAutocomplete()) return void suggest(interaction, client).catch(() => {});
        if (!interaction.isChatInputCommand() && !interaction.isMessageContextMenuCommand()) return;
        try {
            await run(interaction, client);
        } catch (error) {
            console.error(`Slash-Command /${interaction.commandName}:`, error);
            const content = '❌ Something went wrong. Please try again.';
            await (interaction.deferred || interaction.replied ? interaction.followUp({ content, flags: MessageFlags.Ephemeral })
                : interaction.reply({ content, flags: MessageFlags.Ephemeral })).catch(() => {});
        }
    });
}

module.exports = { init, LIST, QUOTE, definitions, createMessage };
