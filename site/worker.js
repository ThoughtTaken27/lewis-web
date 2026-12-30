// Runs Lewis off the main thread. Weights are streamed to disk and read back one tensor at a time,
// because Safari closes a page that goes past about 2 GB and the usual loaders hold every weight two or three times.
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const say = (type, data = {}) => postMessage({ type, ...data });

// ONNX Runtime reserves 4 GB of address space by default, which iPhones can refuse. Ask for less, then less again.
let heap;
const RealMemory = WebAssembly.Memory;
WebAssembly.Memory = function (d) {
  const limits = ios && d.maximum > 16384 ? [16384, 8192, 4096] : [d.maximum];
  let last;
  for (const m of limits) {
    try { return (heap = new RealMemory({ ...d, ...(m ? { maximum: Math.max(m, d.initial) } : {}) })); } catch (e) { last = e; }
  }
  throw last;
};
WebAssembly.Memory.prototype = RealMemory.prototype;
const heapMB = () => heap ? Math.round(heap.buffer.byteLength / 1e6) : null;

let ort, session, open, queue = Promise.resolve();

async function sha(buffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)), b => b.toString(16).padStart(2, '0')).join('');
}

async function part(url, want) {
  let last;
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const b = await r.arrayBuffer();
      if (await sha(b) !== want) throw new Error('a piece arrived damaged');
      return b;
    } catch (e) { last = e; await new Promise(f => setTimeout(f, 600 * 2 ** i)); }
  }
  throw new Error('Download stopped: ' + last.message);
}

// Resumable: a small map file remembers which pieces are already verified on disk.
async function download(name, m) {
  const root = await navigator.storage.getDirectory();
  const key = name + '-' + m.id, dir = await root.getDirectoryHandle(key, { create: true });
  const stale = [];
  for await (const old of root.keys()) if (old.startsWith(name + '-') && old !== key) stale.push(old);
  for (const old of stale) await root.removeEntry(old, { recursive: true }).catch(() => {});
  const size = i => Math.min(m.partSize, m.size - i * m.partSize);
  const file = await (await dir.getFileHandle('weights', { create: true })).createSyncAccessHandle();
  let map;
  try {
    map = await (await dir.getFileHandle('map', { create: true })).createSyncAccessHandle();
    const have = new Uint8Array(m.parts.length);
    if (map.getSize() === have.length) map.read(have, { at: 0 });
    let done = have.reduce((n, v, i) => n + (v ? size(i) : 0), 0);
    say('download', { done, total: m.size });
    const todo = m.parts.map((_, i) => i).filter(i => !have[i]);
    const lane = async () => {
      for (let i; (i = todo.shift()) !== undefined;) {
        const b = await part('m/' + name + '/' + i + '.bin?' + m.parts[i].slice(0, 8), m.parts[i]);
        file.write(new Uint8Array(b), { at: i * m.partSize }); file.flush();
        have[i] = 1; map.write(have, { at: 0 }); map.flush();
        done += b.byteLength;
        say('download', { done, total: m.size });
      }
    };
    await Promise.all([lane(), lane(), lane()]);
  } finally { file.close(); map?.close(); }
  return dir;
}

// Looks like a Uint8Array to ONNX Runtime, but reads each tensor from disk into one reused buffer.
function lazy(handle) {
  const size = handle.getSize();
  let scratch = new ArrayBuffer(0);
  const read = (from = 0, to = size) => {
    if (scratch.byteLength < to - from) scratch = new ArrayBuffer(to - from);
    const out = new Uint8Array(scratch, 0, to - from);
    handle.read(out, { at: from });
    return out;
  };
  const view = new Uint8Array(0);
  Object.defineProperties(view, {
    byteLength: { get: () => size }, length: { get: () => size },
    subarray: { value: read }, slice: { value: (a, b) => read(a, b).slice() },
  });
  return { view, free: () => { scratch = new ArrayBuffer(0); } };
}

async function load({ engine, model, threads, tune }) {
  say('stage', { stage: 'download' });
  const dir = await download(engine.model, model);
  say('stage', { stage: 'load' });
  const started = performance.now();
  const gpu = engine.device === 'webgpu', jspi = 'Suspending' in WebAssembly && 'promising' in WebAssembly;
  if (gpu) {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('No graphics access in this browser');
    if (engine.model === 'fp16' && !adapter.features.has('shader-f16')) throw new Error('No half-precision graphics support');
  }
  const build = gpu ? (jspi ? 'ort.jspi.bundle.min.mjs' : 'ort.webgpu.bundle.min.mjs') : 'ort.wasm.bundle.min.mjs';
  ort = await import('./ort/' + build);
  ort = ort.InferenceSession ? ort : ort.default;
  ort.env.wasm.wasmPaths = new URL('./ort/', location.href).href;
  ort.env.wasm.numThreads = gpu || !self.crossOriginIsolated ? 1 : threads || Math.min(4, navigator.hardwareConcurrency || 2);
  ort.env.logLevel = 'error';
  if (gpu) ort.env.webgpu.powerPreference = 'high-performance';
  const graph = new Uint8Array(await part('m/' + engine.model + '.onnx?' + model.graph.slice(0, 8), model.graph));
  open = await (await dir.getFileHandle('weights')).createSyncAccessHandle();
  const weights = lazy(open);
  session = await ort.InferenceSession.create(graph, {
    // Lewis is thousands of tiny graphics jobs, so re-checking each one costs more than the work. The sound check catches trouble instead.
    executionProviders: [gpu ? { name: 'webgpu', validationMode: 'disabled', ...tune } : 'wasm'],
    externalData: [{ path: engine.model + '.data', data: weights.view }],
    graphOptimizationLevel: 'all', enableMemPattern: false,
  });
  weights.free(); open.close(); open = null;
  if (gpu) Promise.resolve(ort.env.webgpu.device).then(d => d?.lost?.then(i => say('lost', { message: i.message || i.reason }))).catch(() => {});
  say('ready', { took: (performance.now() - started) / 1000, build, threads: ort.env.wasm.numThreads, isolated: self.crossOriginIsolated, heap: heapMB() });
}

async function speak({ id, tokens, style, speed }) {
  if (!session) throw new Error('Lewis is not loaded');
  const started = performance.now();
  const [ids, voice, rate] = session.inputNames;
  const out = await session.run({
    [ids]: new ort.Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]),
    [voice]: new ort.Tensor('float32', style, [1, 256]),
    [rate]: new ort.Tensor('float32', Float32Array.of(speed), [1]),
  });
  const audio = Float32Array.from(await Object.values(out)[0].getData());
  for (const t of Object.values(out)) t.dispose?.();
  postMessage({ type: 'audio', id, audio, took: (performance.now() - started) / 1000, heap: heapMB() }, [audio.buffer]);
}

onmessage = ({ data }) => {
  queue = queue.then(() => data.type === 'load' ? load(data) : speak(data)).catch(e => {
    try { open?.close(); } catch {}
    open = null;
    say('error', { id: data.id, message: String(e?.message || e).slice(0, 400) });
  });
};
