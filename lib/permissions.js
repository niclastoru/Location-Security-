// Rolle muss unter der höchsten Rolle von Nutzer UND Bot liegen
const canManageRole = (message, role) =>
    role.editable && role.id !== message.guild.id &&
    (message.author.id === message.guild.ownerId || message.member.roles.highest.comparePositionTo(role) > 0);

// Nutzer muss höher stehen als das Ziel
const outranks = (message, target) =>
    message.author.id === message.guild.ownerId ||
    (target.id !== message.guild.ownerId &&
        message.member.roles.highest.comparePositionTo(target.roles.highest) > 0);

module.exports = { canManageRole, outranks };
