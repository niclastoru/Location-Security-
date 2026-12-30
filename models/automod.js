// AutoMod (Einladungen, Links, Großschrift, Emojis) und Strafen nach Verwarnungen
const { Events } = require('discord.js');
const { getConfig, change } = require('../lib/mod-config');
const { addWarn, describeStep } = require('../lib/warns');
const { parseDuration } = require('../lib/duration');
const { reply, usage, logModAction } = require('./moderation');

// ===================== PRÜFEN =====================
const INVITE = /(?:discord\.gg|discord(?:app)?\.com\/invite)\/([\w-]{2,64})/gi;
const LINK = /(?:https?:\/\/|\bwww\.)([^\s/<>?#)\]]+)/gi;
const EMOJI = /<a?:\w+:\d+>|\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0F|\u200D\p{Extended_Pictographic})*/gu;

const invites = new Map(); // Code -> { guildId, until }
async function isForeign(client, guild, code) {
    if (guild.vanityURLCode?.toLowerCase() === code.toLowerCase()) return false;
    let known = invites.get(code);
    if (!known || known.until < Date.now()) {
        const invite = await client.fetchInvite(code).catch(() => null);
        known = { guildId: invite?.guild?.id, until: Date.now() + 10 * 60000 };
        if (invites.size > 1000) invites.clear();
        invites.set(code, known);
    }
    return known.guildId !== guild.id;
}

const isAllowed = (host, allow) => {
    const name = host.toLowerCase().split('@').at(-1).split(':')[0].replace(/^www\.|\.$/g, '');
    return allow.some(domain => name === domain || name.endsWith(`.${domain}`));
};

async function findViolation(message, { invites: inv, links, caps, emojis }) {
    const text = message.content;
    const codes = [...text.matchAll(INVITE)].map(m => m[1]);
    if (inv.on) for (const code of codes.slice(0, 5)) if (await isForeign(message.client, message.guild, code)) return 'invites to other servers';
    if (links.on) {
        // um eigene Einladungen kümmert sich "invites"
        const hosts = [...text.replace(inv.on ? INVITE : /$^/, '').matchAll(LINK)].map(m => m[1]).filter(h => h.includes('.'));
        if (hosts.some(host => !isAllowed(host, links.allow))) return 'links';
    }
    if (emojis.on && (text.match(EMOJI) || []).length > emojis.limit) return 'too many emojis';
    if (caps.on) {
        const letters = text.replace(/<[^>]+>|https?:\S+/g, '').match(/\p{L}/gu) || [];
        const upper = letters.filter(l => l !== l.toLowerCase());
        if (letters.length >= 12 && upper.length * 100 >= letters.length * caps.percent) return 'too many capital letters';
    }
    return null;
}

const noticed = new Map(); // Hinweis höchstens alle 5 Sekunden pro Nutzer
// true = Nachricht wurde gelöscht
async function checkMessage(message, supabase) {
    if (!message.guild || !message.member || message.author.bot || !message.content) return false;
    const config = await getConfig(supabase, message.guild.id);
    if (!Object.values(config.modules).some(m => m.on)) return false;
    const { member, channel } = message;
    if (member.permissions.has('ManageMessages')) return false;
    if (config.automodIgnore.some(id => id === channel.id || id === channel.parentId || member.roles.cache.has(id))) return false;
    const reason = await findViolation(message, config.modules);
    if (!reason) return false;

    await message.delete().catch(error => console.error('AutoMod:', error.message));
    const key = `${message.guild.id}:${member.id}`;
    const now = Date.now();
    const quiet = noticed.get(key) > now;
    if (noticed.size > 5000) noticed.clear();
    noticed.set(key, now + 5000);
    // mehrere Nachrichten kurz hintereinander zählen als ein Verstoß
    let extra = '';
    if (config.automodAction === 'warn' && !quiet) {
        const { user } = message.client;
        const log = (action, why) => logModAction(supabase, { guild: message.guild, author: user }, member.id, action, why, { target_tag: member.user.tag });
        const { total, result } = await addWarn(supabase, { guild: message.guild, member, by: user, reason: `AutoMod: ${reason}`, log });
        extra = ` • Warning **${total}**${result ? `\n${result}` : ''}`;
    }
    if (!quiet) {
        const info = await channel.send({ content: `${member}, **${reason}** are not allowed here.${extra}`, allowedMentions: { users: [member.id] } }).catch(() => null);
        if (info) setTimeout(() => info.delete().catch(() => {}), 6000);
    }
    await message.guild.channels.cache.get(config.automodLog)?.send({
        content: `🧹 **AutoMod** • ${member} (\`${member.id}\`) in ${channel}: ${reason}${extra}\n> ${message.content.slice(0, 1000).replace(/\n/g, '\n> ')}`,
        allowedMentions: { parse: [] }
    }).catch(() => {});
    return true;
}

function init(client, supabase) {
    // Sonst könnte man den Link nachträglich hineinschreiben
    client.on(Events.MessageUpdate, (before, after) => {
        if (after.partial || before.content === after.content) return;
        checkMessage(after, supabase).catch(error => console.error('AutoMod:', error.message));
    });
}

// ===================== BEFEHLE =====================
const ON_OFF = new Map([['on', true], ['off', false]]);
const TEXT = {
    invites: () => 'invites to other servers', links: m => `all links except: ${m.allow.join(', ') || 'none'}`,
    caps: m => `messages with ${m.percent}% or more capital letters`, emojis: m => `more than ${m.limit} emojis`
};
const NUMBERS = { caps: ['percent', 30, 100], emojis: ['limit', 1, 100] };
const describe = (name, m) => `${m.on ? '🟢' : '🔴'} **${name}** – ${TEXT[name](m)}`;
const HELP = [
    '`!automod <invites|links|caps|emojis> on|off`',
    '`!automod caps on 80` • `!automod emojis on 10` – change the limit',
    '`!automod allow youtube.com` – allow a website (again = remove)',
    '`!automod action delete|warn` – warn also counts for `!warnpunish`',
    '`!automod ignore #channel/@Role` (again = remove) • `!automod log #channel`'
].join('\n');

async function automod(message, args, { supabase }) {
    const [name, value, number] = args.map(a => a.toLowerCase());
    const save = edit => change(message, supabase, reply, 'AutoMod Saved', edit);
    if (!name) {
        const config = await getConfig(supabase, message.guild.id);
        return reply(message, 'info', 'AutoMod', [
            ...Object.keys(TEXT).map(key => describe(key, config.modules[key])), '',
            `Action: **${config.automodAction}** • Log: ${config.automodLog ? `<#${config.automodLog}>` : 'not set'}`,
            `Ignored: ${config.automodIgnore.map(id => (message.guild.roles.cache.has(id) ? `<@&${id}>` : `<#${id}>`)).join(' ') || 'none'}`,
            '-# Members who can manage messages are always ignored.', '', HELP
        ].join('\n'));
    }
    if (Object.hasOwn(TEXT, name)) {
        if (!ON_OFF.has(value)) return usage(message, `!automod ${name} on|off`);
        const [field, min, max] = NUMBERS[name] || [];
        if (number && (!field || !/^\d{1,3}$/.test(number) || number < min || number > max)) return usage(message, field ? `!automod ${name} on <${min}-${max}>` : `!automod ${name} on|off`);
        return save(config => {
            Object.assign(config.modules[name], { on: ON_OFF.get(value) }, number ? { [field]: Number(number) } : {});
            return describe(name, config.modules[name]);
        });
    }
    if (name === 'allow') {
        const domain = value?.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
        if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain || '')) return usage(message, '!automod allow youtube.com');
        return save(config => {
            const { links } = config.modules;
            links.allow = links.allow.includes(domain) ? links.allow.filter(d => d !== domain) : [...links.allow, domain].slice(-50);
            return `Allowed websites: ${links.allow.join(', ') || 'none'}`;
        });
    }
    if (name === 'action' && ['delete', 'warn'].includes(value)) return save(config => { config.automodAction = value; return `Action: **${value}**`; });
    if (name === 'ignore') {
        const target = message.mentions.channels.first() || message.mentions.roles.first();
        if (!target) return usage(message, '!automod ignore #channel/@Role');
        return save(config => {
            const known = config.automodIgnore.includes(target.id);
            config.automodIgnore = known ? config.automodIgnore.filter(id => id !== target.id) : [...config.automodIgnore, target.id];
            return `${target} is ${known ? 'checked again' : 'ignored now'}.`;
        });
    }
    if (name === 'log') {
        const channel = message.mentions.channels.first();
        if (!channel?.isTextBased()) return usage(message, '!automod log #channel');
        return save(config => { config.automodLog = channel.id; return `Log channel: ${channel}`; });
    }
    return reply(message, 'info', 'AutoMod', HELP);
}

const MAX_TIMEOUT = 28 * 864e5;
async function warnpunish(message, args, { supabase }) {
    const [first, second, third] = args.map(a => a.toLowerCase());
    const help = '!warnpunish <warnings> <timeout|kick|ban> [duration]  e.g. !warnpunish 3 timeout 1h';
    if (!first) {
        const { warnSteps } = await getConfig(supabase, message.guild.id);
        return reply(message, 'info', 'Punishments for Warnings', `${warnSteps.map(describeStep).join('\n') || 'Nothing set yet.'}\n\n\`${help}\`\n\`!warnpunish remove <warnings>\``);
    }
    const count = Number(first === 'remove' ? second : first);
    if (!Number.isInteger(count) || count < 1 || count > 50) return usage(message, help);
    if (first === 'remove') {
        return change(message, supabase, reply, 'Saved', config => {
            config.warnSteps = config.warnSteps.filter(s => s.count !== count);
            return config.warnSteps.map(describeStep).join('\n') || 'No punishments left.';
        });
    }
    const ms = third ? parseDuration(third, second === 'timeout' ? MAX_TIMEOUT : undefined) : null;
    if (!['timeout', 'kick', 'ban'].includes(second) || (third && !ms) || (second === 'timeout' && !ms)) return usage(message, help);
    return change(message, supabase, reply, 'Saved', config => {
        config.warnSteps = [...config.warnSteps.filter(s => s.count !== count), { count, action: second, ms: second === 'kick' ? null : ms }]
            .sort((a, b) => a.count - b.count).slice(0, 15);
        return config.warnSteps.map(describeStep).join('\n');
    });
}

const admin = (description, aliases, execute) => ({ description, aliases, category: 'Moderation', permissions: 'Administrator', execute });
const subCommands = {
    automod: admin('Delete invites, links, caps and emoji spam automatically', ['am'], automod),
    warnpunish: admin('Automatic punishments after some warnings', ['warnaction', 'strikes'], warnpunish)
};

module.exports = { category: 'Moderation', subCommands, init, checkMessage };
