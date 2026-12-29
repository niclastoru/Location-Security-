const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

// Laufende Spiele: ID der Spiel-Nachricht -> Session. So stören sich mehrere Spiele nicht.
const gameSessions = new Map();
const SESSION_MS = 10 * 60 * 1000;

function startSession(messageId, session) {
    const timer = setTimeout(() => gameSessions.delete(messageId), SESSION_MS);
    timer.unref();
    gameSessions.set(messageId, session);
}

const GREEN = 0x57F287;
const RED = 0xED4245;
const YELLOW = 0xFEE75C;
const BLUE = 0x5865F2;

const baseEmbed = (client, color, title) => new EmbedBuilder()
    .setColor(color)
    .setAuthor({ name: client.user.username, iconURL: client.user.displayAvatarURL() })
    .setTitle(title)
    .setTimestamp();
const whisper = (interaction, content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

// ========== MEMORY ==========
const CARDS = ['🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼'];
const SIZE = 4;
const SHOW_MS = 1500;

function shuffle(cards) {
    for (let i = cards.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [cards[i], cards[j]] = [cards[j], cards[i]];
    }
    return cards;
}

const newMemory = userId => ({
    type: 'memory', userId, cards: shuffle([...CARDS, ...CARDS]), open: [], matched: new Set(), tries: 0
});

function memoryView(client, session) {
    const done = session.matched.size === session.cards.length;
    const embed = baseEmbed(client, done ? GREEN : BLUE, done ? '🎉 Game Over!' : '🎴 Memory Game')
        .setDescription(`<@${session.userId}>${done ? ' found all pairs!' : ', find all pairs!'}\n`
            + `**Pairs:** ${session.matched.size / 2}/${CARDS.length} • **Tries:** ${session.tries}`);
    if (done) return { embeds: [embed], components: [] };

    const rows = [];
    for (let row = 0; row < SIZE; row++) {
        rows.push(new ActionRowBuilder().addComponents(...Array.from({ length: SIZE }, (_, col) => {
            const index = row * SIZE + col;
            const matched = session.matched.has(index);
            const visible = matched || session.open.includes(index);
            return new ButtonBuilder()
                .setCustomId(`memory_card_${index}`)
                .setEmoji(visible ? session.cards[index] : '❓')
                .setStyle(matched ? ButtonStyle.Success : visible ? ButtonStyle.Primary : ButtonStyle.Secondary)
                .setDisabled(visible);
        })));
    }
    return { embeds: [embed], components: rows };
}

async function playMemory(message, client) {
    const session = newMemory(message.author.id);
    const sent = await message.reply(memoryView(client, session));
    startSession(sent.id, session);
}

async function handleMemory(interaction, session) {
    const index = Number(interaction.customId.split('_')[2]);
    if (session.open.length === 2 || session.open.includes(index) || session.matched.has(index)) {
        return interaction.deferUpdate();
    }
    session.open.push(index);

    let mismatch = false;
    if (session.open.length === 2) {
        session.tries++;
        const [first, second] = session.open;
        if (session.cards[first] === session.cards[second]) {
            session.matched.add(first).add(second);
            session.open = [];
        } else {
            mismatch = true;
        }
    }
    if (session.matched.size === session.cards.length) gameSessions.delete(interaction.message.id);

    try {
        await interaction.update(memoryView(interaction.client, session));
    } finally {
        // beide Karten kurz zeigen, dann wieder zudecken
        if (mismatch) {
            setTimeout(() => {
                session.open = [];
                interaction.message.edit(memoryView(interaction.client, session))
                    .catch(error => console.error('Memory:', error.message));
            }, SHOW_MS);
        }
    }
}

// ========== ROCK PAPER SCISSORS ==========
const RPS = {
    rock: { emoji: '🪨', label: 'Rock', beats: 'scissors' },
    paper: { emoji: '📄', label: 'Paper', beats: 'rock' },
    scissors: { emoji: '✂️', label: 'Scissors', beats: 'paper' }
};
const rpsText = choice => `${RPS[choice].emoji} ${RPS[choice].label}`;
const rpsRow = () => new ActionRowBuilder().addComponents(...Object.entries(RPS).map(([key, { emoji, label }]) =>
    new ButtonBuilder().setCustomId(`rps_${key}`).setLabel(label).setStyle(ButtonStyle.Secondary).setEmoji(emoji)));

async function playRPS(message, args, client) {
    const opponent = message.mentions.users.first();
    const isDuel = opponent && opponent.id !== message.author.id && !opponent.bot;
    const embed = baseEmbed(client, BLUE, `🎮 Rock Paper Scissors ${isDuel ? 'Duel' : 'vs Bot'}`)
        .setDescription(isDuel
            ? `${message.author} challenges ${opponent} to a duel!\n\nClick a button to choose your move.`
            : `${message.author}, choose your move!`);
    const sent = await message.reply({ embeds: [embed], components: [rpsRow()] });
    startSession(sent.id, {
        type: 'rps',
        players: isDuel ? [message.author, opponent] : [message.author, client.user],
        choices: {}
    });
}

async function handleRPS(interaction, session) {
    const choice = interaction.customId.replace('rps_', '');
    const { players, choices } = session;
    if (!RPS[choice]) return interaction.deferUpdate();
    if (choices[interaction.user.id]) return whisper(interaction, '❌ You already chose.');
    choices[interaction.user.id] = choice;

    const bot = interaction.client.user;
    if (players[1].id === bot.id) {
        const options = Object.keys(RPS);
        choices[bot.id] = options[Math.floor(Math.random() * options.length)];
    }
    const [first, second] = players.map(player => choices[player.id]);
    if (!first || !second) return whisper(interaction, `✅ You chose ${rpsText(choice)}! Waiting for opponent...`);

    gameSessions.delete(interaction.message.id);
    const winner = first === second ? null : RPS[first].beats === second ? players[0] : players[1];
    await interaction.update({
        embeds: [baseEmbed(interaction.client, winner ? GREEN : YELLOW, '🎮 Rock Paper Scissors').addFields(
            { name: players[0].username, value: rpsText(first), inline: true },
            { name: players[1].username, value: rpsText(second), inline: true },
            { name: 'Result', value: winner ? `${winner.username} wins! 🎉` : "It's a tie! 🤝", inline: true }
        )],
        components: []
    });
}

// ========== PP DUEL ==========
async function playPPDuel(message, args, client) {
    const opponent = message.mentions.users.first();
    const problem = !opponent ? `Usage: \`${client.prefixes?.get(message.guild.id) || '!'}ppduel @user\``
        : opponent.id === message.author.id ? '❌ You cannot duel yourself!'
            : opponent.bot ? '❌ Bots cannot accept a duel.' : null;
    if (problem) {
        return message.reply({ embeds: [baseEmbed(client, RED, '🍆 PP Duel').setDescription(problem)] });
    }

    const embed = baseEmbed(client, BLUE, '🍆 PP DUEL!')
        .setDescription(`${opponent}, you have been challenged to a PP Duel by ${message.author}!\n\nClick **Accept** to see who has the bigger PP!`)
        .setFooter({ text: "Don't be scared!" });
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('pp_accept').setLabel('Accept Duel').setStyle(ButtonStyle.Success).setEmoji('⚔️'),
        new ButtonBuilder().setCustomId('pp_decline').setLabel('Decline').setStyle(ButtonStyle.Danger).setEmoji('🏳️')
    );
    const sent = await message.reply({ embeds: [embed], components: [row] });
    startSession(sent.id, { type: 'pp', players: [message.author, opponent] });
}

async function handlePP(interaction, session) {
    const [challenger, opponent] = session.players;
    if (interaction.user.id !== opponent.id) return whisper(interaction, `❌ Only ${opponent} can answer this duel.`);
    gameSessions.delete(interaction.message.id);

    if (interaction.customId === 'pp_decline') {
        return interaction.update({
            embeds: [new EmbedBuilder().setColor(RED).setDescription(`❌ ${opponent} declined the PP Duel!`).setTimestamp()],
            components: []
        });
    }
    const sizes = [Math.floor(Math.random() * 21), Math.floor(Math.random() * 21)];
    const winner = sizes[0] === sizes[1] ? null : sizes[0] > sizes[1] ? challenger : opponent;
    await interaction.update({
        embeds: [baseEmbed(interaction.client, winner ? GREEN : YELLOW, '🍆 PP DUEL RESULTS! 🍆')
            .setDescription(`${challenger} vs ${opponent}`)
            .addFields(session.players.map((player, i) => ({
                name: `${player.username}'s PP`, value: `${sizes[i]}cm\n\`8${'='.repeat(sizes[i])}>\``, inline: true
            })))
            .setFooter({ text: winner ? `🏆 WINNER: ${winner.username}! 🏆` : "It's a tie! Both are equally... average." })],
        components: []
    });
}

// ========== ALLE SPIEL-BUTTONS ==========
const handlers = { memory: handleMemory, rps: handleRPS, pp: handlePP };

async function handleGameButtons(interaction) {
    const session = gameSessions.get(interaction.message.id);
    if (!session) return whisper(interaction, '❌ This game has expired. Start a new one!');
    const isPlayer = session.userId === interaction.user.id || session.players?.some(p => p.id === interaction.user.id);
    if (!isPlayer) return whisper(interaction, '❌ This is not your game.');
    return handlers[session.type](interaction, session);
}

module.exports = { playMemory, playRPS, playPPDuel, handleGameButtons };
