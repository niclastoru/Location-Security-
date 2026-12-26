const {
    AudioPlayerStatus, VoiceConnectionStatus, StreamType, NoSubscriberBehavior,
    createAudioPlayer, createAudioResource, joinVoiceChannel, entersState
} = require('@discordjs/voice');
const {
    ContainerBuilder, TextDisplayBuilder, SectionBuilder, ThumbnailBuilder,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags
} = require('discord.js');
const { spawn, execFile } = require('child_process');
const ytSearch = require('yt-search');

process.env.FFMPEG_PATH = require('ffmpeg-static');
const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
const YTDLP_ARGS = ['--no-playlist', '--no-warnings', '--js-runtimes', 'node'];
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
    if (!s) return 'Live';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};
const link = song => `[${song.title.replace(/[[\]]/g, '')}](${song.url})`;
const songInfo = song => `${link(song)}\n⏱️ ${formatDuration(song.duration)} • 👤 ${song.requestedBy}`;

// ===================== SEARCH =====================
function isYouTubeUrl(query) {
    try {
        return ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']
            .includes(new URL(query).hostname);
    } catch {
        return false;
    }
}

async function findSong(query) {
    if (isYouTubeUrl(query)) {
        const json = await new Promise((resolve, reject) => {
            execFile(YTDLP, [...YTDLP_ARGS, '-J', '--', query], { maxBuffer: 20 * 1024 * 1024, timeout: 30000 },
                (error, stdout) => (error ? reject(error) : resolve(stdout)));
        });
        const v = JSON.parse(json);
        return { title: v.title, url: v.webpage_url, duration: v.is_live ? 0 : Math.round(v.duration || 0), thumbnail: v.thumbnail };
    }
    const v = (await ytSearch(query)).videos[0];
    return v ? { title: v.title, url: v.url, duration: v.seconds, thumbnail: v.thumbnail } : null;
}

// ===================== PLAYER =====================
async function createQueue(message, voiceChannel) {
    const guildId = message.guild.id;
    const queue = {
        songs: [], current: null, loop: 'off', volume: 0.5,
        textChannel: message.channel, voiceChannelId: voiceChannel.id,
        process: null, panel: null, idleTimer: null,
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
    queue.process?.kill();
    queue.panel?.stop();
    queue.player.stop(true);
    if (queue.connection.state.status !== VoiceConnectionStatus.Destroyed) queue.connection.destroy();
}

function next(guildId) {
    const queue = musicQueues.get(guildId);
    if (!queue) return;
    queue.process?.kill();
    queue.panel?.stop();

    if (queue.current && !queue.failed && queue.loop === 'song') queue.songs.unshift(queue.current);
    else if (queue.current && !queue.failed && queue.loop === 'queue') queue.songs.push(queue.current);

    queue.current = queue.songs.shift() || null;
    if (!queue.current) {
        queue.idleTimer = setTimeout(() => destroy(guildId), IDLE_TIMEOUT);
        return;
    }
    start(guildId, queue);
}

function start(guildId, queue) {
    clearTimeout(queue.idleTimer);
    queue.failed = false;
    const song = queue.current;

    const child = spawn(YTDLP, [...YTDLP_ARGS, '-f', 'bestaudio/best', '--quiet', '-o', '-', '--', song.url],
        { stdio: ['ignore', 'pipe', 'pipe'] });
    queue.process = child;
    let errors = '';
    child.stderr.on('data', data => { errors = (errors + data).slice(-1500); });
    child.stdout.on('error', () => {});

    const fail = reason => {
        if (child.killed || queue.current !== song) return;
        queue.failed = true;
        console.error('yt-dlp:', reason);
        queue.textChannel.send(v2(card('error', '❌ Playback Error', `Could not play ${link(song)}`))).catch(() => {});
    };
    child.on('error', error => { fail(error.message); queue.player.stop(true); });
    child.on('close', code => { if (code) fail(errors); });

    const resource = createAudioResource(child.stdout, { inputType: StreamType.Arbitrary, inlineVolume: true });
    resource.volume.setVolume(queue.volume);
    queue.player.play(resource);
    sendPanel(guildId, queue).catch(console.error);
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
    queue.player.stop(true);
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

const subCommands = {
    play: music('Play a song from YouTube', ['p', 'add'], async (message, args) => {
        const voiceChannel = message.member.voice.channel;
        const query = args.join(' ');
        if (!voiceChannel) return reply(message, 'error', '❌ No VC', 'You must be in a voice channel!');
        if (!query) return reply(message, 'error', '❌ No Song', '`!play <YouTube URL or search>`');
        if (!voiceChannel.joinable || !voiceChannel.speakable) {
            return reply(message, 'error', '❌ Missing Permissions', 'I need **Connect** and **Speak**.');
        }
        const active = musicQueues.get(message.guild.id);
        if (active && active.voiceChannelId !== voiceChannel.id && message.guild.members.me.voice.channelId !== voiceChannel.id) {
            return reply(message, 'error', '❌ Busy', 'I am already playing in another channel.');
        }

        const loading = await reply(message, 'info', '🔍 Searching', 'One moment…');
        const edit = (type, title, body, extra) => loading.edit(v2(card(type, title, body, extra)));
        try {
            const found = await findSong(query);
            if (!found) return edit('error', '❌ Not Found', 'No song found.');

            const queue = musicQueues.get(message.guild.id) || await createQueue(message, voiceChannel);
            if (queue.songs.length >= MAX_QUEUE) return edit('error', '❌ Queue Full', `Max. ${MAX_QUEUE} songs.`);
            const song = { ...found, requestedBy: message.author.username };
            queue.songs.push(song);
            queue.textChannel = message.channel;
            await edit('success', '📋 Added', songInfo(song), { thumbnail: song.thumbnail });
            if (!queue.current) next(message.guild.id);
        } catch (error) {
            console.error('Play error:', error);
            await edit('error', '❌ Error', 'Could not play this song. Check the console.');
        }
    }, false),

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
            '`!play` `!pause` `!resume` `!skip` `!stop` `!volume`\n`!queue` `!nowplaying` `!shuffle` `!remove` `!clearqueue` `!loop`'), false)
};

module.exports = { category: 'Music', subCommands, musicQueues };
