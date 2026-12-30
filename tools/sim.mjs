// Serves the built site and opens it in a real Mobile Safari (iPhone simulator) or in Chromium, then prints what the page reports.
import { createServer } from 'node:http';
import { createReadStream, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, normalize, extname } from 'node:path';
const [site, target, engines] = process.argv.slice(2);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
let last, finished, launches = 0, seen = '';
const server = createServer((q, s) => {
  if (q.method === 'POST') {
    let b = ''; q.on('data', d => b += d).on('end', () => {
      s.end(); last = JSON.parse(b);
      if (last.event === 'launch') launches++;
      const r = last.book.runs.at(-1), line = `${last.event} ${r ? r.engine + ' ' + r.stage + ' ' + r.state + ' ' + (r.error || '') : ''}`;
      if (line !== seen) console.log(new Date().toISOString().slice(11, 19), seen = line);
      if (last.event === 'finished') finished?.();
    });
    return;
  }
  const f = join(site, normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/[\\/]$/, '/index.html'));
  try { statSync(f); } catch { s.writeHead(404).end(); return; }
  s.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' });
  createReadStream(f).pipe(s);
}).listen(8787);
const url = `http://localhost:8787/?auto=1&nosw=1&post=/report&engines=${engines}`;
const done = new Promise(r => { finished = r; setTimeout(r, 18 * 60e3).unref(); });
const sim = (...a) => execFileSync('xcrun', ['simctl', ...a], { encoding: 'utf8', timeout: 400e3 });
if (target === 'iphone') {
  const all = JSON.parse(sim('list', 'devices', 'available', '-j')).devices;
  const pick = Object.entries(all).filter(([k]) => /iOS-27/.test(k)).sort(([a], [b]) => b.localeCompare(a, 'en', { numeric: true })).flatMap(([k, l]) => l.filter(d => /iPhone.*Pro/.test(d.name)).map(d => ({ ...d, k })))[0];
  console.log('simulator:', pick.name, pick.k);
  sim('boot', pick.udid); sim('bootstatus', pick.udid, '-b');
  sim('openurl', pick.udid, url);
  await done;
  try { sim('io', pick.udid, 'screenshot', 'shot.png'); } catch (e) { console.log('no screenshot', e.message); }
} else {
  const { chromium } = await import('playwright');
  const b = await chromium.launch(), p = await b.newPage({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2 });
  p.on('console', m => console.log('console:', m.text().slice(0, 300))); p.on('pageerror', e => console.log('page error:', e.message));
  await p.goto(url); await done;
  writeFileSync('shot.png', await p.screenshot({ fullPage: true })); await b.close();
}
console.log('launches', launches);
console.log(JSON.stringify(last, null, 1));
server.close(); process.exit(last?.book.runs.some(r => r.state === 'passed') ? 0 : 1);
