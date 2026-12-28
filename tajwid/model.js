// Henter modellen og kører den i baggrunden (Web Worker), så siden ikke fryser.
// Filerne gemmes på telefonen (Cache Storage), så de kun hentes én gang, og en hentning, der afbrydes, fortsætter, hvor den slap.
// iPhone giver ikke altid modellens hukommelse fri, når siden genindlæses. Så kan den næste start fejle ("no available backend found … Out of memory").
// Derfor: lille øvre grænse i ort-wasm-simd-threaded.mjs, modellen lukkes, når siden forlades, og fejler starten, prøves der igen med en ny worker.
const Model = (() => {
  const WASM = 'ort/ort-wasm-simd-threaded.wasm', STORE = 'hifz-filer-1';
  const SIZE = { 'model/hifz-v3-int8.onnx': 23199707, 'model/model-int8.onnx': 23173931, [WASM]: 14848852 }; // antal bytes: skal rettes, når en fil skiftes
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  let w = null, file = '', main = null, mainBad = false, gen = 0, waits = {}, n = 0, log = () => {};

  // ---------- filer ----------
  async function stored(f) {
    try { const c = await caches.open(STORE), r = await c.match(f); if (!r) return null; const b = await r.arrayBuffer(); if (b.byteLength === SIZE[f]) return b; await c.delete(f); } catch (e) {}
    return null;
  }
  async function store(f, buf) {
    try { const c = await caches.open(STORE); await c.put(f, new Response(buf)); for (const k of await c.keys()) if (!Object.keys(SIZE).some(x => k.url.endsWith('/' + x))) await c.delete(k); } catch (e) { console.warn('gem fil', e); }
  }
  async function download(f, got) {
    const out = new Uint8Array(SIZE[f]); let at = 0, last;
    for (let t = 0; t < 6; t++) {
      const from = at, ab = new AbortController(); let to; const alive = () => { clearTimeout(to); to = setTimeout(() => ab.abort(), 20000); }; // intet i 20 sekunder: prøv igen
      try {
        alive();
        const r = await fetch(f, { signal: ab.signal, headers: at ? { Range: `bytes=${at}-` } : {} });
        if (!r.ok) throw new Error('svar ' + r.status);
        if (at && r.status !== 206) at = 0;
        for (const rd = r.body.getReader(); ;) {
          const { done, value } = await rd.read(); if (done) break; alive();
          if (at + value.length > out.length) { at = 0; throw new Error('forkert størrelse'); }
          out.set(value, at); at += value.length; got(at);
        }
        if (at !== out.length) throw new Error('afbrudt');
        clearTimeout(to); await store(f, out.buffer); return out.buffer;
      } catch (e) { clearTimeout(to); last = e; if (at > from) t = 0; await sleep(700 * 2 ** t); }
    }
    throw new Error('nettet: ' + (last && last.message));
  }
  async function files(f, note, prog) {
    const L = [f, WASM], B = await Promise.all(L.map(stored));
    if (B.some(b => !b)) {
      const need = L.filter((x, i) => !B[i]), all = need.reduce((s, x) => s + SIZE[x], 0); let before = 0;
      note(`Henter model (${Math.round(all / 1e6)} MB)…`); prog(0);
      for (let i = 0; i < 2; i++) if (!B[i]) { B[i] = await download(L[i], g => prog((before + g) / all)); before += SIZE[L[i]]; }
    }
    return B;
  }

  // ---------- worker ----------
  const paths = () => { const b = new URL('ort/', location.href).href; return { mjs: b + 'ort-wasm-simd-threaded.mjs?v=2', wasm: b + 'ort-wasm-simd-threaded.wasm' }; };
  function drop() { const x = w; w = null; if (x) { x.onmessage = x.onerror = null; try { x.terminate(); } catch (e) {} } const W = waits; waits = {}; for (const k in W) W[k]({ err: 'lukket' }); }
  function call(msg, move, ms) {
    return new Promise((ok, no) => {
      const id = ++n, to = setTimeout(() => { delete waits[id]; no(new Error('intet svar i ' + ms / 1000 + ' s')); }, ms);
      waits[id] = d => { clearTimeout(to); d.err ? no(new Error(d.err)) : ok(d); };
      try { w.postMessage({ id, ...msg }, move); } catch (e) { delete waits[id]; clearTimeout(to); no(e); }
    });
  }
  async function inWorker(f, note, prog) {
    const [buf, wasm] = await files(f, note, prog);
    note('Starter modellen…'); drop();
    w = new Worker('hear-worker.js?v=12');
    w.onmessage = e => { const g = waits[e.data.id]; delete waits[e.data.id]; if (g) g(e.data); };
    w.onerror = e => { if (e.preventDefault) e.preventDefault(); const W = waits; waits = {}; for (const k in W) W[k]({ err: e.message || 'worker' }); };
    await call({ type: 'init', buf, wasm, paths: paths() }, [buf, wasm], 60000);
  }
  async function onPage(f, note, prog) { // sidste udvej: på selve siden. onnxruntime kan kun prøve én gang dér
    const [buf, wasm] = await files(f, note, prog);
    try {
      Object.assign(ort.env.wasm, { numThreads: 1, wasmPaths: paths(), wasmBinary: wasm });
      const s = await ort.InferenceSession.create(new Uint8Array(buf), { executionProviders: ['wasm'] });
      main = a => Tajwid.hear(a, async (mel, T) => { const o = await s.run({ mel: new ort.Tensor('float32', mel, [1, 80, T]), riwaya: new ort.Tensor('int64', BigInt64Array.from([0n]), [1]) }); return { lp: o.logprobs.data, F: o.logprobs.dims[1] }; });
    } catch (e) { mainBad = true; throw e; }
  }
  // note(tekst): hvad der sker nu, prog(0..1): hentet
  let busy = null;
  function load(f, note = () => {}, prog = () => {}) {
    const p = busy = boot(f, note, prog), end = () => { if (busy === p) busy = null; };
    p.then(end, end); return p;
  }
  async function boot(f, note, prog) {
    const g = ++gen; if (file !== f) main = null; file = f; let last; drop();
    for (let t = 0; t < 3; t++) {
      if (t) await sleep(600 * t); // giv telefonen tid til at frigive hukommelsen
      if (g !== gen) throw new Error('skiftet');
      try { await inWorker(f, note, prog); if (g !== gen) throw new Error('skiftet'); return; }
      catch (e) { if (g !== gen) throw new Error('skiftet'); last = e; drop(); log('start ' + (t + 1) + ': ' + e.message); if (/^nettet/.test(e.message)) throw e; }
    }
    if (!mainBad) try { await onPage(f, note, prog); return; } catch (e) { last = e; log('på siden: ' + e.message); }
    throw last;
  }
  async function hear(a) {
    for (let t = 0; ; t++) {
      if (main) return main(a);
      if (busy) await busy; else if (!w) await load(file);
      if (main) continue;
      const c = a.slice();
      try { return (await call({ type: 'hear', audio: c }, [c.buffer], 25000)).h; }
      catch (e) { log('lytning: ' + e.message); drop(); if (t) throw e; }
    }
  }
  addEventListener('pagehide', drop); // giv hukommelsen fri. Kommer man tilbage, startes den igen ved næste lytning
  return { load, hear, drop, onLog: f => { log = f; } };
})();
