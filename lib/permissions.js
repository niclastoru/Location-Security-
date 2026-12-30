const { PermissionsBitField } = require('discord.js');

// Rolle muss unter der höchsten Rolle von Nutzer UND Bot liegen
const canManageRole = (message, role) =>
    role.editable && role.id !== message.guild.id &&
    (message.author.id === message.guild.ownerId || message.member.roles.highest.comparePositionTo(role) > 0);

// Nutzer muss höher stehen als das Ziel
const outranks = (message, target) =>
    message.author.id === message.guild.ownerId ||
    (target.id !== message.guild.ownerId &&
        message.member.roles.highest.comparePositionTo(target.roles.highest) > 0);

// Solche Rollen darf der Bot nie automatisch verteilen (Verifizierung, Shop)
const DANGEROUS = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageMessages', 'ManageWebhooks',
    'BanMembers', 'KickMembers', 'ModerateMembers', 'MentionEveryone'];
const isDangerousRole = role => role.permissions.any(DANGEROUS);

// Rechte, die der Bot weitergeben kann. Bei "Administrator" zählt Discord die übrigen Rechte nicht mit auf.
const grantable = me => (me.permissions.has('Administrator') ? PermissionsBitField.All : me.permissions.bitfield);

module.exports = { canManageRole, outranks, isDangerousRole, grantable };
