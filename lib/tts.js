// Text in gesprochenes MP3 umwandeln, kostenlos auf dem eigenen Server
const { fork, spawn } = require('child_process');
const path = require('path');

const IDLE = 60000, TIMEOUT = 45000;
let worker = null, timer = null, nextId = 0;
const waiting = new Map(); // id -> { resolve, reject }
let line = Promise.resolve(); // immer nur ein Text gleichzeitig

function stop(reason) {
    const old = worker;
    worker = null;
    clearTimeout(timer);
    old?.kill('SIGKILL');
    for (const { reject } of waiting.values()) reject(new Error(reason));
    waiting.clear();
}

function getWorker() {
    if (worker) return worker;
    const child = fork(path.join(__dirname, 'tts-worker.js'), { serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { PATH: process.env.PATH } });
    child.on('message', answer => {
        const job = waiting.get(answer.id);
        waiting.delete(answer.id);
        if (answer.error) job?.reject(new Error(answer.error));
        else job?.resolve(answer);
    });
    child.on('error', error => { if (worker === child) stop(error.message); });
    child.on('exit', () => { if (worker === child) stop('Sprachprozess beendet'); });
    return (worker = child);
}

const toMp3 = ({ samples, sampleRate }) => new Promise((resolve, reject) => {
    const ffmpeg = spawn(require('ffmpeg-static'), ['-loglevel', 'error', '-f', 'f32le', '-ar', String(sampleRate), '-ac', '1', '-i', 'pipe:0',
        '-af', 'loudnorm=I=-16:TP=-1.5', '-ar', '44100', '-b:a', '96k', '-f', 'mp3', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const parts = [];
    ffmpeg.stdout.on('data', part => parts.push(part));
    ffmpeg.on('error', reject);
    ffmpeg.on('close', code => (code ? reject(new Error(`ffmpeg ${code}`)) : resolve(Buffer.concat(parts))));
    ffmpeg.stdin.on('error', () => {});
    ffmpeg.stdin.end(samples);
});

// Ergebnis: { audio: MP3, seconds }
function speak(voice, text) {
    const run = async () => {
        clearTimeout(timer);
        const id = ++nextId;
        const limit = setTimeout(() => stop('Zu langsam'), TIMEOUT);
        try {
            const sound = await new Promise((resolve, reject) => {
                waiting.set(id, { resolve, reject });
                getWorker().send({ id, voice, text });
            });
            return { audio: await toMp3(sound), seconds: Math.ceil(sound.samples.length / 4 / sound.sampleRate) };
        } finally {
            clearTimeout(limit);
            clearTimeout(timer);
            timer = setTimeout(() => stop('Pause'), IDLE);
            timer.unref();
        }
    };
    const result = line.then(run);
    line = result.catch(() => {});
    return result;
}

module.exports = { speak };
