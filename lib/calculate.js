// Kleiner Taschenrechner ohne eval: + - * / % ^, Klammern und sqrt()
function calculate(input) {
    const tokens = input.toLowerCase().replace(/\s+/g, '').match(/\d+(?:\.\d+)?|\.\d+|sqrt|[-+*/%^()]|./g) || [];
    let at = 0;
    const take = token => tokens[at] === token && ++at > 0;
    const expect = token => { if (!take(token)) throw new Error(`Expected ${token}`); };

    function atom() {
        if (take('(')) { const value = sum(); expect(')'); return value; }
        if (take('sqrt')) { expect('('); const value = sum(); expect(')'); return Math.sqrt(value); }
        if (!/^[\d.]+$/.test(tokens[at] || '') || tokens[at] === '.') throw new Error('Expected a number');
        return Number(tokens[at++]);
    }
    // -2^2 = -4 und 2^3^2 = 2^(3^2), wie in der Mathematik üblich
    function unary() {
        if (take('-')) return -unary();
        if (take('+')) return unary();
        const base = atom();
        return take('^') ? base ** unary() : base;
    }
    function product() {
        let value = unary();
        for (;;) {
            if (take('*')) value *= unary();
            else if (take('/')) value /= unary();
            else if (take('%')) value %= unary();
            else return value;
        }
    }
    function sum() {
        let value = product();
        for (;;) {
            if (take('+')) value += product();
            else if (take('-')) value -= product();
            else return value;
        }
    }
    const result = sum();
    if (at !== tokens.length || !Number.isFinite(result)) throw new Error('Not a calculation');
    return result;
}

module.exports = { calculate };
