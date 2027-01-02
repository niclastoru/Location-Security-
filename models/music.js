const {
    AudioPlayerStatus, VoiceConnectionStatus, StreamType, NoSubscriberBehavior,
    createAudioPlayer, createAudioResource, joinVoiceChannel, entersState
} = require('@discordjs/voice');
const {
    ContainerBuilder, TextDisplayBuilder, SectionBuilder, ThumbnailBuilder,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags
} = require('discord.js');
const { Readable } = require('stream');
const { findSong, openSong, getCharts, findLyrics } = require('../lib/songs');
const { findStations, currentTitle } = require('../lib/radio');

process.env.FFMPEG_PATH = require('ffmpeg-static');
const IDLE_TIMEOUT = 2 * 60 * 1000;
const MAX_QUEUE = 100;

const musicQueues = new Map();

// ===================== UI =====================
const COLORS = { success: 0x57F287, error: 0xED4245, info: 0x5865F2, music: 0xFF0000 };

function card(type, title, body, { thumbnail, buttons } = {}) {
    const box = new ContainerBuilder().setAccentColor(COLORS[type]);
    const head = new TextDisplayBuilder().setContent(`## ${title}\n${String(body).slice(0, 3800)}`);
    if (thumbnail) {
        box.addSectionComponents(new SectionBuilder().addTextDisplayComponents(head)
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnail)));
    } else {
        box.addTextDisplayComponents(head);
    }
    if (buttons) box.addActionRowComponents(buttons);
    return box;
}
const v2 = box => ({ components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
const reply = (message, type, title, body, extra) => message.reply(v2(card(type, title, body, extra)));

const formatDuration = s => {
    if (!s) return '--:--';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};
const link = song => `[${song.title.replace(/[[\]]/g, '')}](${song.url})`;
const songInfo = song => `${link(song)}\n⏱️ ${song.live ? '🔴 Live' : formatDuration(song.duration)} • 👤 ${song.requestedBy} • ${song.source}`
    + (song.preview ? '\n-# Preview: the full version is protected. Full hits: `!radio`' : '');

// ===================== PLAYER =====================
async function createQueue(message, voiceChannel) {
    const guildId = message.guild.id;
    const queue = {
        songs: [], current: null, loop: 'off', volume: 0.5,
        textChannel: message.channel, voiceChannelId: voiceChannel.id,
        abort: null, panel: null, idleTimer: null,
        player: createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } }),
        connection: joinVoiceChannel({
            channelId: voiceChannel.id, guildId,
            adapterCreator: message.guild.voiceAdapterCreator, selfDeaf: true
        })
    };
    musicQueues.set(guildId, queue);

    queue.connection.subscribe(queue.player); // ohne das gibt es keinen Ton
    queue.player.on(AudioPlayerStatus.Idle, oldState => {
        // nie Ton geliefert: nicht endlos wiederholen
        if (oldState.resource?.playbackDuration === 0) queue.failed = true;
        next(guildId);
    });
    queue.player.on('error', error => console.error('Player error:', error.message));

    queue.connection.on(VoiceConnectionStatus.Disconnected, async () => {
        try {
            // kurz warten: evtl. wurde der Bot nur verschoben
            await Promise.race([
                entersState(queue.connection, VoiceConnectionStatus.Signalling, 5000),
                entersState(queue.connection, VoiceConnectionStatus.Connecting, 5000)
            ]);
        } catch {
            destroy(guildId);
        }
    });

    try {
        await entersState(queue.connection, VoiceConnectionStatus.Ready, 20000);
    } catch (error) {
        destroy(guildId);
        throw error;
    }
    return queue;
}

function destroy(guildId) {
    const queue = musicQueues.get(guildId);
    if (!queue) return;
    musicQueues.delete(guildId); // zuerst, damit "Idle" nichts Neues startet
    clearTimeout(queue.idleTimer);
    queue.abort?.abort();
    queue.panel?.stop();
    queue.player.stop(true);
    if (queue.connection.state.status !== VoiceConnectionStatus.Destroyed) queue.connection.destroy();
}

function next(guildId) {
    const queue = musicQueues.get(guildId);
    if (!queue) return;
    queue.abort?.abort();
    queue.panel?.stop();

    // Radio und Vorgelesenes nie wiederholen
    const again = queue.current && !queue.current.live && !queue.current.audio && !queue.failed;
    if (again && queue.loop === 'song') queue.songs.unshift(queue.current);
    else if (again && queue.loop === 'queue') queue.songs.push(queue.current);

    queue.current = queue.songs.shift() || null;
    if (!queue.current) {
        queue.idleTimer = setTimeout(() => destroy(guildId), IDLE_TIMEOUT);
        return;
    }
    start(guildId, queue);
}

async function start(guildId, queue) {
    clearTimeout(queue.idleTimer);
    queue.failed = false;
    const song = queue.current;
    const abort = new AbortController();
    queue.abort = abort;

    try {
        const opened = song.audio ? new Blob([song.audio]).stream() : await openSong(song, abort.signal);
        if (abort.signal.aborted) return;
        const input = typeof opened === 'string' ? opened : Readable.fromWeb(opened);
        if (typeof input !== 'string') {
            input.on('error', error => { if (!abort.signal.aborted) console.error('Stream:', error.message); });
        }

        const resource = createAudioResource(input, { inputType: StreamType.Arbitrary, inlineVolume: true });
        resource.volume.setVolume(song.audio ? 1 : queue.volume);
        queue.player.play(resource);
        if (!song.audio) await sendPanel(guildId, queue);
    } catch (error) {
        if (abort.signal.aborted || queue.current !== song) return; // übersprungen oder gestoppt
        console.error('Playback:', error.message);
        queue.failed = true;
        queue.textChannel.send(v2(card('error', '❌ Playback Error', `Could not play ${link(song)}`))).catch(() => {});
        next(guildId);
    }
}

// ===================== PANEL MIT BUTTONS =====================
const button = (id, label) => new ButtonBuilder().setCustomId(`music_${id}`).setLabel(label).setStyle(ButtonStyle.Secondary);
const controls = () => new ActionRowBuilder().addComponents(
    button('pause', '⏯️'), button('skip', '⏭️'), button('loop', '🔁'), button('stop', '⏹️'));
const panelCard = queue => card('music', '🎵 Now Playing',
    `${songInfo(queue.current)}\n-# Loop: ${queue.loop} • Volume: ${Math.round(queue.volume * 100)}%`,
    { thumbnail: queue.current.thumbnail, buttons: controls() });

async function sendPanel(guildId, queue) {
    const song = queue.current;
    const msg = await queue.textChannel.send(v2(panelCard(queue)));
    const collector = msg.createMessageComponentCollector();
    collector.on('end', () => {
        msg.edit(v2(card('info', '🎵 Played', songInfo(song), { thumbnail: song.thumbnail }))).catch(() => {});
    });
    // Song kann während des Sendens schon gewechselt haben
    if (musicQueues.get(guildId) !== queue || queue.current !== song) return collector.stop();
    queue.panel = collector;

    collector.on('collect', async interaction => {
        try {
            if (interaction.member.voice.channelId !== interaction.guild.members.me.voice.channelId) {
                return await interaction.reply({ content: '❌ Join my voice channel first.', flags: MessageFlags.Ephemeral });
            }
            const action = interaction.customId.slice(6);
            if (action === 'stop' || action === 'skip') {
                await interaction.deferUpdate();
                if (action === 'stop') return destroy(guildId);
                return skip(queue);
            }
            if (action === 'pause') togglePause(queue);
            if (action === 'loop') queue.loop = { off: 'song', song: 'queue', queue: 'off' }[queue.loop];
            await interaction.update(v2(panelCard(queue)));
        } catch (error) {
            console.error('Music button:', error);
        }
    });
}

function togglePause(queue) {
    if (queue.player.state.status === AudioPlayerStatus.Paused) queue.player.unpause();
    else queue.player.pause();
}

function skip(queue) {
    // beim Song-Loop den aktuellen Song nicht wiederholen
    if (queue.loop === 'song') queue.current = null;
    // lädt der Song noch, kommt kein "Idle"-Event
    if (queue.player.state.status === AudioPlayerStatus.Idle) next(queue.textChannel.guild.id);
    else queue.player.stop(true);
}

// ===================== COMMANDS =====================
// needsQueue: Befehl braucht laufende Musik und denselben Voice-Channel
function music(description, aliases, execute, needsQueue = true) {
    return {
        aliases, description, category: 'Music',
        async execute(message, args, context) {
            const queue = musicQueues.get(message.guild.id);
            if (needsQueue) {
                if (!queue?.current) return reply(message, 'error', '❌ No Song', 'Nothing is playing.');
                if (message.member.voice.channelId !== message.guild.members.me.voice.channelId) {
                    return reply(message, 'error', '❌ Wrong Channel', 'Join my voice channel first.');
                }
            }
            return execute(message, args, queue, context);
        }
    };
}

// Fehlertext oder null
function voiceProblem(member, guild) {
    const channel = member.voice.channel;
    if (!channel) return 'You must be in a voice channel!';
    if (!channel.joinable || !channel.speakable) return 'I need **Connect** and **Speak**.';
    const active = musicQueues.get(guild.id);
    if (active && active.voiceChannelId !== channel.id && guild.members.me.voice.channelId !== channel.id) {
        return 'I am already playing in another channel.';
    }
    return null;
}

// hängt einen Song an oder startet einen Radiosender sofort; Ergebnis: { song } oder { error }
async function enqueue(message, member, found) {
    // während der Suche kann der Nutzer den Channel verlassen haben
    const problem = voiceProblem(member, message.guild);
    if (problem) return { error: problem };
    const queue = musicQueues.get(message.guild.id) || await createQueue(message, member.voice.channel);
    if (queue.songs.length >= MAX_QUEUE) return { error: `Queue is full (max. ${MAX_QUEUE} songs).` };
    const song = { ...found, requestedBy: member.user.username };
    if (song.live) queue.songs.unshift(song);
    else queue.songs.push(song);
    queue.textChannel = message.channel;
    if (!queue.current) next(message.guild.id);
    // Radio endet nie von selbst
    else if (song.live || queue.current.live) skip(queue);
    return { song };
}

// Vorlesen (!tts vc). Ergebnis: Fehlertext oder null
async function sayInVoice(message, { audio, seconds, title }) {
    const problem = sayInVoice.problem(message.member, message.guild);
    if (problem) return problem;
    const { error } = await enqueue(message, message.member, {
        audio, title, url: 'https://akhibot.com', artist: '', track: title, duration: seconds, source: 'Text to speech', thumbnail: null
    });
    return error || null;
}
sayInVoice.problem = (member, guild) => {
    const queue = musicQueues.get(guild.id);
    const playing = queue?.current && !queue.current.audio;
    return voiceProblem(member, guild) || (playing ? 'Music is playing. Stop it first, then I can speak.' : null);
};

async function addSong(message, member, query) {
    const found = await findSong(query);
    return found ? enqueue(message, member, found) : { error: 'No song found.' };
}

// Liste mit Auswahlmenü. items: [{ name, by, value }], pick(member, value) liefert { song } oder { error }
async function picker(message, title, body, items, { thumbnail, max }, pick) {
    const menu = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('music_pick')
        .setPlaceholder('▶️ Choose').setMinValues(1).setMaxValues(Math.min(max, items.length))
        .addOptions(items.map((item, i) => ({
            label: `${i + 1}. ${item.name}`.slice(0, 100), value: String(i), ...(item.by && { description: item.by.slice(0, 100) })
        }))));
    const sent = await reply(message, 'music', title, body, { thumbnail, buttons: menu });
    const collector = sent.createMessageComponentCollector({ time: 5 * 60 * 1000 });
    collector.on('end', () => { sent.edit(v2(card('music', title, body, { thumbnail }))).catch(() => {}); });
    collector.on('collect', async interaction => {
        try {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const problem = voiceProblem(interaction.member, message.guild);
            if (problem) return await interaction.editReply(`❌ ${problem}`);
            const lines = [];
            for (const value of interaction.values) {
                const item = items[Number(value)];
                const { song, error } = await pick(interaction.member, item.value);
                lines.push(song ? `✅ ${song.title}${song.preview ? ' (preview)' : ''}` : `❌ ${item.name}: ${error}`);
                await interaction.editReply({ content: lines.join('\n').slice(0, 2000), allowedMentions: { parse: [] } });
            }
        } catch (error) {
            console.error('Music menu:', error);
            await interaction.editReply('❌ Could not play this.').catch(() => {});
        }
    });
}
const listed = items => items.map((item, i) => `\`${i + 1}.\` **${item.name.replace(/[*`]/g, '')}**${item.by ? ` • ${item.by}` : ''}`).join('\n');

// Meldung statt Absturz, wenn ein Dienst nicht antwortet
const online = run => async (message, ...rest) => {
    try {
        return await run(message, ...rest);
    } catch (error) {
        console.error('Music:', error.message);
        return reply(message, 'error', '❌ Not Available', 'This service is not answering right now. Try again later.');
    }
};

const trending = online(async message => {
    const charts = await getCharts(10);
    if (!charts.length) return reply(message, 'error', '❌ Charts', 'The charts are not available right now.');
    const items = charts.map(c => ({ name: c.track, by: c.artist, value: c }));
    return picker(message, '🔥 Trending', `${listed(items)}\n-# Charts by Deezer`, items,
        { thumbnail: charts[0].thumbnail, max: 10 }, (member, wanted) => addSong(message, member, wanted));
});

const radio = online(async (message, args) => {
    const query = args.join(' ').slice(0, 100);
    const problem = voiceProblem(message.member, message.guild);
    if (problem) return reply(message, 'error', '❌ Voice', problem);
    const stations = (await findStations(query)).slice(0, 10);
    if (!stations.length) return reply(message, 'error', '❌ Radio', 'No station found.');
    if (query) {
        const { song, error } = await enqueue(message, message.member, stations[0]);
        return song ? reply(message, 'success', '📻 Radio', songInfo(song), { thumbnail: song.thumbnail })
            : reply(message, 'error', '❌ Radio', error);
    }
    const items = stations.map(s => ({ name: s.title, value: s }));
    return picker(message, '📻 Radio', `${listed(items)}\n-# More: \`!radio <name or genre>\``, items,
        { max: 1 }, (member, station) => enqueue(message, member, station));
});

// an Zeilenenden teilen, Discord erlaubt höchstens 4000 Zeichen pro Nachricht
function pages(text, size = 3500) {
    const result = [''];
    for (const line of text.split('\n')) {
        if (result.at(-1).length + line.length + 1 > size) result.push('');
        result[result.length - 1] += `${line.slice(0, size - 1)}\n`;
    }
    return result;
}

const lyrics = online(async (message, args, queue) => {
    let wanted = args.join(' ').slice(0, 200);
    const current = wanted ? null : queue?.current;
    if (!wanted && !current) return reply(message, 'error', '❌ Lyrics', 'Nothing is playing. Use `!lyrics <song>`');
    await message.channel.sendTyping().catch(() => {});
    if (current?.live) {
        wanted = await currentTitle(current.stream);
        if (!wanted) return reply(message, 'error', '❌ Lyrics', 'This station does not tell me the song. Use `!lyrics <song>`');
    }
    const found = await findLyrics(wanted || current);
    if (!found) {
        return reply(message, 'error', '❌ Lyrics', `No lyrics found for **${(wanted || current.title).replace(/[*`]/g, '').slice(0, 200)}**.`);
    }

    const parts = pages(found.text.replace(/([\\`_~|])/g, '\\$1')).slice(0, 3);
    for (const [i, part] of parts.entries()) {
        const last = i === parts.length - 1 ? '\n-# Lyrics by LRCLIB' : '';
        const box = v2(card('music', i ? '📜 …' : `📜 ${found.title.slice(0, 200)}`, part + last,
            i || !current?.thumbnail ? {} : { thumbnail: current.thumbnail }));
        await (i ? message.channel.send(box) : message.reply(box));
    }
});

const subCommands = {
    play: music('Play a song or an attached audio file', ['p', 'add'], async (message, args) => {
        const query = args.join(' ').slice(0, 200);
        const problem = voiceProblem(message.member, message.guild);
        if (problem) return reply(message, 'error', '❌ Voice', problem);
        const file = message.attachments.first();
        if (!query && !file) return reply(message, 'error', '❌ No Song', '`!play <song or artist>` or attach an audio file');
        if (file && !file.contentType?.startsWith('audio/')) return reply(message, 'error', '❌ No Audio', 'Please attach an audio file, e.g. MP3.');
        if (/^https?:\/\//i.test(query)) return reply(message, 'error', '❌ No Links', 'Please use the name: `!play <song or artist>`');

        const loading = await reply(message, 'info', '🔍 Searching', 'One moment…');
        const edit = (type, title, body, extra) => loading.edit(v2(card(type, title, body, extra)));
        try {
            const title = file?.name.replace(/\.\w+$/, '').replace(/_/g, ' ');
            const { song, error } = await (file
                ? enqueue(message, message.member, {
                    source: 'File', id: file.id, stream: file.url, url: message.url, title, artist: '', track: title,
                    duration: Math.round(file.duration || 0), thumbnail: null
                })
                : addSong(message, message.member, query));
            return await (song ? edit('success', '📋 Added', songInfo(song), { thumbnail: song.thumbnail })
                : edit('error', '❌ Not Added', error));
        } catch (error) {
            console.error('Play error:', error);
            await edit('error', '❌ Error', 'Could not play this song. Check the console.');
        }
    }, false),

    trending: music('Show and play the current charts', ['charts', 'trends', 'hits'], trending, false),

    radio: music('Play a live radio station', ['station'], radio, false),

    lyrics: music('Lyrics of the current song or: lyrics <song>', ['ly', 'songtext'], lyrics, false),

    skip: music('Skip the current song', ['s', 'next'], (message, args, queue) => {
        skip(queue);
        return reply(message, 'success', '⏭️ Skipped', 'Song skipped.');
    }),

    stop: music('Stop music and leave', ['leave', 'dc'], (message) => {
        destroy(message.guild.id);
        return reply(message, 'success', '👋 Stopped', 'Music stopped.');
    }, false),

    pause: music('Pause the music', ['hold'], (message, args, queue) => {
        queue.player.pause();
        return reply(message, 'success', '⏸️ Paused', 'Use `!resume` to continue.');
    }),

    resume: music('Resume the music', ['unpause'], (message, args, queue) => {
        queue.player.unpause();
        return reply(message, 'success', '▶️ Resumed', 'Music continues.');
    }),

    volume: music('Change volume (0-200)', ['vol', 'v'], (message, args, queue) => {
        const volume = Number(args[0]);
        if (!args[0] || !Number.isFinite(volume) || volume < 0 || volume > 200) {
            return reply(message, 'error', '❌ Volume', '`!volume <0-200>`');
        }
        queue.volume = volume / 100;
        queue.player.state.resource?.volume.setVolume(queue.volume);
        return reply(message, 'success', '🔊 Volume', `${volume}%`);
    }),

    queue: music('Show the queue', ['q', 'list'], (message, args, queue) => {
        const upcoming = queue.songs.slice(0, 10).map((s, i) => `\`${i + 1}.\` ${link(s)} • ${s.requestedBy}`);
        const more = queue.songs.length > 10 ? `\n… and ${queue.songs.length - 10} more` : '';
        return reply(message, 'info', '📋 Queue',
            `**Now:** ${link(queue.current)}\n\n${upcoming.join('\n') || 'No more songs.'}${more}\n-# Loop: ${queue.loop}`);
    }),

    nowplaying: music('Show the current song', ['np', 'current'], (message, args, queue) =>
        reply(message, 'music', '🎵 Now Playing', songInfo(queue.current), { thumbnail: queue.current.thumbnail })),

    loop: music('Loop: off, song or queue', ['repeat', 'l'], (message, args, queue) => {
        const mode = args[0]?.toLowerCase();
        queue.loop = ['off', 'song', 'queue'].includes(mode) ? mode : (queue.loop === 'off' ? 'song' : 'off');
        return reply(message, 'success', '🔁 Loop', `Mode: **${queue.loop}**`);
    }),

    shuffle: music('Shuffle the queue', ['mix'], (message, args, queue) => {
        for (let i = queue.songs.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [queue.songs[i], queue.songs[j]] = [queue.songs[j], queue.songs[i]];
        }
        return reply(message, 'success', '🔀 Shuffled', `${queue.songs.length} songs mixed.`);
    }),

    remove: music('Remove a song', ['delete', 'rm'], (message, args, queue) => {
        const index = Number(args[0]) - 1;
        if (!Number.isInteger(index) || !queue.songs[index]) {
            return reply(message, 'error', '❌ Remove', '`!remove <number from !queue>`');
        }
        const [removed] = queue.songs.splice(index, 1);
        return reply(message, 'success', '🗑️ Removed', link(removed));
    }),

    // "clear" gehört schon zu !purge
    clearqueue: music('Clear the queue', ['cq', 'empty'], (message, args, queue) => {
        queue.songs = [];
        return reply(message, 'success', '🗑️ Cleared', 'Queue cleared.');
    }),

    musichelp: music('Show music commands', ['music', 'mhelp'], message =>
        reply(message, 'info', '🎵 Music Commands',
            '`!play` `!trending` `!radio` `!lyrics`\n`!pause` `!resume` `!skip` `!stop` `!volume`\n`!queue` `!nowplaying` `!shuffle` `!remove` `!clearqueue` `!loop`'), false)
};

module.exports = { category: 'Music', subCommands, musicQueues, sayInVoice };
