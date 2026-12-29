const { saveRow } = require('../lib/db');
const { canManageRole } = require('../lib/permissions');
const { EmbedBuilder } = require('discord.js');

// ⭐ HELPER: Create embed (ENGLISH ONLY)
function createEmbed(message, type, title, description, fields = []) {
    const client = message.client;
    
    const colors = {
        success: 0x57F287,
        error: 0xED4245,
        info: 0x5865F2,
        warn: 0xFEE75C,
        leveling: 0x9B59B6,
        gold: 0xFFD700
    };
    
    const embed = new EmbedBuilder()
        .setColor(type === 'leveling' ? 0x9B59B6 : type === 'gold' ? 0xFFD700 : (colors[type] || 0x5865F2))
        .setAuthor({ name: client.user.username, iconURL: client.user.displayAvatarURL() })
        .setTitle(type === 'gold' ? `🏆 ${title}` : (type === 'success' ? `✅ ${title}` : type === 'error' ? `❌ ${title}` : `📊 ${title}`))
        .setDescription(description)
        .setFooter({ text: message.author.tag, iconURL: message.author.displayAvatarURL({ dynamic: true }) })
        .setTimestamp();
    
    if (fields.length > 0) {
        embed.addFields(fields);
    }
    
    return embed;
}

module.exports = {
    category: 'Leveling',
    subCommands: {
        
        // ========== LEVEL ==========
        level: {
            aliases: ['xp'],
            description: 'Show your level and XP',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const target = message.mentions.users.first() || message.author;
                
                const { data } = await supabase
                    .from('user_levels')
                    .select('*')
                    .eq('guild_id', message.guild.id)
                    .eq('user_id', target.id)
                    .maybeSingle();
                
                if (!data) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'info', 'No Level', `${target} has no level yet!`)] 
                    });
                }
                
                const { data: allUsers } = await supabase
                    .from('user_levels')
                    .select('user_id, total_xp')
                    .eq('guild_id', message.guild.id)
                    .order('total_xp', { ascending: false });
                
                const rank = allUsers?.findIndex(u => u.user_id === target.id) + 1 || 1;
                const nextLevelXp = data.level * 500;
                const progress = Math.min(Math.max(Math.floor((data.xp / nextLevelXp) * 20), 0), 20);
                const bar = '█'.repeat(progress) + '░'.repeat(20 - progress);
                
                const embed = new EmbedBuilder()
                    .setColor(0x9B59B6)
                    .setAuthor({ name: target.username, iconURL: target.displayAvatarURL() })
                    .setTitle(`📊 Level ${data.level}`)
                    .addFields([
                        { name: '🏆 Rank', value: `#${rank}`, inline: true },
                        { name: '📈 XP', value: `${data.xp}/${nextLevelXp}`, inline: true },
                        { name: '💰 Total XP', value: `${data.total_xp}`, inline: true }
                    ])
                    .setDescription(`\`${bar}\``)
                    .setFooter({ text: `${nextLevelXp - data.xp} XP until Level ${data.level + 1}`, iconURL: message.author.displayAvatarURL({ dynamic: true }) })
                    .setTimestamp();
                
                return message.reply({ embeds: [embed] });
            }
        },
        
        // ========== LEVELS ==========
        levels: {
            aliases: ['lvl'],
            description: 'Leveling overview',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const action = args[0]?.toLowerCase();
                
                if (['on', 'enable', 'off', 'disable', 'stackroles'].includes(action) && !message.member.permissions.has('Administrator')) {
                    return message.reply({ embeds: [createEmbed(message, 'error', 'No Permission', 'You need **Administrator**.')] });
                }
                if (action === 'stackroles') {
                    return module.exports.subCommands['levels-stackroles'].execute(message, args.slice(1), { supabase });
                }
                
                if (action === 'on' || action === 'enable') {
                    await saveRow(supabase, 'leveling_settings', ['guild_id'], {
                        guild_id: message.guild.id,
                        enabled: true
                    });
                    return message.reply({ 
                        embeds: [createEmbed(message, 'success', 'Leveling Activated', 'The level system is now active!')] 
                    });
                }
                
                if (action === 'off' || action === 'disable') {
                    await saveRow(supabase, 'leveling_settings', ['guild_id'], {
                        guild_id: message.guild.id,
                        enabled: false
                    });
                    return message.reply({ 
                        embeds: [createEmbed(message, 'success', 'Leveling Deactivated', 'The level system has been deactivated.')] 
                    });
                }
                
                const { data } = await supabase
                    .from('leveling_settings')
                    .select('*')
                    .eq('guild_id', message.guild.id)
                    .maybeSingle();
                
                const status = data?.enabled ? '🟢 Enabled' : '🔴 Disabled';
                const stack = data?.stack_roles ? '✅ Yes' : '❌ No';
                
                const embed = new EmbedBuilder()
                    .setColor(0x9B59B6)
                    .setAuthor({ name: message.client.user.username, iconURL: message.client.user.displayAvatarURL() })
                    .setTitle('📊 Leveling System')
                    .addFields([
                        { name: 'Status', value: status, inline: true },
                        { name: 'XP Rate', value: `${data?.rate_min || 15}-${data?.rate_max || 25} XP`, inline: true },
                        { name: 'Stack Roles', value: stack, inline: true }
                    ])
                    .setFooter({ text: '!help leveling for all commands', iconURL: message.author.displayAvatarURL({ dynamic: true }) })
                    .setTimestamp();
                
                return message.reply({ embeds: [embed] });
            }
        },
        
        // ========== LEVELS STACKROLES ==========
        'levels-stackroles': {
            aliases: ['stackroles'],
            permissions: 'Administrator',
            description: 'Toggle stack level roles',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const action = args[0]?.toLowerCase();
                const stack = action === 'on' || action === 'enable' || action === 'true';
                
                await saveRow(supabase, 'leveling_settings', ['guild_id'], {
                    guild_id: message.guild.id,
                    stack_roles: stack
                });
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Stack Roles', stack ? 'Level roles will now be stacked.' : 'Level roles will be replaced.')] 
                });
            }
        },
        
        // ========== LEVELS-ADD ==========
        'levels-add': {
            aliases: ['addlevelreward'],
            permissions: 'Administrator',
            description: 'Add level role reward',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const level = parseInt(args[0]);
                const role = message.mentions.roles.first();
                
                if (role && !canManageRole(message, role)) {
                    return message.reply({ embeds: [createEmbed(message, 'error', 'Not Allowed', 'This role is too high or managed.')] });
                }
                if (isNaN(level) || level < 1 || !role) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'error', 'Invalid Usage', '!levels-add <Level> @Role')] 
                    });
                }
                
                await saveRow(supabase, 'level_roles', ['guild_id', 'level'], {
                    guild_id: message.guild.id,
                    level: level,
                    role_id: role.id
                });
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Level Role Added', `Level ${level} → ${role}`)] 
                });
            }
        },
        
        // ========== LEVELS-REMOVE ==========
        'levels-remove': {
            aliases: ['removelevelreward'],
            permissions: 'Administrator',
            description: 'Remove level role reward',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const level = parseInt(args[0]);
                
                if (isNaN(level)) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'error', 'Invalid Usage', '!levels-remove <Level>')] 
                    });
                }
                
                await supabase.from('level_roles')
                    .delete()
                    .eq('guild_id', message.guild.id)
                    .eq('level', level);
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Level Role Removed', `Level ${level} removed.`)] 
                });
            }
        },
        
        // ========== LEVELS-ROLES ==========
        'levels-roles': {
            aliases: ['levelroles'],
            description: 'Show all level roles',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const { data } = await supabase
                    .from('level_roles')
                    .select('*')
                    .eq('guild_id', message.guild.id)
                    .order('level', { ascending: true });
                
                if (!data || data.length === 0) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'info', 'Level Roles', 'No level roles configured.')] 
                    });
                }
                
                const list = data.map(r => `Level ${r.level} → <@&${r.role_id}>`).join('\n');
                
                const embed = new EmbedBuilder()
                    .setColor(0x9B59B6)
                    .setAuthor({ name: message.client.user.username, iconURL: message.client.user.displayAvatarURL() })
                    .setTitle('🎭 Level Roles')
                    .setDescription(list)
                    .setFooter({ text: message.author.tag, iconURL: message.author.displayAvatarURL({ dynamic: true }) })
                    .setTimestamp();
                
                return message.reply({ embeds: [embed] });
            }
        },
        
        // ========== LEVELS-LEADERBOARD ==========
        'levels-leaderboard': {
            aliases: ['lb'],
            description: 'Show level leaderboard',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const { data } = await supabase
                    .from('user_levels')
                    .select('user_id, level, total_xp')
                    .eq('guild_id', message.guild.id)
                    .order('total_xp', { ascending: false })
                    .limit(10);
                
                if (!data || data.length === 0) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'info', 'Leaderboard', 'No one has collected XP yet!')] 
                    });
                }
                
                const leaderboard = data.map((u, i) => {
                    const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i+1}.`;
                    return `${medal} <@${u.user_id}> - Level ${u.level} (${u.total_xp} XP)`;
                }).join('\n');
                
                const embed = new EmbedBuilder()
                    .setColor(0xFFD700)
                    .setAuthor({ name: message.client.user.username, iconURL: message.client.user.displayAvatarURL() })
                    .setTitle('🏆 Level Leaderboard')
                    .setDescription(leaderboard)
                    .setFooter({ text: `Top 10 of ${data.length} users`, iconURL: message.author.displayAvatarURL({ dynamic: true }) })
                    .setTimestamp();
                
                return message.reply({ embeds: [embed] });
            }
        },
        
        // ========== LEVELS-SETRATE ==========
        'levels-setrate': {
            aliases: ['setxprate'],
            permissions: 'Administrator',
            description: 'Set XP rate',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const min = parseInt(args[0]);
                const max = parseInt(args[1]);
                
                if (isNaN(min) || isNaN(max) || min < 1 || max < min) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'error', 'Invalid Usage', '!levels-setrate <Min> <Max>\nExample: !levels-setrate 15 25')] 
                    });
                }
                
                await saveRow(supabase, 'leveling_settings', ['guild_id'], {
                    guild_id: message.guild.id,
                    rate_min: min,
                    rate_max: max
                });
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'XP Rate Set', `Min: ${min} XP, Max: ${max} XP`)] 
                });
            }
        },
        
        // ========== LEVELS-IGNORE ==========
        'levels-ignore': {
            aliases: ['ignorechannel'],
            permissions: 'Administrator',
            description: 'Ignore channel/role for XP',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const target = message.mentions.channels.first() || message.mentions.roles.first();
                
                if (!target) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'error', 'Invalid Usage', '!levels-ignore #channel / @Role')] 
                    });
                }
                
                const { data } = await supabase
                    .from('leveling_settings')
                    .select('ignored_channels, ignored_roles')
                    .eq('guild_id', message.guild.id)
                    .maybeSingle();
                
                let ignoredChannels = data?.ignored_channels || [];
                let ignoredRoles = data?.ignored_roles || [];
                
                if (message.mentions.channels.has(target.id)) {
                    if (!ignoredChannels.includes(target.id)) ignoredChannels.push(target.id);
                } else {
                    if (!ignoredRoles.includes(target.id)) ignoredRoles.push(target.id);
                }
                
                await saveRow(supabase, 'leveling_settings', ['guild_id'], {
                    guild_id: message.guild.id,
                    ignored_channels: ignoredChannels,
                    ignored_roles: ignoredRoles
                });
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Ignored', `${target} is now ignored.`)] 
                });
            }
        },
        
        // ========== LEVELS-LOCK ==========
        'levels-lock': {
            aliases: ['locklevel'],
            permissions: 'Administrator',
            description: 'Send level-ups in the channel where they happen',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                await saveRow(supabase, 'leveling_settings', ['guild_id'], {
                    guild_id: message.guild.id,
                    level_channel: null
                });
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Level Notifications', 'Will now be sent in the respective channel.')] 
                });
            }
        },
        
        // ========== LEVELS-UNLOCK ==========
        'levels-unlock': {
            aliases: ['unlocklevel'],
            permissions: 'Administrator',
            description: 'Set level-up channel',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const channel = message.mentions.channels.first() || message.channel;
                
                await saveRow(supabase, 'leveling_settings', ['guild_id'], {
                    guild_id: message.guild.id,
                    level_channel: channel.id
                });
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Level Channel', `Level ups will be sent in ${channel}.`)] 
                });
            }
        },
        
        // ========== SETXP ==========
        setxp: {
            aliases: ['addxp', 'givexp'],
            permissions: 'Administrator',
            description: 'Add XP to a user',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const target = message.mentions.users.first();
                const amount = parseInt(args[1]);
                
                if (!target || isNaN(amount) || amount < 1) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'error', 'Invalid Usage', '!setxp @User <XP>')] 
                    });
                }
                
                await addXp(message.guild.id, target.id, amount, supabase, message.client, { channel: message.channel, force: true });
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'XP Added', `${amount} XP for ${target}!`)] 
                });
            }
        },
        
        // ========== REMOVEXP ==========
        removexp: {
            aliases: ['takexp'],
            permissions: 'Administrator',
            description: 'Remove XP from a user',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const target = message.mentions.users.first();
                const amount = parseInt(args[1]);
                
                if (!target || isNaN(amount) || amount < 1) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'error', 'Invalid Usage', '!removexp @User <XP>')] 
                    });
                }
                
                const { data } = await supabase
                    .from('user_levels')
                    .select('xp, total_xp, level')
                    .eq('guild_id', message.guild.id)
                    .eq('user_id', target.id)
                    .maybeSingle();
                
                if (data) {
                    let newXp = data.xp - amount;
                    let newLevel = data.level;
                    while (newXp < 0 && newLevel > 1) {
                        newLevel--;
                        newXp += newLevel * 500;
                    }
                    newXp = Math.max(0, newXp);
                    const newTotal = Math.max(0, data.total_xp - amount);
                    
                    await supabase.from('user_levels')
                        .update({ xp: newXp, total_xp: newTotal, level: newLevel })
                        .eq('guild_id', message.guild.id)
                        .eq('user_id', target.id);
                }
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'XP Removed', `${amount} XP removed from ${target}.`)] 
                });
            }
        },
        
        // ========== SETLEVEL ==========
        setlevel: {
            aliases: ['setlvl'],
            permissions: 'Administrator',
            description: 'Set a user\'s level',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const target = message.mentions.users.first();
                const level = parseInt(args[1]);
                
                if (!target || isNaN(level) || level < 1) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'error', 'Invalid Usage', '!setlevel @User <Level>')] 
                    });
                }
                
                // Level n braucht n * 500 XP, also zusammen 500 * (1 + 2 + ... + (level - 1))
                const totalXp = 250 * level * (level - 1);
                
                await saveRow(supabase, 'user_levels', ['guild_id', 'user_id'], {
                    guild_id: message.guild.id,
                    user_id: target.id,
                    level: level,
                    xp: 0,
                    total_xp: totalXp
                });
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Level Set', `${target} is now level ${level}!`)] 
                });
            }
        },
        
        // ========== LEVELS-RESET ==========
        'levels-reset': {
            aliases: ['resetlevel', 'resetuser'],
            permissions: 'Administrator',
            description: 'Reset a user\'s level',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const target = message.mentions.users.first();
                
                if (!target) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'error', 'Invalid Usage', '!levels-reset @User')] 
                    });
                }
                
                await supabase.from('user_levels')
                    .delete()
                    .eq('guild_id', message.guild.id)
                    .eq('user_id', target.id);
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Level Reset', `${target} has been reset to level 1.`)] 
                });
            }
        },
        
        // ========== LEVELS-CLEANUP ==========
        'levels-cleanup': {
            aliases: ['cleanuplevels'],
            permissions: 'Administrator',
            description: 'Clean up abandoned users',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const { data } = await supabase
                    .from('user_levels')
                    .select('user_id')
                    .eq('guild_id', message.guild.id);
                
                let removed = 0;
                if (data) {
                    for (const u of data) {
                        const member = await message.guild.members.fetch(u.user_id).catch(() => null);
                        if (!member) {
                            await supabase.from('user_levels')
                                .delete()
                                .eq('guild_id', message.guild.id)
                                .eq('user_id', u.user_id);
                            removed++;
                        }
                    }
                }
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Cleanup', `${removed} abandoned users removed.`)] 
                });
            }
        },
        
        // ========== LEVELS-SYNC ==========
        'levels-sync': {
            aliases: ['synclevels'],
            permissions: 'Administrator',
            description: 'Synchronize level roles',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const { data } = await supabase
                    .from('user_levels')
                    .select('user_id, level')
                    .eq('guild_id', message.guild.id);
                
                let synced = 0;
                if (data) {
                    for (const u of data) {
                        const member = await message.guild.members.fetch(u.user_id).catch(() => null);
                        if (member) {
                            await syncLevelRoles(message.guild.id, member, u.level, supabase);
                            synced++;
                        }
                    }
                }
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Sync', `${synced} users synchronized.`)] 
                });
            }
        },
        
        // ========== LEVELS-UPDATE ==========
        'levels-update': {
            aliases: ['updatelevel'],
            permissions: 'Administrator',
            description: 'Update level roles for a user',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const target = message.mentions.members.first() || message.member;
                
                const { data } = await supabase
                    .from('user_levels')
                    .select('level')
                    .eq('guild_id', message.guild.id)
                    .eq('user_id', target.id)
                    .maybeSingle();
                
                if (data) {
                    await syncLevelRoles(message.guild.id, target, data.level, supabase);
                }
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Update', `Roles for ${target} updated.`)] 
                });
            }
        },
        
        // ========== LEVELS-MESSAGEMODE ==========
        'levels-messagemode': {
            aliases: ['messagemode'],
            permissions: 'Administrator',
            description: 'Set level-up message mode',
            category: 'Leveling',
            async execute(message, args, { supabase }) {
                const mode = args[0]?.toLowerCase();
                
                if (!['default', 'embed', 'silent'].includes(mode)) {
                    return message.reply({ 
                        embeds: [createEmbed(message, 'error', 'Invalid Mode', 'Modes: default, embed, silent')] 
                    });
                }
                
                await saveRow(supabase, 'leveling_settings', ['guild_id'], {
                    guild_id: message.guild.id,
                    message_mode: mode
                });
                
                return message.reply({ 
                    embeds: [createEmbed(message, 'success', 'Message Mode', `Mode: ${mode}`)] 
                });
            }
        }
    }
};

// ========== HELPER FUNCTIONS ==========

// channel: hier kommt die Level-up-Nachricht hin, wenn kein fester Channel eingestellt ist
// force: auch bei ausgeschaltetem Leveling (Admin-Befehl)
async function addXp(guildId, userId, xpToAdd, supabase, client, { channel: fallback = null, force = false } = {}) {
    const { data: settings } = await supabase
        .from('leveling_settings')
        .select('*')
        .eq('guild_id', guildId)
        .maybeSingle();
    
    if (settings && !settings.enabled && !force) return;
    
    const { data } = await supabase
        .from('user_levels')
        .select('*')
        .eq('guild_id', guildId)
        .eq('user_id', userId)
        .maybeSingle();
    
    let newXp = (data?.xp || 0) + xpToAdd;
    let newLevel = data?.level || 1;
    let newTotal = (data?.total_xp || 0) + xpToAdd;
    let leveledUp = false;
    
    while (newXp >= newLevel * 500) {
        newXp -= newLevel * 500;
        newLevel++;
        leveledUp = true;
    }
    
    await saveRow(supabase, 'user_levels', ['guild_id', 'user_id'], {
        guild_id: guildId,
        user_id: userId,
        xp: newXp,
        level: newLevel,
        total_xp: newTotal,
        last_message: new Date().toISOString()
    });
    
    if (leveledUp) {
        const guild = client.guilds.cache.get(guildId);
        if (guild) {
            const member = await guild.members.fetch(userId).catch(() => null);
            if (member) {
                await syncLevelRoles(guildId, member, newLevel, supabase);
                
                const channelId = settings?.level_channel;
                const channel = (channelId && guild.channels.cache.get(channelId)) || fallback;
                
                const message = `🎉 ${member.user.username} reached Level ${newLevel}!`;
                
                if (channel && settings?.message_mode !== 'silent') {
                    const payload = settings?.message_mode === 'embed'
                        ? { embeds: [new EmbedBuilder().setColor(0x9B59B6).setDescription(message)] }
                        : { content: message };
                    channel.send(payload).catch(() => {});
                }
            }
        }
    }
}

async function syncLevelRoles(guildId, member, level, supabase) {
    const { data: settings } = await supabase
        .from('leveling_settings')
        .select('stack_roles')
        .eq('guild_id', guildId)
        .maybeSingle();
    
    const { data: levelRoles } = await supabase
        .from('level_roles')
        .select('level, role_id')
        .eq('guild_id', guildId);
    if (!levelRoles?.length) return;
    
    // ohne Stapeln zählt nur das höchste erreichte Level
    const reached = levelRoles.filter(r => r.level <= level);
    const highest = Math.max(...reached.map(r => r.level));
    const wanted = new Set(reached.filter(r => settings?.stack_roles || r.level === highest).map(r => r.role_id));
    
    const has = id => member.roles.cache.has(id);
    const rolesToAdd = [...wanted].filter(id => !has(id));
    const rolesToRemove = [...new Set(levelRoles.map(r => r.role_id))].filter(id => !wanted.has(id) && has(id));
    
    if (rolesToAdd.length > 0) await member.roles.add(rolesToAdd).catch(() => {});
    if (rolesToRemove.length > 0) await member.roles.remove(rolesToRemove).catch(() => {});
}

// ========== MESSAGE HANDLER ==========
async function handleLevelingMessage(message, supabase) {
    if (message.author.bot || !message.guild) return;
    
    const { data: settings } = await supabase
        .from('leveling_settings')
        .select('*')
        .eq('guild_id', message.guild.id)
        .maybeSingle();
    
    if (!settings || !settings.enabled) return;
    
    if (settings.ignored_channels?.includes(message.channel.id)) return;
    if (message.member.roles.cache.some(r => settings.ignored_roles?.includes(r.id))) return;
    
    const { data: userData } = await supabase
        .from('user_levels')
        .select('last_message')
        .eq('guild_id', message.guild.id)
        .eq('user_id', message.author.id)
        .maybeSingle();
    
    if (userData?.last_message) {
        const lastTime = new Date(userData.last_message).getTime();
        if (Date.now() - lastTime < 60000) return;
    }
    
    const min = settings.rate_min ?? 15;
    const max = settings.rate_max ?? 25;
    const xpGained = Math.floor(Math.random() * (max - min + 1)) + min;
    await addXp(message.guild.id, message.author.id, xpGained, supabase, message.client, { channel: message.channel });
}

module.exports.addXp = addXp;
module.exports.handleLevelingMessage = handleLevelingMessage;
