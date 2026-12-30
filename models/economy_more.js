const { randomInt } = require('crypto');
const { ActionRowBuilder, StringSelectMenuBuilder, MessageFlags } = require('discord.js');
const { db, saveRow } = require('../lib/db');
const { canManageRole, isDangerousRole } = require('../lib/permissions');
const {
    format, money, card, reply, fail, change, pay, moveToBank, getAccount, startCooldown, command
} = require('../lib/economy');
const { logModAction, parseId } = require('./moderation');

const eco = (...args) => command('Economy', ...args);
const error = (message, body) => fail(message, body, '❌ Economy');
const MINUTE = 60;
const MAX_ITEMS = 25; // mehr passt nicht in ein Auswahlmenü

// "all", "half" oder eine Zahl; null = ungültig
function parseAmount(input, available) {
    const word = input?.toLowerCase();
    if (word === 'all') return available;
    if (word === 'half') return Math.floor(available / 2);
    return /^\d{1,9}$/.test(word || '') && Number(word) > 0 ? Number(word) : null;
}

// ===================== BANK =====================
const bank = (name, direction) => async (message, args, supabase) => {
    const account = await getAccount(supabase, message.guild.id, message.author.id);
    const available = Number((direction > 0 ? account?.coins : account?.bank) || 0);
    const amount = parseAmount(args[0], available);
    if (amount === null) return error(message, `\`!${name} <amount|half|all>\``);
    const place = direction > 0 ? 'in your wallet' : 'in the bank';
    if (!amount || await moveToBank(supabase, message.guild.id, message.author.id, amount * direction) === null) {
        return error(message, `You only have ${money(available)} ${place}.`);
    }
    return reply(message, 'win', '🏦 Bank', `${direction > 0 ? 'Deposited' : 'Withdrawn'}: ${money(amount)}` +
        (direction > 0 ? '\n-# Nobody can rob coins in the bank.' : ''));
};

// ===================== ANGELN & JAGEN =====================
// [Gewicht, Fund, von, bis]
const CATCHES = {
    fish: [[20, '👢 an old boot', 0, 0], [40, '🐟 a fish', 20, 60], [25, '🐠 a tropical fish', 60, 120],
        [12, '🦈 a shark', 150, 300], [3, '💎 a treasure chest', 500, 1000]],
    hunt: [[20, '💨 nothing, it escaped', 0, 0], [40, '🐇 a rabbit', 20, 60], [25, '🦌 a deer', 60, 120],
        [12, '🐻 a bear', 150, 300], [3, '🐉 a dragon', 500, 1000]]
};
function pick(list) {
    let roll = randomInt(list.reduce((sum, [weight]) => sum + weight, 0));
    return list.find(([weight]) => (roll -= weight) < 0);
}

const gather = (kind, title, verb) => async (message, args, supabase) => {
    const ready = await startCooldown(supabase, message, kind, 5 * MINUTE);
    if (ready) return reply(message, 'info', title, `Come back <t:${ready}:R>.`);
    const [, name, from, to] = pick(CATCHES[kind]);
    const value = to ? randomInt(from, to + 1) : 0;
    if (value) await change(supabase, message.guild.id, message.author.id, value);
    return reply(message, value ? 'win' : 'lose', title, `You ${verb} **${name}**${value ? ` and sold it for ${money(value)}` : ''}.`);
};

// ===================== KLAUEN =====================
const ROB_MINIMUM = 100;
async function rob(message, args, supabase) {
    const { guild, author } = message;
    const victim = message.mentions.users.first();
    if (!victim || victim.bot || victim.id === author.id) return error(message, '`!rob @User`');
    const [mine, theirs] = await Promise.all([author, victim].map(u => getAccount(supabase, guild.id, u.id)));
    if (Number(mine?.coins || 0) < ROB_MINIMUM) return error(message, `You need at least ${money(ROB_MINIMUM)} in your wallet in case you get caught.`);
    if (Number(theirs?.coins || 0) < ROB_MINIMUM) return error(message, `${victim} has less than ${money(ROB_MINIMUM)} in the wallet. Not worth it.`);

    const ready = await startCooldown(supabase, message, 'rob', 60 * MINUTE);
    if (ready) return reply(message, 'info', '🥷 Rob', `Lay low. You can rob again <t:${ready}:R>.`);
    const success = randomInt(100) < 45;
    // erwischt: Strafe geht an das Opfer
    const amount = success ? Math.floor(Number(theirs.coins) * randomInt(10, 31) / 100)
        : Math.max(50, Math.floor(Number(mine.coins) / 10));
    const [from, to] = success ? [victim, author] : [author, victim];
    if (await pay(supabase, guild.id, from.id, to.id, amount) === null) return reply(message, 'info', '🥷 Rob', 'The coins were gone before you got there.');
    return success ? reply(message, 'win', '🥷 Rob', `You stole ${money(amount)} from ${victim}!`)
        : reply(message, 'lose', '🚓 Caught', `You were caught and paid ${money(amount)} to ${victim}.`);
}

// ===================== SHOP =====================
const getShop = async (supabase, guild) =>
    (await db(supabase.from('economy_role_shop').select('*').eq('guild_id', guild.id).order('price', { ascending: true })))
        .filter(item => guild.roles.cache.has(item.role_id));

const buying = new Set(); // Doppelklick soll nicht zweimal abbuchen
async function purchase(supabase, member, item) {
    const role = member.guild.roles.cache.get(item?.role_id);
    if (!role) return { error: 'This item does not exist. See `!shop`' };
    if (!role.editable || isDangerousRole(role)) return { error: 'I cannot give out this role. Please tell an admin.' };
    const key = `${member.guild.id}:${member.id}`;
    if (buying.has(key)) return { error: 'One purchase at a time.' };
    buying.add(key);
    try {
        if (member.roles.cache.has(role.id)) return { error: 'You already own this role.' };
        const price = Number(item.price);
        if (await change(supabase, member.guild.id, member.id, -price) === null) {
            return { error: `You need ${money(price)} in your wallet. Coins in the bank must be withdrawn first.` };
        }
        try {
            await member.roles.add(role, 'Shop');
        } catch (failure) {
            console.error('Shop:', failure.message);
            await change(supabase, member.guild.id, member.id, price);
            return { error: 'I could not give you the role. You got your coins back.' };
        }
        return { text: `You bought ${role} for ${money(price)}.` };
    } finally {
        buying.delete(key);
    }
}

async function showShop(message, supabase) {
    const items = await getShop(supabase, message.guild);
    if (!items.length) return reply(message, 'info', '🛒 Shop', 'The shop is empty. Admins: `!shop add @Role <price>`');
    const body = `${items.map((item, i) => `\`${i + 1}.\` <@&${item.role_id}> • ${money(item.price)}`).join('\n')}\n-# Choose below or use \`!buy <number>\``;
    const menu = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('shop_buy').setPlaceholder('🛒 Buy a role')
        .addOptions(items.slice(0, MAX_ITEMS).map((item, i) => ({
            label: `${i + 1}. ${message.guild.roles.cache.get(item.role_id).name}`.slice(0, 100),
            description: `${format(item.price)} coins`, value: item.role_id
        }))));
    const sent = await reply(message, 'info', '🛒 Shop', body, menu);
    const collector = sent.createMessageComponentCollector({ time: 2 * 60 * 1000 });
    collector.on('end', () => { sent.edit(card('info', '🛒 Shop', body)).catch(() => {}); });
    collector.on('collect', async interaction => {
        try {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            // Preis kann sich seit dem Öffnen geändert haben
            const item = (await getShop(supabase, message.guild)).find(i => i.role_id === interaction.values[0]);
            const result = await purchase(supabase, interaction.member, item);
            await interaction.editReply({ content: result.text ? `✅ ${result.text}` : `❌ ${result.error}`, allowedMentions: { parse: [] } });
        } catch (failure) {
            console.error('Shop:', failure.message);
            await interaction.editReply('❌ Something went wrong.').catch(() => {});
        }
    });
}

async function shop(message, args, supabase) {
    const action = args[0]?.toLowerCase();
    if (!['add', 'remove'].includes(action)) return showShop(message, supabase);
    if (!message.member.permissions.has('Administrator')) return error(message, 'Only administrators can change the shop.');

    const roleId = args[1]?.match(/^(?:<@&)?(\d{17,20})>?$/)?.[1];
    if (action === 'remove') {
        const deleted = roleId ? await db(supabase.from('economy_role_shop').delete()
            .eq('guild_id', message.guild.id).eq('role_id', roleId).select()) : [];
        return deleted.length ? reply(message, 'win', '🛒 Shop', `<@&${roleId}> is no longer for sale.`) : error(message, 'Not in the shop. `!shop remove @Role`');
    }
    const role = message.guild.roles.cache.get(roleId);
    const price = parseAmount(args[2], 0);
    if (!role || !price) return error(message, '`!shop add @Role <price>`');
    if (!canManageRole(message, role)) return error(message, 'This role is managed or too high for me or you.');
    if (isDangerousRole(role)) return error(message, 'This role has moderator permissions and cannot be sold.');
    const items = await getShop(supabase, message.guild);
    if (items.length >= MAX_ITEMS && !items.some(i => i.role_id === role.id)) return error(message, `The shop is full (max. ${MAX_ITEMS} roles).`);
    await saveRow(supabase, 'economy_role_shop', ['guild_id', 'role_id'], { guild_id: message.guild.id, role_id: role.id, price });
    return reply(message, 'win', '🛒 Shop', `${role} costs ${money(price)} now.`);
}

async function buy(message, args, supabase) {
    const items = await getShop(supabase, message.guild);
    const roleId = args[0]?.match(/^(?:<@&)?(\d{17,20})>?$/)?.[1];
    const item = roleId ? items.find(i => i.role_id === roleId) : /^\d{1,2}$/.test(args[0] || '') ? items[Number(args[0]) - 1] : null;
    if (!args[0]) return error(message, '`!buy <number>` – see `!shop`');
    const result = await purchase(supabase, message.member, item);
    return result.text ? reply(message, 'win', '🛍️ Bought', result.text) : error(message, result.error);
}

// ===================== ADMIN =====================
async function getUser(message, arg) {
    const id = parseId(arg);
    const member = id && await message.guild.members.fetch(id).catch(() => null);
    return member && !member.user.bot ? member.user : null;
}

async function addCoins(message, args, supabase) {
    const user = await getUser(message, args[0]);
    const amount = parseAmount(args[1], 0);
    if (!user || !amount) return error(message, '`!addcoins @User <amount>`');
    await change(supabase, message.guild.id, user.id, amount);
    await logModAction(supabase, message, user.id, 'coins_add', String(amount));
    return reply(message, 'win', '🪙 Coins Added', `${user} received ${money(amount)}.`);
}

async function removeCoins(message, args, supabase) {
    const user = await getUser(message, args[0]);
    const account = user && await getAccount(supabase, message.guild.id, user.id);
    const coins = Number(account?.coins || 0);
    const saved = Number(account?.bank || 0);
    const wanted = parseAmount(args[1], coins + saved);
    if (!user || wanted === null) return error(message, '`!removecoins @User <amount|half|all>`');
    const amount = Math.min(wanted, coins + saved);
    if (!amount) return error(message, `${user} has no coins.`);
    // was in der Tasche fehlt, kommt aus der Bank
    if (amount > coins) await moveToBank(supabase, message.guild.id, user.id, coins - amount);
    if (await change(supabase, message.guild.id, user.id, -amount) === null) return error(message, 'The balance just changed. Please try again.');
    await logModAction(supabase, message, user.id, 'coins_remove', String(amount));
    return reply(message, 'win', '🪙 Coins Removed', `${money(amount)} taken from ${user}.`);
}

// ===================== COMMANDS =====================
const subCommands = {
    economy: eco('Show all economy and casino commands', ['eco', 'casino'], message => reply(message, 'info', '💰 Economy', [
        '**Earn:** `!daily` `!work` `!fish` `!hunt` `!rob @User`',
        '**Account:** `!balance` `!deposit` `!withdraw` `!pay @User <amount>` `!richest`',
        '**Shop:** `!shop` `!buy <number>`',
        '**Casino:** `!coinflip` `!dice` `!slots` `!roulette` `!blackjack`',
        '**Admins:** `!shop add @Role <price>` `!shop remove @Role` `!addcoins` `!removecoins`'
    ].join('\n'))),
    deposit: eco('Put coins into the bank, safe from robbers', ['dep'], bank('deposit', 1)),
    withdraw: eco('Take coins out of the bank', ['wd'], bank('withdraw', -1)),
    fish: eco('Go fishing every 5 minutes', ['fishing'], gather('fish', '🎣 Fishing', 'caught')),
    hunt: eco('Go hunting every 5 minutes', ['hunting'], gather('hunt', '🏹 Hunting', 'found')),
    rob: eco('Try to steal coins from someone', ['robbery'], rob),
    shop: eco('Buy roles with coins', ['store'], shop),
    buy: eco('Buy something from the shop', ['purchase'], buy),
    addcoins: eco('Give coins to a user', ['addmoney'], addCoins, 'Administrator'),
    removecoins: eco('Take coins from a user', ['removemoney', 'takecoins'], removeCoins, 'Administrator')
};

module.exports = { category: 'Economy', subCommands };
