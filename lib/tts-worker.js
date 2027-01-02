// Eigener Prozess für !tts: Sprechen braucht kurz viel Rechenzeit und rund 200 MB Speicher.
// So hängt der Bot nie, und der Speicher ist danach wieder frei.
const path = require('path');
const { OfflineTts } = require('sherpa-onnx-node');
const { DIR, VOICES } = require('./voices');

let loaded = {};
process.on('message', ({ id, voice, text }) => {
    try {
        const { model, speaker } = VOICES[voice];
        if (loaded.model !== model) {
            loaded = { model, tts: new OfflineTts({
                model: { vits: { model: path.join(DIR, model, 'model.onnx'), tokens: path.join(DIR, model, 'tokens.txt'), dataDir: path.join(DIR, 'espeak-ng-data') }, numThreads: 1, provider: 'cpu' },
                maxNumSentences: 1
            }) };
        }
        const { samples, sampleRate } = loaded.tts.generate({ text, sid: speaker, speed: 1, enableExternalBuffer: false });
        process.send({ id, sampleRate, samples: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength) });
    } catch (error) {
        process.send({ id, error: error.message });
    }
});
process.on('disconnect', () => process.exit());
