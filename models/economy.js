const { randomInt } = require('crypto');
const {
    ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags
} = require('discord.js');
const { db } = require('../lib/db');

// Spielgeld ohne echten Wert. Tabelle und Buchungen: supabase/economy_cases.sql
const MAX_BET = 100000;
const DAY = 24 * 60 * 60;
const HOUR = 60 * 60;

// ===================== UI =====================
const COLORS = { win: 0x57F287, lose: 0xED4245, info: 0xFEE75C };
const money = value => `🪙 **${Number(value).toLocaleString('en-US')}**`;
function card(type, title, body, buttons) {
    const box = new ContainerBuilder().setAccentColor(COLORS[type])
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${title}\n${body}`.slice(0, 3900)));
    if (buttons) box.addActionRowComponents(buttons);
    return { components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
const reply = (message, ...args) => message.reply(card(...args));
const fail = (message, body) => reply(message, 'lose', '❌ Casino', body);

// ===================== KONTO =====================
const change = (supabase, guildId, userId, delta) =>
    db(supabase.rpc('change_coins', { p_guild: guildId, p_user: userId, p_delta: delta }));
const getAccount = async (supabase, guildId, userId) =>
    (await db(supabase.from('economy').select('*').eq('guild_id', guildId).eq('user_id', userId).limit(1)))[0];

const game = (description, aliases, execute) => ({
    description, aliases, category: 'Casino',
    async execute(message, args, { supabase }) {
        try {
            return await execute(message, args, supabase);
        } catch (error) {
            console.error('Casino:', error.message);
            return fail(message, 'The casino is not available. Did an admin run `supabase/economy_cases.sql`?');
        }
    }
});

// Liest den Einsatz und bucht ihn ab; antwortet bei Fehlern selbst und gibt dann null zurück
async function placeBet(message, input, supabase, help) {
    let bet = /^\d{1,9}$/.test(input || '') ? Number(input) : 0;
    if (/^(all|half)$/i.test(input || '')) {
        const coins = Number((await getAccount(supabase, message.guild.id, message.author.id))?.coins || 0);
        bet = Math.min(MAX_BET, input.toLowerCase() === 'all' ? coins : Math.floor(coins / 2));
        if (!bet) { await fail(message, 'You have no coins. Try `!daily` or `!work`.'); return null; }
    }
    if (bet < 1 || bet > MAX_BET) {
        await fail(message, `\`${help}\`\nBet: 1 to ${MAX_BET.toLocaleString('en-US')}, \`half\` or \`all\``);
        return null;
    }
    if (await change(supabase, message.guild.id, message.author.id, -bet) === null) {
        await fail(message, 'You do not have enough coins. Try `!daily` or `!work`.');
        return null;
    }
    return bet;
}

// payout enthält den Einsatz: 0 = verloren, Einsatz = unentschieden
async function settle(message, supabase, bet, payout) {
    const coins = await change(supabase, message.guild.id, message.author.id, payout);
    const result = payout > bet ? `You win ${money(payout - bet)}!`
        : payout === bet ? 'Draw, you get your bet back.' : `You lose ${money(bet - payout)}.`;
    return { type: payout > bet ? 'win' : payout === bet ? 'info' : 'lose', text: `${result}\n-# Balance: ${Number(coins).toLocaleString('en-US')}` };
}

async function claim(message, supabase, kind, amount, seconds, title, text) {
    const { guild, author } = message;
    const coins = await db(supabase.rpc('claim_coins', {
        p_guild: guild.id, p_user: author.id, p_kind: kind, p_amount: amount, p_seconds: seconds
    }));
    if (coins === null) {
        const last = new Date((await getAccount(supabase, guild.id, author.id))[`${kind}_at`]).getTime() / 1000;
        return reply(message, 'info', title, `Come back <t:${Math.ceil(last + seconds)}:R>.`);
    }
    return reply(message, 'win', title, `${text} ${money(amount)}\n-# Balance: ${Number(coins).toLocaleString('en-US')}`);
}

// ===================== BLACKJACK =====================
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const draw = () => ({ rank: RANKS[randomInt(13)], suit: '♠♥♦♣'[randomInt(4)] });
function points(hand) {
    let sum = hand.reduce((total, c) => total + (c.rank === 'A' ? 11 : Number(c.rank) || 10), 0);
    for (let aces = hand.filter(c => c.rank === 'A').length; sum > 21 && aces; aces--) sum -= 10;
    return sum;
}
const show = hand => hand.map(c => `\`${c.rank}${c.suit}\``).join(' ');
const playing = new Set(); // ein Spiel pro Nutzer und Server

async function blackjack(message, args, supabase) {
    const key = `${message.guild.id}:${message.author.id}`;
    if (playing.has(key)) return fail(message, 'Finish your current game first.');
    playing.add(key);
    try {
        const bet = await placeBet(message, args[0], supabase, '!blackjack <bet>');
        if (bet) await playBlackjack(message, supabase, bet);
    } finally {
        playing.delete(key);
    }
}

async function playBlackjack(message, supabase, bet) {
    const player = [draw(), draw()];
    const dealer = [draw(), draw()];
    const table = hidden => `**You (${points(player)}):** ${show(player)}\n**Dealer (${hidden ? '?' : points(dealer)}):** ` +
        (hidden ? `${show(dealer.slice(0, 1))} \`??\`` : show(dealer));
    const buttons = () => new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('bj_hit').setLabel('Hit').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('bj_stand').setLabel('Stand').setStyle(ButtonStyle.Secondary)
    );
    const title = '🃏 Blackjack';
    let sent;
    if (points(player) < 21) {
        try {
            sent = await reply(message, 'info', title, `${table(true)}\n-# Bet: ${bet}. No answer within 60 seconds counts as Stand.`, buttons());
        } catch (error) {
            await change(supabase, message.guild.id, message.author.id, bet); // Spiel kam nie zustande
            throw error;
        }
    }
    while (sent && points(player) < 21) {
        const click = await sent.awaitMessageComponent({
            time: 60000,
            filter: i => {
                if (i.user.id === message.author.id) return true;
                i.reply({ content: 'This is not your game.', flags: MessageFlags.Ephemeral }).catch(() => {});
                return false;
            }
        }).catch(() => null);
        await click?.deferUpdate().catch(() => {});
        if (click?.customId !== 'bj_hit') break;
        player.push(draw());
        if (points(player) < 21) await sent.edit(card('info', title, table(true), buttons())).catch(() => {});
    }

    const mine = points(player);
    const natural = mine === 21 && player.length === 2;
    if (mine <= 21 && !natural) while (points(dealer) < 17) dealer.push(draw());
    const theirs = points(dealer);
    const dealerNatural = theirs === 21 && dealer.length === 2;

    let payout = 0;
    if (mine > 21) payout = 0;
    else if (natural || dealerNatural) payout = natural && dealerNatural ? bet : natural ? Math.floor(bet * 2.5) : 0;
    else if (theirs > 21 || mine > theirs) payout = bet * 2;
    else if (mine === theirs) payout = bet;

    const { type, text } = await settle(message, supabase, bet, payout);
    const final = card(type, title, `${table(false)}\n\n${text}`);
    await (sent ? sent.edit(final) : message.reply(final));
}

// ===================== ROULETTE & SLOTS =====================
const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const ROULETTE = {
    red: n => RED.has(n), black: n => n > 0 && !RED.has(n),
    even: n => n > 0 && n % 2 === 0, odd: n => n % 2 === 1
};
const SYMBOLS = ['🍒', '🍋', '🍇', '🔔', '💎'];
const TRIPLE = { '🍒': 5, '🍋': 8, '🍇': 12, '🔔': 20, '💎': 40 };

// ===================== COMMANDS =====================
const WORK = ['You drove a taxi and earned', 'You streamed all night and earned', 'You delivered pizza and earned', 'You fixed a bot and earned'];

const subCommands = {
    balance: game('Show your coins', ['bal', 'coins', 'wallet'], async (message, args, supabase) => {
        const user = message.mentions.users.first() || message.author;
        const account = await getAccount(supabase, message.guild.id, user.id);
        return reply(message, 'info', `💰 ${user.username}`, money(account?.coins || 0));
    }),

    daily: game('Get free coins every day', ['dailycoins'], (message, args, supabase) =>
        claim(message, supabase, 'daily', 500, DAY, '🎁 Daily', 'You received')),

    work: game('Earn coins every hour', ['job'], (message, args, supabase) =>
        claim(message, supabase, 'work', randomInt(50, 201), HOUR, '💼 Work', WORK[randomInt(WORK.length)])),

    pay: game('Give coins to someone', ['givecoins', 'transfer'], async (message, args, supabase) => {
        const user = message.mentions.users.first();
        const amount = /^\d{1,9}$/.test(args[1] || '') ? Number(args[1]) : 0;
        if (!user || user.bot || user.id === message.author.id || !amount) return fail(message, '`!pay @User <amount>`');
        const coins = await db(supabase.rpc('pay_coins', {
            p_guild: message.guild.id, p_from: message.author.id, p_to: user.id, p_amount: amount
        }));
        if (coins === null) return fail(message, 'You do not have enough coins.');
        return reply(message, 'win', '💸 Paid', `${user} received ${money(amount)}.`);
    }),

    richest: game('Show the richest members', ['baltop', 'rich'], async (message, args, supabase) => {
        const rows = await db(supabase.from('economy').select('user_id, coins').eq('guild_id', message.guild.id)
            .gt('coins', 0).order('coins', { ascending: false }).limit(10));
        return reply(message, 'info', '🏆 Richest', rows.map((r, i) => `\`${i + 1}.\` <@${r.user_id}> ${money(r.coins)}`).join('\n') || 'Nobody has coins yet.');
    }),

    coinflip: game('Bet on heads or tails', ['cf', 'flip'], async (message, args, supabase) => {
        const help = '!coinflip <heads|tails> <bet>';
        const choice = { heads: 'heads', h: 'heads', kopf: 'heads', tails: 'tails', t: 'tails', zahl: 'tails' }[args[0]?.toLowerCase()];
        if (!choice) return fail(message, `\`${help}\``);
        const bet = await placeBet(message, args[1], supabase, help);
        if (!bet) return;
        const result = randomInt(2) ? 'heads' : 'tails';
        const { type, text } = await settle(message, supabase, bet, result === choice ? bet * 2 : 0);
        return reply(message, type, '🪙 Coinflip', `It is **${result}**!\n${text}`);
    }),

    dice: game('Guess the number of the dice', ['wuerfel'], async (message, args, supabase) => {
        const help = '!dice <1-6> <bet>';
        if (!/^[1-6]$/.test(args[0] || '')) return fail(message, `\`${help}\``);
        const bet = await placeBet(message, args[1], supabase, help);
        if (!bet) return;
        const result = randomInt(1, 7);
        const { type, text } = await settle(message, supabase, bet, result === Number(args[0]) ? Math.floor(bet * 5.5) : 0);
        return reply(message, type, '🎲 Dice', `The dice shows **${result}**!\n${text}`);
    }),

    slots: game('Play the slot machine', ['slot'], async (message, args, supabase) => {
        const bet = await placeBet(message, args[0], supabase, '!slots <bet>');
        if (!bet) return;
        const reels = [0, 0, 0].map(() => SYMBOLS[randomInt(SYMBOLS.length)]);
        const factor = { 1: TRIPLE[reels[0]], 2: 0.5 }[new Set(reels).size] || 0;
        const { type, text } = await settle(message, supabase, bet, Math.floor(bet * factor));
        return reply(message, type, '🎰 Slots', `# ${reels.join(' ')}\n${text}`);
    }),

    roulette: game('Bet on a color, even/odd or a number', ['roul'], async (message, args, supabase) => {
        const help = '!roulette <red|black|even|odd|0-36> <bet>';
        const choice = args[0]?.toLowerCase() || '';
        const number = /^\d{1,2}$/.test(choice) && Number(choice) <= 36;
        if (!number && !Object.hasOwn(ROULETTE, choice)) return fail(message, `\`${help}\``);
        const bet = await placeBet(message, args[1], supabase, help);
        if (!bet) return;
        const result = randomInt(37);
        const won = number ? result === Number(choice) : ROULETTE[choice](result);
        const { type, text } = await settle(message, supabase, bet, won ? bet * (number ? 36 : 2) : 0);
        return reply(message, type, '🎡 Roulette', `${result ? (RED.has(result) ? '🔴' : '⚫') : '🟢'} **${result}**\n${text}`);
    }),

    blackjack: game('Play Blackjack against the bot', ['bj'], blackjack)
};

module.exports = { category: 'Casino', subCommands, points };
