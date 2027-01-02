// Stimmen für !tts. Werden beim Bauen geladen (Dockerfile: node lib/voices.js), sonst beim Start im Hintergrund.
// Lizenzen: thorsten und kerstin CC0, libritts_r CC BY 4.0 (wird in !tts voices genannt).
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');

const DIR = path.join(__dirname, '..', 'voices');
// Ordner: [Version bei Hugging Face, Prüfsumme]. Fest eingetragen, damit niemand etwas anderes unterschieben kann.
const MODELS = {
    'de_DE-thorsten-medium': ['da8bed7888b27d17e1aa8fbd53e6703ab939583a', '1c305abe13dda2f50a9783da3e7645396833cdf2d09f24fa9a823c91293d65a6'],
    'de_DE-kerstin-low': ['7bc6590b34162daac7af36a49817c5ac9799eced', 'c68bd25ba1cf1a0e92844a72615a5739b94eb176220dd4b229e05a2187c65789'],
    'en_US-libritts_r-medium': ['fe872db7e697e9f2a45d09328953f1fd2a9df630', 'acd9425049d887a4d04681010c3b2ed143898b824e5bc1f2ef6ddaee4b11ad0e']
};
// Ausspracheregeln, für alle Stimmen gleich
const RULES = ['phontab', 'phonindex', 'phondata', 'phondata-manifest', 'intonations', 'de_dict', 'en_dict',
    'lang/gmw/de', 'lang/gmw/en', 'lang/gmw/en-US'];
const VOICES = {
    max: { label: 'Max', language: 'German', model: 'de_DE-thorsten-medium', speaker: 0 },
    lena: { label: 'Lena', language: 'German', model: 'de_DE-kerstin-low', speaker: 0 },
    jack: { label: 'Jack', language: 'English', model: 'en_US-libritts_r-medium', speaker: 5 },
    emma: { label: 'Emma', language: 'English', model: 'en_US-libritts_r-medium', speaker: 9 }
};

const installed = () => fs.existsSync(path.join(DIR, 'ready'));

async function load(model, file, target, checksum) {
    const url = `https://huggingface.co/csukuangfj/vits-piper-${model}/resolve/${MODELS[model][0]}/${file}`;
    for (let attempt = 1; ; attempt++) {
        try {
            const res = await fetch(url, { signal: AbortSignal.timeout(180000) });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = Buffer.from(await res.arrayBuffer());
            if (checksum && createHash('sha256').update(data).digest('hex') !== checksum) throw new Error('falsche Prüfsumme');
            fs.mkdirSync(path.dirname(target), { recursive: true });
            return fs.writeFileSync(target, data);
        } catch (error) {
            if (attempt === 3) throw new Error(`${file}: ${error.message}`);
        }
    }
}

async function install() {
    if (installed()) return;
    const [first] = Object.keys(MODELS);
    await Promise.all(RULES.map(file => load(first, `espeak-ng-data/${file}`, path.join(DIR, 'espeak-ng-data', file))));
    for (const [model, [, checksum]] of Object.entries(MODELS)) { // nacheinander, das spart Speicher
        await load(model, `${model}.onnx`, path.join(DIR, model, 'model.onnx'), checksum);
        await load(model, 'tokens.txt', path.join(DIR, model, 'tokens.txt'));
    }
    // Kerstin kennt das "ch" aus "ich" nur als ein Zeichen (ç), das Programm liefert c und Häkchen einzeln.
    // Ein einfaches c gibt es im Deutschen als Laut nicht, also darf es für ç stehen.
    const file = path.join(DIR, 'de_DE-kerstin-low', 'tokens.txt');
    const tokens = fs.readFileSync(file, 'utf8');
    const id = tokens.match(/^ç (\d+)$/m)?.[1];
    if (id) fs.writeFileSync(file, tokens.replace(/^c \d+$/m, `c ${id}`));
    fs.writeFileSync(path.join(DIR, 'ready'), '');
}

module.exports = { DIR, VOICES, installed, install };
if (require.main === module) install().then(() => console.log('Stimmen geladen'), error => console.error('Stimmen laden:', error.message));
