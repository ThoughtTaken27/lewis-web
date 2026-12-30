import { measure, compare } from './quality.js';

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search), auto = query.has('auto'), post = query.get('post');
const phone = /iPhone|iPad|iPod/.test(navigator.userAgent);
const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const RATE = 24000, LISTEN = 1.3, VERSION = 1;
const ENGINES = [
  { id: 'gpu-full', model: 'fp32', device: 'webgpu', name: 'graphics chip, full quality' },
  { id: 'gpu-half', model: 'fp16', device: 'webgpu', name: 'graphics chip, lighter' },
  { id: 'cpu', model: 'q8', device: 'wasm', name: 'main processor' },
  { id: 'cpu-one', model: 'q8', device: 'wasm', threads: 1, name: 'main processor, one core' },
];

// Everything is written down as it happens. If Safari closes the page, the next launch knows exactly where.
const book = (() => { try { const b = JSON.parse(localStorage.lewis); if (b.version === VERSION) return b; } catch {} return { version: VERSION, runs: [] }; })();
const save = () => { try { localStorage.lewis = JSON.stringify(book); } catch {} };
const report = event => { if (post) fetch(post, { method: 'POST', body: JSON.stringify({ event, ...facts(), book }) }).catch(() => {}); };
const facts = () => ({
  agent: navigator.userAgent, installed, isolated: self.crossOriginIsolated, gpu: !!navigator.gpu,
  jspi: typeof WebAssembly === 'object' && 'Suspending' in WebAssembly, cores: navigator.hardwareConcurrency,
});

let worker, waiting = new Map(), nextId = 1, ready, run, data, clip, wake;

// MARK: Talking to the worker

function fail(message) { ready?.reject(new Error(message)); for (const w of waiting.values()) w.reject(new Error(message)); waiting.clear(); }

function hire() {
  worker?.terminate(); fail('Replaced');
  worker = new Worker('worker.js', { type: 'module' });
  worker.onerror = e => fail(e.message || 'The voice worker could not start');
  worker.onmessage = ({ data: m }) => {
    if (m.type === 'download') { const mb = n => Math.round(n / 1e6); set('download', m.done === m.total ? mb(m.total) + ' MB saved' : mb(m.done) + ' of ' + mb(m.total) + ' MB', m.done === m.total ? 'done' : 'busy', m.done / m.total); }
    else if (m.type === 'stage') stage(m.stage);
    else if (m.type === 'ready') ready.resolve(m);
    else if (m.type === 'lost') { run.lost = m.message; save(); fail('The graphics chip dropped the voice: ' + m.message); }
    else if (m.type === 'audio') { waiting.get(m.id)?.resolve(m); waiting.delete(m.id); }
    else if (m.type === 'error') { if (m.id) { waiting.get(m.id)?.reject(new Error(m.message)); waiting.delete(m.id); } else ready.reject(new Error(m.message)); }
  };
}

function limit(promise, seconds, what) {
  let t;
  return Promise.race([promise, new Promise((_, no) => { t = setTimeout(() => no(new Error(what + ' took more than ' + seconds + ' seconds')), seconds * 1000); })]).finally(() => clearTimeout(t));
}

function speak(line, speed, seconds = 90) {
  const id = nextId++, row = Math.min(line.n, 509) * 256;
  const answer = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
  worker.postMessage({ type: 'speak', id, tokens: line.tokens, style: data.voice.slice(row, row + 256), speed });
  return limit(answer, seconds, 'A sentence').finally(() => waiting.delete(id));
}

// MARK: The test

function stage(s) { if (run) { run.stage = s; run.at = Date.now(); save(); report('stage'); } }
function set(row, text, state, part) {
  const el = $('row-' + row);
  el.dataset.state = state; el.querySelector('.value').textContent = text;
  el.style.setProperty('--part', part ?? (state === 'done' ? 1 : 0));
}

// Every line comes wrapped in dead air. Keep the voice and a breath either side.
function trim(x) {
  let a = 0, b = x.length - 1;
  while (a < b && Math.abs(x[a]) <= 0.005) a++;
  while (b > a && Math.abs(x[b]) <= 0.005) b--;
  const y = x.slice(Math.max(0, a - 1200), Math.min(x.length, b + 1200)), fade = Math.min(240, y.length >> 1);
  for (let i = 0; i < fade; i++) { y[i] *= i / fade; y[y.length - 1 - i] *= i / fade; }
  return y;
}

function wav(pieces, samples) {
  const out = new DataView(new ArrayBuffer(44 + samples * 2)), text = (at, s) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); out.setUint32(4, 36 + samples * 2, true); text(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, RATE, true); out.setUint32(28, RATE * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); text(36, 'data'); out.setUint32(40, samples * 2, true);
  const pcm = new Int16Array(out.buffer, 44);
  for (const { at, audio } of pieces) for (let i = 0; i < audio.length; i++) pcm[at + i] = Math.max(-1, Math.min(1, audio[i])) * 32767;
  return new Blob([out.buffer], { type: 'audio/wav' });
}

async function tryEngine(engine) {
  run = { engine: engine.id, state: 'running', stage: 'start', at: Date.now() };
  book.runs.push(run); save();
  for (const r of ['download', 'load', 'sound', 'speed', 'steady']) set(r, '', 'idle');
  $('engine').textContent = 'Using the ' + engine.name + '.';
  hire();
  ready = Promise.withResolvers();
  worker.postMessage({ type: 'load', engine, model: data.manifest.models[engine.model], threads: engine.threads });
  set('download', 'Starting', 'busy');
  const loading = setInterval(() => { if (run.stage === 'load') { set('download', 'Saved', 'done'); set('load', 'Working', 'busy'); } }, 200);
  try { Object.assign(run, { ready: await ready.promise }); } finally { clearInterval(loading); }
  set('download', 'Saved', 'done');
  set('load', run.ready.took.toFixed(1) + ' s', 'done');

  stage('first line');
  set('sound', 'Listening', 'busy');
  const first = await speak(data.lines[0], 1, 150);
  run.first = +first.took.toFixed(2);
  stage('sound check');
  run.checks = {};
  let made = 0, spent = 0;
  for (const speed of [1, LISTEN]) for (let k = 0; k < 4; k++) {
    const a = await speak(data.lines[k], speed);
    const check = run.checks[k + '@' + speed] = compare(measure(a.audio), data.refs[k + '@' + speed]);
    if (speed === LISTEN) { made += a.audio.length / RATE; spent += a.took; }
    if (!check.ok) throw new Error('It ran, but the voice came out wrong (' + JSON.stringify(check) + ')');
  }
  set('sound', 'Matches the original', 'done');
  run.times = +(made / spent).toFixed(2);
  set('speed', run.times.toFixed(1) + '× faster than you listen', 'done');

  stage('steady');
  const pieces = [], starts = [], pace = [], began = performance.now();
  let at = 0;
  for (const [i, line] of data.lines.entries()) {
    const a = await speak(line, LISTEN), audio = trim(a.audio);
    pieces.push({ at, audio }); starts.push(at / RATE);
    pace.push(a.audio.length / RATE / a.took);
    at += audio.length + Math.round((line.end ? 0.7 : 0.36) / LISTEN * RATE);
    run.heap = a.heap;
    set('steady', clock(at / RATE) + ' made', 'busy', (i + 1) / data.lines.length);
    if ((performance.now() - began) / 1000 > 240) break;
  }
  const third = Math.ceil(pace.length / 3), mean = l => +(l.reduce((s, v) => s + v, 0) / l.length).toFixed(2);
  run.steady = { seconds: +(at / RATE).toFixed(1), took: +((performance.now() - began) / 1000).toFixed(1), early: mean(pace.slice(0, third)), late: mean(pace.slice(-third)) };
  set('steady', clock(at / RATE) + ' made in ' + clock(run.steady.took), 'done');
  clip = { url: URL.createObjectURL(wav(pieces, at)), starts, length: at / RATE };
  run.state = 'passed'; stage('done');
}

const clock = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

async function start() {
  $('start').hidden = true; $('checks').hidden = false; $('problem').hidden = true;
  keepAwake();
  try { await navigator.storage?.persist?.(); } catch {}
  try { data ??= await fetchAll(); } catch (e) { return stuck('Couldn’t reach the test files. Check your connection, then try again.', e); }
  const wanted = query.get('engines')?.split(',');
  // A way that crashed or failed is not tried twice. One you walked away from is.
  const spent = new Set(wanted ? [] : book.runs.filter(r => r.state === 'crashed' || r.state === 'failed').map(r => r.engine));
  const list = ENGINES.filter(e => (!wanted || wanted.includes(e.id)) && !spent.has(e.id));
  for (const engine of list) {
    try { await tryEngine(engine); report('passed'); if (!wanted) return finish(); }
    catch (e) {
      Object.assign(run, { state: 'failed', error: String(e.message || e) }); save(); report('failed');
      worker?.terminate();
      note('The ' + engine.name + ' didn’t work: ' + run.error);
    }
  }
  report('finished');
  if (run?.state === 'passed') finish();
  else stuck('None of the ways to run Lewis worked on this phone. Copy the results below and send them to me.');
}

async function fetchAll() {
  const json = f => fetch('m/' + f).then(r => { if (!r.ok) throw new Error(f + ' ' + r.status); return r.json(); });
  const [manifest, lines, refs, voice] = await Promise.all([json('manifest.json'), json('passage.json'), json('refs.json'), fetch('m/voice.bin').then(r => r.arrayBuffer())]);
  return { manifest, lines, refs, voice: new Float32Array(voice) };
}

function note(text) { const p = document.createElement('p'); p.textContent = text; $('notes').append(p); }
function stuck(text, e) { $('problem').textContent = text + (e ? ' (' + e.message + ')' : ''); $('problem').hidden = false; $('start').textContent = 'Try again'; $('start').hidden = false; $('results').hidden = false; }
async function keepAwake() { try { wake = await navigator.wakeLock.request('screen'); } catch {} }

function finish() {
  const t = run.times;
  $('verdict').textContent = t >= 3 ? 'Lewis runs on this phone, ' + t.toFixed(1) + '× faster than you listen.' : t >= 1.4 ? 'Lewis runs on this phone, but only ' + t.toFixed(1) + '× faster than you listen.' : 'Lewis runs on this phone, but too slowly to keep up (' + t.toFixed(1) + '×).';
  $('verdict').hidden = false;
  $('passage').replaceChildren(...clip.starts.map((_, i) => { const s = document.createElement('span'); s.textContent = data.lines[i].text + ' '; if (data.lines[i].end) s.className = 'end'; return s; }));
  player.src = clip.url; player.loop = true;
  $('listen').hidden = $('results').hidden = false;
  showLock();
  wake?.release?.();
}

// MARK: Lock screen

const player = $('player');
let away;
try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}

$('play').onclick = async () => {
  if (!player.paused) return player.pause();
  try { await player.play(); } catch (e) { return stuck('The phone refused to play the audio.', e); }
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: 'The Red-Headed League', artist: 'Read by Lewis', artwork: [{ src: 'icon.png', sizes: '1024x1024', type: 'image/png' }] });
    const on = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch {} };
    on('play', () => player.play()); on('pause', () => player.pause());
    on('seekbackward', () => { player.currentTime = Math.max(0, player.currentTime - 15); });
    on('seekforward', () => { player.currentTime = Math.min(clip.length, player.currentTime + 15); });
  }
};
player.onplay = player.onpause = () => { $('play').textContent = player.paused ? 'Play' : 'Pause'; if (away) away.events.push([since(), player.paused ? 'paused' : 'playing']); };
let lit;
player.ontimeupdate = () => {
  let i = clip.starts.findLastIndex(s => s <= player.currentTime);
  if (i === lit) return;
  $('passage').children[lit]?.classList.remove('now');
  const el = $('passage').children[lit = i]; el?.classList.add('now');
  if (el && !document.hidden) $('passage').scrollTo({ top: el.offsetTop - $('passage').clientHeight * 0.3, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
};

const since = () => +((Date.now() - away.left) / 1000).toFixed(1);

document.addEventListener('visibilitychange', () => {
  if (run?.state === 'running') { run.hidden = document.hidden; save(); }
  if (!document.hidden && run?.state === 'running') keepAwake();
  if (document.hidden) { if (clip && !player.paused) leave(); } else if (away) back();
});

function leave() {
  away = { left: Date.now(), from: player.currentTime, ticks: 0, events: [], lines: [] };
  const mine = away;
  mine.timer = setInterval(() => { mine.ticks++; }, 1000);
  // Half a minute of plain playback first, then ask Lewis to make new speech with the screen off.
  mine.later = setTimeout(async () => {
    for (let i = 0; away === mine; i = (i + 1) % data.lines.length) {
      try { const a = await speak(data.lines[i], LISTEN, 60); if (away === mine) mine.lines.push([since(), +(a.audio.length / RATE / a.took).toFixed(2)]); }
      catch (e) { mine.error = [since(), String(e.message || e)]; break; }
    }
  }, 30000);
}

function back() {
  const a = away, wall = (Date.now() - a.left) / 1000;
  away = null; clearInterval(a.timer); clearTimeout(a.later);
  let moved = player.currentTime - a.from;
  while (moved < wall - clip.length / 2) moved += clip.length;
  const lock = { wall: +wall.toFixed(1), played: +moved.toFixed(1), ticks: a.ticks, paused: player.paused, lines: a.lines, error: a.error, events: a.events };
  if (wall < 5) return;
  lock.enough = wall >= 60;
  lock.playback = !player.paused && moved > wall * 0.95 - 3;
  lock.making = a.lines.length >= 2 && !a.error;
  (run.locks ??= []).push(lock); save(); report('lock'); showLock();
}

function showLock() {
  const l = run.locks?.at(-1);
  if (!l) return;
  $('lock').hidden = false;
  $('lock-play').textContent = l.playback ? 'Kept playing for ' + Math.round(l.wall) + ' s while you were away.' : 'Playback stopped while you were away (' + Math.round(l.played) + ' of ' + Math.round(l.wall) + ' s).';
  const speed = l.lines.reduce((s, x) => s + x[1], 0) / (l.lines.length || 1);
  $('lock-make').textContent = !l.enough ? 'It needs a full minute. Press Play and lock it again.' : l.making ? 'Lewis kept making new speech too: ' + l.lines.length + ' sentences at ' + speed.toFixed(1) + '×.' : 'Lewis could not make new speech while locked' + (l.error ? ' (' + l.error[1] + ').' : '.');
}

// MARK: Results

const summary = () => JSON.stringify({ ...facts(), ...book }, null, 1);
$('copy').onclick = async () => {
  const text = summary();
  try { await navigator.clipboard.writeText(text); } catch { const t = $('raw'); t.hidden = false; t.value = text; t.select(); document.execCommand('copy'); }
  $('copy').textContent = 'Copied. Paste it into the chat';
  setTimeout(() => { $('copy').textContent = 'Copy results'; }, 4000);
};
$('again').onclick = () => { localStorage.removeItem('lewis'); location.reload(); };
window.lewis = { book, facts, summary, start, speak: (i, s) => speak(data.lines[i], s), get run() { return run; }, get clip() { return clip; } };

// MARK: Launch

async function launch() {
  if ('serviceWorker' in navigator && !query.has('nosw')) {
    try {
      await navigator.serviceWorker.register('sw.js');
      await limit(navigator.serviceWorker.ready, 20, 'Setup');
      // One reload lets the page use more than one processor core.
      if (!self.crossOriginIsolated && !sessionStorage.settled) { sessionStorage.settled = '1'; return location.reload(); }
    } catch (e) { note('Offline setup didn’t finish: ' + e.message); }
  }
  const last = book.runs.at(-1);
  let resume = false;
  if (last?.state === 'running') {
    const crashed = !last.hidden && last.stage !== 'download' && last.stage !== 'start';
    last.state = crashed ? 'crashed' : 'interrupted'; save(); report(last.state);
    const e = ENGINES.find(x => x.id === last.engine);
    if (crashed) note('Safari closed the page while using the ' + e.name + ' (at: ' + last.stage + '). Trying the next way.');
    resume = Date.now() - last.at < 10 * 60e3;
  }
  $('start').disabled = false;
  $('start').textContent = book.runs.length ? 'Continue' : 'Start';
  if (phone && !installed && !auto && !resume) { $('install').hidden = false; $('test').hidden = true; $('here').onclick = () => { $('install').hidden = true; $('test').hidden = false; }; }
  $('start').onclick = start;
  report('launch');
  if (auto || resume) start();
}
launch();
