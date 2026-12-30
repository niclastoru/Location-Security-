const UNITS = { m: 60000, h: 3600000, d: 86400000, w: 604800000 };

// "30m", "12h", "7d", "2w" -> Millisekunden, sonst null
function parseDuration(value, max = 365 * UNITS.d) {
    const match = /^(\d{1,5})(m|h|d|w)$/i.exec(value || '');
    const ms = match ? Number(match[1]) * UNITS[match[2].toLowerCase()] : 0;
    return ms > 0 && ms <= max ? ms : null;
}
function formatDuration(ms) {
    const unit = ['w', 'd', 'h', 'm'].find(u => ms % UNITS[u] === 0) || 'm';
    return `${Math.round(ms / UNITS[unit])}${unit}`;
}
module.exports = { parseDuration, formatDuration };
