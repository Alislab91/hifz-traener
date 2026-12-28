// Gemmer oplæsninger på ejerens private lager, så appen kan blive bedre til at høre fejl.
// Kun telefoner, der er åbnet med det private link (…/tajwid/#gem=<vært>.<kode>), gemmer og sender noget. Alle andre: intet forlader telefonen.
// Lyden lægges først i en kø på telefonen (IndexedDB) og sendes i baggrunden. Ryger nettet, sendes den senere.
const Gem = (() => {
  const OK = 'c7e04646effe129759fc38bf8f2a5369d1d19b0b2e7bb3ff21b5b015a728dd50'; // sha-256 af det private link: et link til et andet lager bliver afvist
  const KEY = 'tajwid.gem', OFF = 'tajwid.gemOff', PH = 'tajwid.gemTlf';
  const SR = 16000, SOFT = 15, HARD = 40, KEEP = 200e6; // sekunder pr. stump (ved en pause / senest), højst 200 MB i kø
  const ls = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} } };
  const rnd = () => [...crypto.getRandomValues(new Uint8Array(8))].map(x => x.toString(16).padStart(2, '0')).join('');
  let key = null, S = null, sending = false, retry = 0, timer = null, wait = 0, fail = '', onChange = () => {};

  // ---------- kø på telefonen ----------
  let dbP = null;
  const db = () => dbP || (dbP = new Promise((ok, no) => { const r = indexedDB.open('hifz-gem', 1); r.onupgradeneeded = () => r.result.createObjectStore('q', { autoIncrement: true }); r.onsuccess = () => ok(r.result); r.onerror = () => { dbP = null; no(r.error); }; }));
  const tx = async (mode, f) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction('q', mode), r = f(t.objectStore('q')); t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error); }); };
  const keys = () => tx('readonly', s => s.getAllKeys());
  async function put(meta, pcm) {
    await tx('readwrite', s => s.add({ meta, pcm }));
    const k = await keys(); wait = k.length;
    if (wait * HARD * SR * 2 > KEEP) { let n = 0; for (const x of k.reverse()) { const v = await tx('readonly', s => s.get(x)); n += v ? v.pcm.byteLength : 0; if (n > KEEP) { await tx('readwrite', s => s.delete(x)); wait--; } } } // de ældste ryger ud
    onChange(); send();
  }

  // ---------- afsendelse: én ad gangen, ældste først ----------
  function pack(meta, pcm) {
    const j = new TextEncoder().encode(JSON.stringify({ ...meta, kode: key.kode })), h = new DataView(new ArrayBuffer(8));
    [72, 70, 90, 49].forEach((c, i) => h.setUint8(i, c)); h.setUint32(4, j.length, true); // 'HFZ1'
    return new Blob([h.buffer, j, pcm]); // uden type: så kan den sendes uden forespørgsel først (CORS)
  }
  async function send() {
    if (!key || sending) return;
    sending = true; clearTimeout(timer);
    try {
      for (;;) {
        const k = (await keys())[0]; wait = (await keys()).length;
        if (k === undefined) break;
        const v = await tx('readonly', s => s.get(k)), ab = new AbortController(), to = setTimeout(() => ab.abort(), 90000);
        let r; try { r = await fetch(key.url, { method: 'POST', body: pack(v.meta, v.pcm), signal: ab.signal, credentials: 'omit', referrerPolicy: 'no-referrer' }); } finally { clearTimeout(to); }
        if (r.status === 403 || r.status === 429 || r.status >= 500) throw new Error('svar ' + r.status); // prøv igen senere
        await tx('readwrite', s => s.delete(k)); wait--; retry = 0; fail = ''; // gemt (eller afvist for altid, fx for stor)
        if (r.ok) ls.set('tajwid.gemN', String(sent() + v.pcm.byteLength / 2 / SR)); else console.warn('gem: afvist', r.status);
        onChange();
      }
    } catch (e) { fail = e.message || String(e); retry = Math.min(retry + 1, 6); timer = setTimeout(send, 5000 * 2 ** retry); console.warn('gem:', fail); }
    sending = false; onChange();
  }
  const sent = () => +ls.get('tajwid.gemN') || 0; // sekunder gemt i alt fra denne telefon

  // ---------- det private link ----------
  function use(s) { const i = s ? s.lastIndexOf('.') : -1; key = i > 0 ? { url: `https://${s.slice(0, i)}.modal.run/`, kode: s.slice(i + 1) } : null; }
  async function init(change) {
    onChange = change || onChange;
    const m = /[#&]gem=([\w.-]+)/.exec(location.hash); let fresh = false;
    if (m) {
      history.replaceState(null, '', location.pathname + location.search); // koden skal ikke stå i adressen
      const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(m[1]));
      if ([...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join('') === OK) { ls.set(KEY, m[1]); ls.set(OFF, null); fresh = true; } else console.warn('gem: ukendt link');
    }
    use(ls.get(KEY)); onChange();
    if (key) { if (!ls.get(PH)) ls.set(PH, rnd()); send(); }
    return fresh;
  }

  // fejl i selve appen (fx når modellen ikke vil starte) sendes med næste stump
  const errs = [];
  function err(t) { if (errs.length < 30) errs.push(new Date().toISOString().slice(11, 19) + ' ' + String(t).slice(0, 300)); }

  // ---------- en oplæsning ----------
  const on = () => !!key && !ls.get(OFF);
  // now: læserens ur (sekunder), info: { tilstand, vers, streng … }, words(since): ordene bedømt siden da
  function start(o) { S = on() ? { o, id: rnd(), nr: 0, b: [], n: 0, t0: o.now(), at: 0 } : null; }
  function push(x) {
    if (!S) return; if (!S.n) S.t0 = S.o.now() - x.length / SR;
    const p = new Int16Array(x.length); for (let i = 0; i < x.length; i++) p[i] = Math.max(-1, Math.min(1, x[i])) * 32767;
    S.b.push(p); S.n += p.length; if (S.n > HARD * SR) flush();
  }
  function flush(last, s = S) {
    if (!s || (!s.n && !last)) return;
    const a = new Int16Array(s.n); let k = 0; for (const p of s.b) { a.set(p, k); k += p.length; }
    const at = Date.now(), meta = { v: 1, telefon: ls.get(PH), id: s.id, nr: s.nr++, fra: +s.t0.toFixed(2), kl: new Date().toISOString(), ...s.o.info(), ord: s.o.words(s.at) };
    if (last) meta.slut = true;
    if (errs.length) { meta.fejl = errs.splice(0); meta.enhed = navigator.userAgent; }
    s.at = at - 1000; s.b = []; s.n = 0;
    return put(meta, a.buffer).catch(e => { fail = e.message || String(e); console.warn('gem:', fail); });
  }
  const pause = () => { if (S && S.n > SOFT * SR) flush(); }; // der er en pause: del dér
  // mikrofonen er slukket: lyden gemmes nu. Kald det, der kommer retur, når de sidste ord er bedømt
  function stop() { const s = S; flush(); S = null; return () => { if (s) flush(true, s); }; }

  addEventListener('online', () => { retry = 0; send(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); else { retry = 0; send(); } });
  addEventListener('pagehide', () => flush());
  return { init, err, start, push, pause, stop, on, active: () => !!key, set: v => ls.set(OFF, v ? null : '1'), state: () => ({ on: on(), wait, sent: sent(), fail }) };
})();
