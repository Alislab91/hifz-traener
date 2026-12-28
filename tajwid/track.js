// Sporing af hvor læseren er i verset, mens der læses (frem, tilbage, forfra, videre til næste vers, tilbage til et tidligere vers).
// Lyden kommer løbende ind (16 kHz). Hvert tjek kigger kun på de sidste få sekunder, og justerer det hørte mod
// [to forrige vers][dette vers][starten af næste vers], hvor læseren må hoppe tilbage til et ords begyndelse.
// Ord bedømmes først, når man er forbi dem (det sidste hørte ord venter), eller når man holder pause.
(function (root) {
'use strict';
const C = (typeof module !== 'undefined' && module.exports) ? require('./core.js') : root.Tajwid;
const SR = 16000;

// ---------- 48/44,1 kHz -> 16 kHz (vinduet sinc) ----------
class Resampler {
  constructor(srIn) {
    this.r = srIn / SR; this.fc = Math.min(1, SR / srIn) * 0.92; this.K = Math.ceil(8 / this.fc);
    this.hist = new Float32Array(0); this.base = 0; this.next = 0; // next = input-position for næste output (absolut)
  }
  push(x) {
    if (this.r === 1) return x.slice();
    const h = new Float32Array(this.hist.length + x.length); h.set(this.hist); h.set(x, this.hist.length);
    const out = [], K = this.K, fc = this.fc, end = this.base + h.length;
    while (this.next + K < end) {
      const c = Math.floor(this.next), fr = this.next - c; let s = 0, ws = 0;
      for (let k = -K + 1; k <= K; k++) {
        const i = c + k - this.base; if (i < 0) continue;
        const t = k - fr, a = Math.PI * fc * t, sinc = t === 0 ? 1 : Math.sin(a) / a, w = 0.5 + 0.5 * Math.cos(Math.PI * t / K);
        const v = sinc * w; s += h[i] * v; ws += v;
      }
      out.push(ws ? s / ws : 0); this.next += this.r;
    }
    const keep = Math.max(0, Math.floor(this.next) - K - this.base);
    this.hist = h.slice(keep); this.base += keep;
    return Float32Array.from(out);
  }
}

// ---------- pauser (energi) ----------
class Vad {
  constructor(silEnd = 0.7) { this.silEnd = silEnd; this.floor = 0.003; this.on = false; this.quiet = 0; this.loud = 0; this.rest = new Float32Array(0); this.level = 0; }
  // giver 'start' når man begynder at tale, 'end' efter en pause
  push(x) {
    const F = 320, a = new Float32Array(this.rest.length + x.length); a.set(this.rest); a.set(x, this.rest.length);
    let ev = null, o = 0;
    for (; o + F <= a.length; o += F) {
      let e = 0; for (let k = o; k < o + F; k++) e += a[k] * a[k];
      const rms = Math.sqrt(e / F), thr = Math.max(this.floor * 3, 0.002); this.level = rms;
      if (!this.on) {
        if (rms > thr) { if (++this.loud >= 4) { this.on = true; this.quiet = 0; ev = 'start'; } }
        else { this.loud = 0; this.floor = this.floor * 0.98 + rms * 0.02; }
      } else {
        if (rms < thr * 0.8) this.quiet += F / SR; else this.quiet = 0;
        if (this.quiet >= this.silEnd) { this.on = false; this.loud = 0; ev = 'end'; }
      }
    }
    this.rest = a.slice(o);
    return ev;
  }
}

// ---------- justering med hop ----------
const MIS = 4, GAP = 4, SKIP = 3; // omkostninger: forkert/ekstra/manglende lyd, og at springe det hørte over i starten af vinduet
// P: fonemer; start[j]/jump[j]: hvad det koster at begynde / hoppe tilbage til position j (Infinity = ikke tilladt)
function align(P, H, start, jump) {
  const n = P.length, m = H.length, W = n + 1, INF = 1e9;
  const D = new Float64Array((m + 1) * W).fill(INF), B = new Int8Array((m + 1) * W), JS = new Int32Array((m + 1) * W);
  for (let j = 0; j <= n; j++) { D[j] = start[j]; B[j] = 4; }
  for (let j = 1; j <= n; j++) if (D[j - 1] + GAP < D[j]) { D[j] = D[j - 1] + GAP; B[j] = 2; }
  for (let i = 1; i <= m; i++) {
    const o = i * W, p = o - W, h = H[i - 1];
    for (let j = 0; j <= n; j++) {
      let v = SKIP * i + start[j], b = 4;
      if (j > 0) { const d = D[p + j - 1] + (h === P[j - 1] ? 0 : MIS); if (d < v) { v = d; b = 0; } }
      if (D[p + j] + GAP < v) { v = D[p + j] + GAP; b = 1; }
      D[o + j] = v; B[o + j] = b;
    }
    let best = INF, bj = -1;
    for (let j = n; j >= 0; j--) {
      if (jump[j] < INF && best + jump[j] < D[o + j]) { D[o + j] = best + jump[j]; B[o + j] = 3; JS[o + j] = bj; }
      if (D[o + j] < best) { best = D[o + j]; bj = j; }
    }
    for (let j = 1; j <= n; j++) if (D[o + j - 1] + GAP < D[o + j]) { D[o + j] = D[o + j - 1] + GAP; B[o + j] = 2; }
  }
  let j = 0; for (let k = 1; k <= n; k++) if (D[m * W + k] <= D[m * W + j]) j = k;
  const cost = D[m * W + j];
  // tilbage gennem stien: segmenter (adskilt af hop) og hvor i det hørte hver fonem-position blev nået
  const segs = []; let i = m, seg = { p1: j, h1: m, at: new Map(), hit: new Set() };
  while (true) {
    const b = B[i * W + j];
    if (b === 4) { seg.p0 = j; seg.h0 = i; seg.kind = 'start'; segs.unshift(seg); break; }
    if (b === 3) { seg.p0 = j; seg.h0 = i; seg.kind = 'jump'; segs.unshift(seg); j = JS[i * W + j]; seg = { p1: j, h1: i, at: new Map(), hit: new Set() }; continue; }
    if (b === 0) { i--; j--; seg.at.set(j, i); if (H[i] === P[j]) seg.hit.add(j); } else if (b === 1) i--; else { j--; if (!seg.at.has(j)) seg.at.set(j, i); }
  }
  return { segs, cost };
}

// hvor godt passer slutningen af det hørte (H) med teksten P, læst fra P's begyndelse? Giver {score, h0, n}: h0 = hvor i H læsningen af P begynder
// (anyStart: læsningen må også begynde midt i P)
function matchFrom(P, H, anyStart = false) {
  const n = P.length, m = H.length, BAD = -1.5, NO = -1e9;
  let a = new Float64Array(n + 1).fill(anyStart ? 0 : NO), s0 = new Int32Array(n + 1); a[0] = 0;
  for (let i = 1; i <= m; i++) {
    const b = new Float64Array(n + 1), t0 = new Int32Array(n + 1); b[0] = 0; t0[0] = i;
    for (let j = 1; j <= n; j++) {
      let v = a[j - 1] + (H[i - 1] === P[j - 1] ? 1 : BAD), s = s0[j - 1];
      if (a[j] + BAD > v) { v = a[j] + BAD; s = s0[j]; }
      if (b[j - 1] + BAD > v) { v = b[j - 1] + BAD; s = t0[j - 1]; }
      if (anyStart && v < 0) { v = 0; s = i; }
      b[j] = v; t0[j] = s;
    }
    a = b; s0 = t0;
  }
  let j = 0; for (let k = 1; k <= n; k++) if (a[k] > a[j]) j = k;
  return { score: a[j], h0: s0[j], n: j };
}

// ---------- hele Koranen ----------
// Finder det sted, der læses. text: ét vers pr. linje, ét tegn pr. lyd (ens lyde i træk er slået sammen, så længden ikke betyder noget)
const G = 4, HB = 1 << 18;
class Index {
  constructor(text) {
    const v = text.trimEnd().split('\n'); this.off = new Int32Array(v.length + 1);
    v.forEach((x, i) => { this.off[i + 1] = this.off[i] + x.length; });
    const n = this.off[v.length], T = this.T = new Uint8Array(n); let o = 0;
    for (const x of v) for (let k = 0; k < x.length; k++) T[o++] = x.charCodeAt(k) - 48;
    this.head = new Int32Array(HB).fill(-1); this.nx = new Int32Array(n);
    for (let i = 0; i + G <= n; i++) { const h = Index.key(T, i); this.nx[i] = this.head[h]; this.head[h] = i; }
  }
  static key(a, i) { return ((a[i] * 74088 + a[i + 1] * 1764 + a[i + 2] * 42 + a[i + 3]) * 40503 >>> 0) % HB; }
  static fold(H) { const c = [], at = []; H.forEach((p, i) => { if (p !== H[i - 1]) { c.push(C.PHONEMES.indexOf(p) + 1); at.push(i); } }); return { c, at }; }
  unfold(P, k) { return Index.fold(P).at[k] ?? 0; } // plads i versets fonemer
  verse(p) { let a = 0, b = this.off.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (this.off[m] <= p) a = m; else b = m; } return a; } // 0-baseret
  // bedste sammenhængende match mellem det hørte c og stykket P: {score, h0, p0}
  static local(P, c) {
    const n = P.length; let a = new Float64Array(n + 1), sh = new Int32Array(n + 1), sp = Int32Array.from({ length: n + 1 }, (_, j) => j), best = { score: 0, h0: 0, p0: 0, p1: 0 };
    for (let i = 1; i <= c.length; i++) {
      const b = new Float64Array(n + 1), th = new Int32Array(n + 1), tp = new Int32Array(n + 1); th[0] = i;
      for (let j = 1; j <= n; j++) {
        let v = a[j - 1] + (c[i - 1] === P[j - 1] ? 1 : -1.5), h = sh[j - 1], p = sp[j - 1];
        if (a[j] - 1.5 > v) { v = a[j] - 1.5; h = sh[j]; p = sp[j]; }
        if (b[j - 1] - 1.5 > v) { v = b[j - 1] - 1.5; h = th[j - 1]; p = tp[j - 1]; }
        if (v <= 0) { v = 0; h = i; p = j; }
        b[j] = v; th[j] = h; tp[j] = p; if (v > best.score) best = { score: v, h0: h, p0: p, p1: j };
      }
      a = b; sh = th; sp = tp;
    }
    return best;
  }
  near(P, H) { return Index.local(Index.fold(P).c, Index.fold(H).c).score; }
  // hvor i Koranen passer slutningen af det hørte bedst? null, hvis det er for kort eller står flere steder (efter en pause vælges det nærmeste)
  search(H, cur, final) {
    const { c, at } = Index.fold(H), m = c.length, W = 16, vote = new Map(); if (m < 12) return null;
    for (let i = 0; i + G <= m; i++) for (let q = this.head[Index.key(c, i)], z = 0; q >= 0 && z < 4000; q = this.nx[q], z++) {
      if (this.T[q] !== c[i] || this.T[q + 1] !== c[i + 1] || this.T[q + 2] !== c[i + 2] || this.T[q + 3] !== c[i + 3]) continue;
      const d = Math.floor((q - i + m) / W); vote.set(d, (vote.get(d) || 0) + 1);
    }
    const top = [...vote.keys()].map(d => [vote.get(d) + (vote.get(d + 1) || 0), d]).sort((x, y) => y[0] - x[0]).slice(0, 24), found = [];
    for (const [, d] of top) {
      const a = Math.max(0, d * W - m - 8), b = Math.min(this.T.length, a + m + 2 * W + 24), r = Index.local(this.T.subarray(a, b), c);
      if (r.score < 16) continue;
      let p = a + r.p0, v = this.verse(p), h0 = r.h0; const end = this.off[v + 1];
      if (end - p < 6 && a + r.p1 - end > 6) { h0 = Math.min(m - 1, h0 + end - p); p = end; v++; } // kun de sidste lyde af verset før
      if (found.some(x => Math.abs(x.p - p) < 12)) continue;
      found.push({ id: v + 1, at: p - this.off[v], p, h0: at[h0], score: r.score, rank: r.score + (p - this.off[v] < 3 ? 2 : 0) });
    }
    found.sort((x, y) => y.rank - x.rank || Math.abs(x.id - cur) - Math.abs(y.id - cur));
    const best = found[0]; if (!best) return null;
    const tie = found.filter(x => x.rank > best.rank - 3);
    if (tie.length > 1) { if (!final) return null; return tie.filter(x => x.rank > best.rank - 1).sort((x, y) => Math.abs(x.id - cur) - Math.abs(y.id - cur))[0]; }
    return best;
  }
}

// ---------- sporeren ----------
class Tracker {
  // o: {refOf(id) -> Promise<aya>, hear(audio16k) -> Promise<{heard, probs, times}>, maxId, mode: 'hifz'|'tajwed', tempo: []}
  constructor(o) {
    this.o = o; this.mode = o.mode || 'hifz'; this.V = {}; this.cache = {};
    this.N = 0; this.buf = new Float32Array(SR * 40); this.n = 0;
    this.setVerse(o.id || 1);
  }
  now() { return this.N / SR; }
  setVerse(id) { this.passStart = 0; this.cur = id; this.anchor = this.now(); this.wt = []; this.pos = 0; this.next = 0; this.lastFinal = -1; this.lost = 0; this.free = true; this.land = null; }
  // ny oplæsning (der er trykket på mikrofonen): alt bedømmes forfra
  begin(id) {
    const was = id === this.cur ? this.next : 0; // blev der slukket midt i verset, fortsætter læseren måske derfra
    this.settled = false; this.clear(); this.setVerse(id); if (was) this.land = was;
  }
  // oplæsningen er slut: kun fejlene huskes
  settle() {
    const S = this.unseen(); for (const id in S) for (const k of S[id]) this.V[id].w[k].hid = true;
    this.settled = true;
    for (const id in this.V) { const V = this.V[id]; V.passed.clear(); for (const k in V.w) if (V.w[k].ok) { delete V.w[k]; delete V.t[k]; } if (!Object.keys(V.w).length) this.clear(id); }
  }
  // Ord, der ikke må vises, når teksten er skjult: der blev læst et helt andet ord (eller intet), og læseren er ikke kommet rigtigt videre endnu.
  // Så snart et senere ord er genkendt, er ordet sprunget over og kan vises som en fejl. -> { vers: [ordnumre] }
  unseen() {
    const out = {}, add = (id, k) => (out[id] || (out[id] = [])).push(+k);
    if (this.settled) { for (const id in this.V) for (const k in this.V[id].w) if (this.V[id].w[k].hid) add(id, k); return out; }
    for (const id of [this.cur, this.cur - 1]) {
      const V = this.V[id], ks = V ? Object.keys(V.w).sort((a, b) => b - a) : [];
      for (const k of ks) { const x = V.w[k]; if (x.ok || !x.notes.some(n => n.other || n.rule === 'word')) return out; add(id, k); }
    }
    return out;
  }
  // Læseren går ind i verset. Er det læst før i denne oplæsning, beholder de grønne ord deres farve og bedømmes ikke igen;
  // kun resten skal læses rigtigt
  enter(id) {
    const V = this.V[id]; if (!V) return;
    this.keep(V); V.ev = {};
  }
  // de grønne ord låses. Ord, der er bedømt ud fra lyd efter tb (da man allerede var gået tilbage), hører ikke til og glemmes
  keep(V, tb = Infinity, from = 0) {
    for (const k in V.w) {
      if (V.t[k] != null && V.t[k] >= tb) { delete V.w[k]; delete V.t[k]; V.passed.delete(+k); }
      else if (V.w[k].ok) V.passed.add(+k);
      else if (tb < Infinity && +k >= from) delete V.w[k];
    }
  }
  verse(id) { return this.V[id] || (this.V[id] = { w: {}, t: {}, passed: new Set(), ev: {}, d: 0, n: 0, heard: '', ref: null }); } // d: hvornår sidst læst, n: antal ord i verset
  clear(id) { if (id == null) this.V = {}; else delete this.V[id]; }
  push(x) {
    if (this.n + x.length > this.buf.length) { const keep = SR * 20, b = new Float32Array(this.buf.length); b.set(this.buf.subarray(this.n - keep, this.n)); this.buf = b; this.n = keep; }
    this.buf.set(x, this.n); this.n += x.length; this.N += x.length;
  }
  audioFrom(t, to = this.now()) { const e = Math.max(0, this.n - Math.round((this.N / SR - to) * SR)), k = Math.max(0, Math.round((to - t) * SR)); return this.buf.slice(Math.max(0, e - k), e); }
  async full(id) {
    if (!this.cache[id]) { const aya = await this.o.refOf(id), n = aya.w.length; this.cache[id] = { aya, f: C.decodeSeg(aya.g['0,' + n], aya.w, 0, n) }; }
    return this.cache[id];
  }
  posAt(t) { let k = this.passStart || 0; for (const [tt, w] of this.wt) if (tt <= t + 1e-6) k = w; return k; }
  // Ét tjek. final = der er lige holdt pause (eller man trykkede stop). Giver hændelser: {type:'advance'|'back', from, to}
  // at: hvornår pausen var. Regner telefonen stadig på det forrige, kan læseren være gået videre; den lyd må ikke med,
  // for så ville et halvt ord til sidst blive bedømt, som om man var standset der
  async step(final, at) {
    const now = final && at != null ? Math.min(at, this.now()) : this.now(); this.at = now;
    if (now - this.anchor < 0.35) return [];
    let t0;
    { const target = Math.max(0, Math.min(this.pos - 2, this.next - 1)); /* vinduet skal dække ord, der endnu ikke er bedømt */ let tw = null; for (const [t, k] of this.wt) if (k === target) tw = t;
      t0 = tw != null ? Math.min(tw - 0.25, now - 3) : now - 10; t0 = Math.max(t0, this.anchor, now - 10); }
    let audio = this.audioFrom(t0, now);
    let peak = 0; for (let k = 0; k < audio.length; k++) peak = Math.max(peak, Math.abs(audio[k]));
    if (peak < 1e-4) return [];
    const g = Math.min(0.5 / peak, 60); if (g !== 1) for (let k = 0; k < audio.length; k++) audio[k] *= g;
    t0 = now - audio.length / SR;
    const h = await this.o.hear(audio);
    const H = [...h.heard], times = h.times.map(t => t + t0); this.said = H.length; // hvor mange lyde der blev hørt i vinduet
    this.fr = h.lp ? { lp: h.lp, F: h.F, step: h.step, t0: t0 - h.lead } : null; // modellens sandsynligheder for hver ramme (til efterprøvning af ordene)
    const ev = [];
    let i0 = 0;
    for (let guard = 0; guard < 3 && i0 < H.length; guard++) {
      const r = await this.process(H.slice(i0), h.probs.slice(i0), times.slice(i0), final, i0 === 0 ? t0 : times[i0]);
      if (!r) { const m = i0 === 0 ? await this.find(H, times, final) : null; if (!m) break; ev.push(m.ev); i0 = m.rest; continue; }
      this.lost = 0;
      ev.push(r.ev);
      if (r.rest == null) break;
      i0 += r.rest;
    }
    if (final) this.lastFinal = now;
    return ev;
  }
  // Det hørte passer ikke med det valgte vers.
  // - Har man sprunget resten af verset over og læser tydeligt det næste, følges der med.
  // - Er teksten vist (o.index), findes det læste sted i hele Koranen, også midt i et vers. Er den skjult, hoppes der ikke.
  async find(H, times, final) {
    this.lost++;
    if (H.length < 14 || (this.lost < 2 && !final)) return null;
    const cur = this.cur, last = this.o.maxId || 6236, long = async id => (await this.full(id)).f.phonemes;
    const land = (id, word, h0) => { // læseren er i vers id ved ord word; det hørte før h0 hører til det gamle sted
      this.keep(this.verse(cur), times[h0] - 0.35, Infinity);
      this.cur = id; this.anchor = times[h0] - 0.1; this.wt = []; this.pos = 0; this.next = 0; this.passStart = 0; this.lost = 0; this.free = false; this.land = word;
      if (id !== cur) this.enter(id);
      return { ev: { type: 'back', from: cur, to: id, found: true }, rest: h0 };
    };
    const here = [...(cur > 1 ? await long(cur - 1) : []), ...await long(cur)];
    if (cur < last) { // (ens lyde i træk tæller kun én gang)
      const h = Index.fold(H), n1 = Index.fold(await long(cur + 1)).c, n2 = cur + 1 < last ? Index.fold(await long(cur + 2)).c : [], P = [...n1, ...n2];
      const hc = Index.fold(here).c, own = h0 => Index.local(hc, h.c.slice(h0)).score, nx = matchFrom(P.slice(0, n1.length + 30), h.c); // own: hvor godt det samme stykke passer der, hvor man er
      if (nx.score >= 16 && nx.score >= own(nx.h0) + 7) return land(cur + 1, 0, h.at[nx.h0]);
      // har appen længe ikke kunnet følge med, og læses der nu midt i et af de to næste vers, kommer den med igen
      if (this.lost >= 6) {
        const r = Index.local(P, h.c);
        if (r.score >= 20 && r.score >= own(r.h0) + 8) { const two = r.p0 >= n1.length, id = cur + (two ? 2 : 1), g = (await this.full(id)).f, p = Index.fold(g.phonemes).at[r.p0 - (two ? n1.length : 0)]; return land(id, Math.max(0, g.spans.findIndex(x => x[1] > p)), h.at[r.h0]); }
      }
    }
    const ix = this.o.index && this.o.index(); if (!ix) return null;
    const f = (await this.full(cur)).f, r = ix.search(H, cur, final); if (!r) return null;
    const g = await this.full(r.id), word = Math.max(0, g.f.spans.findIndex(x => x[1] > ix.unfold(g.f.phonemes, r.at)));
    let near = here; // hvor godt passer det hørte med der, hvor man er?
    if (r.id === cur) { const m = this.reach(cur); if (word <= m) return null; near = [...(cur > 1 ? await long(cur - 1) : []), ...f.phonemes.slice(0, f.spans[Math.min(m, f.spans.length - 1)][1])]; }
    else if (r.id !== cur + 1 && cur < last) near = [...here, ...await long(cur + 1)];
    return r.score >= ix.near(near, H.slice(r.h0)) + 8 ? land(r.id, word, r.h0) : null;
  }
  // sidste ord, man må springe frem til: har man glemt et par ord, følges der med, men et ord som ٱللَّه, der også står
  // længere fremme i et langt vers, må ikke flytte læseren dertil
  reach(id) {
    const V = this.V[id]; let read = Math.max(this.next, this.wt.length ? this.pos + 1 : this.pos);
    if (V) { let k = 0; while (V.w[k]) k++; read = Math.max(read, k); }
    return read + AHEAD;
  }
  // justér et stykke hørt lyd mod versene omkring det aktuelle. Giver {ev, rest} når verset skifter (rest = hvor i H det nye vers begynder)
  async process(H, probs, times, final, t0) {
    const id = this.cur, maxId = this.o.maxId || 6236;
    if (H.length < 2) return null;
    const secs = [];
    for (const v of [id - 2, id - 1]) if (v >= 1) secs.push({ id: v, role: 'prev', d: id - v, ...(await this.full(v)) });
    secs.push({ id, role: 'cur', ...(await this.full(id)) });
    if (id < maxId) { const nx = await this.full(id + 1); secs.push({ id: id + 1, role: 'next', aya: nx.aya, f: nx.f, cut: nx.f.spans[Math.min(2, nx.f.spans.length - 1)][1] }); }
    const P = [], start = [], jump = [], INF = 1e9;
    const at = this.land, fresh = this.free && !this.next; // fresh: lige valgt eller startet, og intet ord er bedømt endnu; så må man begynde midt i verset (se far)
    const reach = Math.max(this.reach(id), at == null ? 0 : at + 1), read = reach - AHEAD;
    let off = 0;
    const e0 = this.posAt(t0);
    for (const s of secs) {
      const len = s.cut || s.f.phonemes.length; s.off = off; s.len = len;
      for (let k = 0; k < len; k++) P.push(s.f.phonemes[k]);
      off += len;
    }
    for (let j = 0; j <= P.length; j++) { start.push(INF); jump.push(INF); }
    for (const s of secs) {
      const sp = s.f.spans;
      if (s.role === 'prev') { start[s.off] = 14 + 6 * s.d; jump[s.off] = 22 + 6 * s.d; } // det nærmeste vers foretrækkes
      if (s.role === 'cur') {
        sp.forEach(([a], k) => { if (fresh || k <= reach) start[s.off + a] = at != null && Math.abs(k - at) <= 1 ? 6 : 24; jump[s.off + a] = 24; }); // (jump går kun tilbage)
        start[s.off] = Math.min(start[s.off], 6); jump[s.off] = 16;
        const lo = sp[Math.max(0, e0 - 1)][0], hi = sp[Math.min(sp.length - 1, e0 + 2)][1];
        for (let j = lo; j <= hi; j++) start[s.off + j] = 0;
      }
    }
    const { segs } = align(P, H, start, jump);
    const L = segs[segs.length - 1];
    this.dbg = segs.map(g => `${g.kind}:${g.p0}-${g.p1}/h${g.h0}-${g.h1}`).join(' ') + ' e0=' + e0 + ' t0=' + t0.toFixed(1);
    const secOf = (p, late) => secs.find(s => late ? p >= s.off && p < s.off + s.len : p > s.off && p <= s.off + s.len) || (late ? secs[secs.length - 1] : secs[0]);
    const S = secOf(L.p0, true);
    // tidspunkter for ordenes begyndelse i dette vers (bruges til at vælge næste vindue)
    const cs = secs.find(s => s.role === 'cur');
    const wordTimes = () => {
      const out = [];
      for (const sg of segs) cs.f.spans.forEach(([a], k) => { const hi = sg.at.get(cs.off + a); if (hi != null && hi < times.length - 1) out.push([times[hi], k]); });
      return out.sort((x, y) => x[0] - y[0]);
    };
    if (S.role === 'prev') {
      // læser et tidligere vers igen
      if (L.p1 - L.p0 < 10 || L.p0 !== S.off || L.p1 - S.off < S.f.spans[Math.min(1, S.f.spans.length - 1)][1]) return null;
      { const Pp = P.slice(L.p0, L.p1), Hh = H.slice(L.h0, L.h1), len = Math.max(Pp.length, Hh.length); if (len < 14 || C.distance(Pp, Hh) > 0.25 * len) return null;
        const h = Index.fold(Hh).c, own = Index.local(Index.fold(cs.f.phonemes).c, h).score; if (own > Index.local(Index.fold(Pp).c, h).score - 3) return null; } // kun når det tydeligt er det vers, der læses igen
      const from = id; this.passStart = 0; this.cur = S.id; this.anchor = times[L.h0] - 0.1; this.wt = []; this.pos = 0; this.next = 0;
      for (const v of [S.id, from]) this.keep(this.verse(v), times[L.h0] - 0.15);
      this.enter(S.id);
      return { ev: { type: 'back', from, to: S.id }, rest: L.h0 };
    }
    if (S.role !== 'cur') return null;
    // passer det hørte ikke godt nok til verset (fx et andet vers, eller noget helt andet), bedømmes intet
    { const Pp = P.slice(L.p0, L.p1), Hh = H.slice(L.h0, L.h1), d = C.distance(Pp, Hh), len = Math.max(Pp.length, Hh.length);
      const expected = L.kind === 'start' && start[L.p0] === 0 && L.h0 < 4;
      const stray = this.next === 0 && !this.wt.length && at == null && L.p0 > cs.off && Pp.length < 8; // et par lyde midt i et vers, der ikke er begyndt på: støj eller en bemærkning, ikke oplæsning
      const far = fresh && L.p0 > cs.off && L.p0 >= cs.off + (cs.f.spans[reach + 1] || [INF])[0]; // begynder midt i et vers: kræver et længere, tydeligt stykke
      if (len < 4 || d > 0.35 * len || stray || (!expected && Pp.length < 10) || (far && (Pp.length < 18 || d > 0.25 * len))) { this.dbg = (this.dbg || '') + ' usikker'; return null; } }
    const sp = cs.f.spans, nW = sp.length, aya = cs.aya;
    const loc = p => p - cs.off;
    const mid = k => (times[k - 1] + times[k]) / 2, tA = L.h0 > 0 ? mid(L.h0) : Math.max(Math.min(t0, times[0] - 0.06), times[0] - 0.4);
    const wordAt = p => { let k = 0; while (k < nW - 1 && sp[k][1] <= p) k++; return k; };
    const p0 = loc(L.p0), s = wordAt(p0), atStart = sp[s][0] === p0;
    const sJ = atStart ? s : s + 1;
    // tilbage: et hop i det hørte, eller vinduet begynder et sted, der ikke passer med, hvor man var på det tidspunkt
    { // heller ikke midt i det hørte må der mangle mere end AHEAD ord i træk
      const e = wordAt(Math.max(0, Math.min(loc(L.p1), cs.len) - 1)), said = k => { let n = 0; for (let j = sp[k][0]; j < sp[k][1]; j++) if (L.hit.has(cs.off + j)) n++; return n >= 0.5 * (sp[k][1] - sp[k][0]); };
      const any = fresh || at != null; let gap = any ? 0 : Math.max(0, s - read);
      for (let k = Math.max(s, any ? 0 : read); k <= e && gap <= AHEAD; k++) gap = said(k) ? 0 : gap + 1;
      if (gap > AHEAD) { this.dbg += ' for langt'; return null; } }
    this.land = null;
    if (at != null || (fresh && s > reach)) this.passStart = s; // ordene før er ikke læst denne gang og tæller ikke som fejl
    const back = s < this.pos - 1 && (L.kind === 'jump' || (L.h0 >= 4 && this.posAt(times[L.h0]) >= s + 2) || (L.h0 < 4 && start[L.p0] > 0));
    const V = this.verse(id);
    if (back) {
      this.passStart = s;
      // forfra / nogle ord tilbage: fejl fra og med ord s bedømmes igen, de grønne ord bliver stående, og ord der blev bedømt
      // ud fra lyd efter at man gik tilbage (fordi appen først troede, man fortsatte), glemmes
      this.keep(V, times[L.h0] - 0.15, s);
      for (const k in V.ev) if (+k >= s) delete V.ev[k];
      this.next = s;
      this.anchor = Math.max(this.anchor, times[L.h0] - 0.3); // det gamle forsøg skal ikke med i næste vindue
      this.wt = this.wt.filter(([tt, k]) => tt < times[L.h0] - 0.3 && k < s);
    }
    const tOf = k => { const hi = L.at.get(cs.off + sp[k][0]); return hi != null ? times[hi] : null; };
    const into = L.p1 - (cs.off + cs.len);
    if (into >= 5) {
      // læst videre ind i næste vers uden pause: bedøm resten af dette vers, og gå videre
      const hN = L.at.get(cs.off + cs.len) ?? L.h1;
      this.judge(id, s, sJ, nW - 1, H.slice(L.h0, hN), probs.slice(L.h0, hN), times.slice(L.h0, hN + 1), true, false, tOf, nW - 1, [tA, hN < H.length ? mid(hN) : Infinity]);
      this.missed(id, this.passStart || 0, nW);
      this.passStart = 0;
      this.cur = id + 1; this.anchor = times[hN] - 0.1; this.wt = []; this.pos = 0; this.next = 0; this.free = false; this.enter(this.cur);
      return { ev: { type: 'advance', from: id, to: id + 1 }, rest: hN };
    }
    const p1 = Math.min(loc(L.p1), cs.len), e = Math.max(s, wordAt(Math.max(0, p1 - 1)));
    const wl = Math.min(sp[e][1] - sp[e][0], ...(final && e < nW - 1 ? C.waqfForms(cs.f.phonemes.slice(...sp[e]), aya.w[e]).map(x => x.length) : [])), reached = p1 - sp[e][0] >= Math.min(wl - 2, Math.ceil(wl * 0.6)); // ordet er (næsten) sagt helt
    this.wt = this.wt.filter(([t]) => t < times[0]).concat(wordTimes());
    this.pos = e;
    const ends = final && e === nW - 1 && p1 - sp[e][0] >= Math.min(wl - 1, Math.max(3, Math.ceil(wl * 0.3))); // pause ved versets sidste ord
    let eJ = final ? (reached || ends ? e : e - 1) : e - 1;
    // passer de sidste to ord dårligt, er appen måske ikke sikker på, hvor man er (man er gået tilbage, eller læser forkert):
    // så venter bedømmelsen af dem, til mere er hørt
    if (!final && e >= 1) {
      const pa = cs.off + sp[e - 1][0], ha = L.at.get(pa);
      if (ha != null) { const Pp = P.slice(pa, L.p1), Hh = H.slice(ha, L.h1); if (C.distance(Pp, Hh) > 0.45 * Math.max(Pp.length, Hh.length)) eJ = e - 2; }
    }
    // ord før dem, der nu bedømmes, som aldrig blev hørt rigtigt (sprunget over eller sagt forkert), tæller som fejl
    if (eJ >= sJ) this.missed(id, this.passStart || 0, sJ, tOf(sJ) - 0.2);
    if (eJ >= sJ) this.next = Math.max(this.next, eJ + 1); // markeringen går kun frem (undtagen når man går tilbage)
    if (eJ >= sJ) this.judge(id, s, sJ, eJ, H.slice(L.h0), probs.slice(L.h0), times.slice(L.h0), final, final && eJ === e, tOf, e, [tA, Infinity]);
    if (ends) {
      this.missed(id, this.passStart || 0, nW);
      this.passStart = 0; this.cur = id + 1 <= maxId ? id + 1 : id; this.anchor = this.at; /* ikke now(): det, der er sagt, mens modellen regnede, hører til næste vers */ this.wt = []; this.pos = 0; this.next = 0; this.free = false; if (this.cur !== id) this.enter(this.cur);
      return { ev: { type: 'advance', from: id, to: this.cur, done: true }, rest: null };
    }
    return { ev: { type: 'pos', id, word: e, from: s }, rest: null };
  }
  missed(id, a, b, t) { // t: lige før ordet efter blev sagt
    const V = this.verse(id), aya = this.cache[id].aya;
    for (let k = a; k < b; k++) if (!V.passed.has(k) && !V.w[k]) {
      if (t != null) V.t[k] = t;
      V.w[k] = { word: aya.w[k], index: k, stop: false, ok: false, madd: [], notes: [{ rule: 'word', severity: 'jali', expected: '', heard: '', pos: null, msg: { da: 'Ordet blev ikke hørt rigtigt.', ar: 'لم تُسمع الكلمة بشكل صحيح' } }] };
    }
  }
  // bedøm ordene sJ..eJ (ord s er med i referencen, men kan være halvt hørt). pausal: læseren stoppede efter eJ
  judge(id, s, sJ, eJ, H, probs, times, final, pausal, tOf, eR = eJ, span = null) { // eR: sidste ord i referencen (det ord, man er i gang med)
    const { aya, f } = this.cache[id], nW = aya.w.length;
    let base = f, a = 0;
    if (pausal) { // pausal form af sidste ord ved et waqf-tegn eller versets slutning
      const bs = aya.b.filter(x => x <= s), b0 = bs.length ? bs[bs.length - 1] : 0, key = b0 + ',' + (eR + 1);
      if (aya.g[key]) { base = C.decodeSeg(aya.g[key], aya.w, b0, eR + 1); a = b0; }
      else if (eR < nW - 1) { // standset et sted uden stoptegn: brug den stop-form, der ligner det hørte mest
        const [z0, z1] = f.spans[eR], pre = f.phonemes.slice(f.spans[s][0], z0), word = f.phonemes.slice(z0, z1); let top = C.distance([...pre, ...word], H), form = null;
        for (const x of C.waqfForms(word, aya.w[eR], this.mode === 'hifz')) { const d = C.distance([...pre, ...x], H); if (d < top) { top = d; form = x; } }
        if (form) base = C.pauseSeg(f, eR, form);
      }
    }
    const ls = s - a, le = eR - a, last = base.spans.length - 1;
    const c0 = base.spans[ls][0], c1 = le === last ? base.phonemes.length : base.spans[le][1];
    const sub = { words: base.words.slice(ls, le + 1), phonemes: base.phonemes.slice(c0, c1), spans: base.spans.slice(ls, le + 1).map(([x, y]) => [x - c0, Math.min(y, c1) - c0]),
      units: base.units.filter(u => u.s >= c0 && u.e <= c1 && u.word >= ls && u.word <= le).map(u => Object.assign({}, u, { s: u.s - c0, e: u.e - c0, word: u.word - ls })) };
    if (le === last) sub.spans[sub.spans.length - 1][1] = sub.phonemes.length;
    const ref = C.join([[sub, s]]);
    if (times.length === H.length) times = times.concat([times[times.length - 1] + 0.1]);
    let out = C.listen(ref, H.join(''), probs, times, { tempo: this.o.tempo || [], minProb: this.o.minP ?? 0.3, minProbJali: this.o.minJ ?? (this.mode === 'hifz' ? HIFZ_MINJ : 0.7), tightJali: this.mode === 'hifz' && this.o.tight !== false });
    const V = this.verse(id);
    const chk = this.mode === 'hifz' && this.fr && span && this.o.verify !== false ? this.verifyWords(ref, H, span, aya, V, s, sJ, eJ, eR, final, le === last) : null;
    for (const x of out) {
      const k = x.index; if (k < sJ || k > eJ) continue;
      if (V.passed.has(k)) continue;
      let y = x;
      if (chk) {
        const c = chk[k - s], notes = x.notes.filter(n => n.rule === 'word');
        if (!notes.length && c) { // samme ord høres i flere overlappende vinduer: gennemsnittet afgør det, ikke det seneste vindue alene
          const e = V.ev[k] || (V.ev[k] = { n: 0, sum: 0, top: 0, note: null }), nt = c.best ? C.verifyNote(c.best) : c.end ? stopNote(c.end.exp, c.end.got) : null;
          e.n++; e.sum += Math.max(-EV_MAX, Math.min(EV_MAX, c.over)); if (nt && c.over >= e.top) { e.top = c.over; e.note = nt; }
          if (e.sum > 0 && e.note) notes.push(e.note);
        }
        y = Object.assign({}, x, { notes, ok: !notes.length, madd: [], doubt: !!(c && c.near) });
      } else if (this.mode === 'hifz') {
        const notes = x.notes.filter(n => hifzErr(n, (final && k === eJ) || x.stop || k === nW - 1));
        if (k === nW - 1 && (final || x.stop) && this.o.stopVowel !== false && !notes.some(n => n.rule === 'vowel')) { const sv = stopVowel(aya.w[k], H, probs); if (sv) notes.push(sv); }
        y = Object.assign({}, x, { notes, ok: !notes.length, madd: [] });
      }
      V.w[k] = y; if (y.ok && !(this.mode === 'hifz' && y.doubt && !final)) V.passed.add(k); // usikkert godkendt: et senere vindue må stadig finde fejlen
      const tk = tOf && tOf(k); if (tk != null) V.t[k] = tk;
    }
    V.heard = H.join(''); V.ref = ref; V.d = Date.now(); V.n = nW;
  }
  // efterprøv ordene sJ..eJ mod lyden (se verify i core.js). span: [fra, til] i sekunder
  verifyWords(ref, H, span, aya, V, s, sJ, eJ, eR, final, pausal) {
    const { lp, F, step, t0 } = this.fr, f0 = Math.max(0, Math.round((span[0] - t0) / step)), f1 = Math.min(F, span[1] === Infinity ? F : Math.round((span[1] - t0) / step));
    const ks = []; for (let k = sJ; k <= eJ; k++) if (!V.passed.has(k)) ks.push(k - s);
    if (!ks.length || f1 - f0 < 10) return {};
    const b = C.boundaries(ref.phonemes, H), NV = C.PHONEMES.length + 1;
    const r = C.verify(lp.subarray(f0 * NV, f1 * NV), f1 - f0, ref, ks, { soft: this.o.soft || 0, pausal, openStart: sJ > s ? ref.spans[0][1] - 1 : 0, openEnd: !(final && eJ === eR), stopAt: final && eJ === eR ? eJ - s : -1, endVowel: final && eJ === aya.w.length - 1 ? endVowel(aya.w[eJ]) : null,
      heardOf: k => H.slice(b[ref.spans[k][0]], b[ref.spans[k][1]]) });
    for (const k in r) r[k].near = Object.keys(C.NEED).some(n => r[k].top[n] > C.NEED[n] + (this.o.soft || 0) - 1);
    return r;
  }
  result(id) { const V = this.V[id]; if (!V) return null; return { out: Object.values(V.w).sort((x, y) => x.index - y.index), passed: [...V.passed], heard: V.heard, ref: V.ref }; }
}
// hifz tæller kun ord-fejl: forkert bogstav eller vokal, et manglende ord. Ikke madd-længde, shadda osv.,
// og ikke hvordan sidste ord udtales ved et stop (waqf: ة→ه, tanwin→alif, vokalen falder væk).
// sidste ord i verset: ved stop (waqf) må vokalen falde væk, men udtaler man en vokal, skal det være den rigtige (fx ٱلْمِيزَانَ, ikke ٱلْمِيزَانُ)
// giver {L: sidste bogstav, exp: vokalen der hører til}, eller null når endelsen ændres ved waqf
function endVowel(word) {
  const m = [...String(word).normalize('NFC')].filter(c => /[\u0621-\u064A\u064B-\u0650]/.test(c));
  let li = -1; for (let i = m.length - 1; i >= 0; i--) if (/[\u0621-\u064A]/.test(m[i])) { li = i; break; }
  if (li < 0) return null;
  const L = m[li], d = m.slice(li + 1);
  if ('اىةءأإآ'.includes(L) || d.includes('\u064B')) return null; // alif, ta marbuta, hamza, tanwin fath: ændres ved waqf
  const exp = d.includes('\u064E') ? 'َ' : d.includes('\u064F') || d.includes('\u064C') ? 'ُ' : d.includes('\u0650') || d.includes('\u064D') ? 'ِ' : null;
  return exp && { L, exp };
}
const V_NAME = { 'َ': ['فتحة', 'fatha (a)'], 'ُ': ['ضمة', 'damma (u)'], 'ِ': ['كسرة', 'kasra (i)'] };
const stopNote = (exp, got) => ({ rule: 'vowel', severity: 'jali', expected: exp, heard: got, pos: null, msg: { da: `Forkert vokal til sidst: ${V_NAME[got][1]} i stedet for ${V_NAME[exp][1]}.`, ar: `حركة خاطئة في آخر الكلمة: ${V_NAME[got][0]} بدل ${V_NAME[exp][0]}` } });
function stopVowel(word, H, probs) {
  const ev = endVowel(word); if (!ev) return null;
  const { L, exp } = ev;
  for (let i = H.length - 2; i >= Math.max(0, H.length - 7); i--) {
    if (H[i] === L && 'َُِ'.includes(H[i + 1]) && (!probs || !probs.length || (probs[i + 1] ?? 1) >= 0.8)) {
      return H[i + 1] === exp ? null : stopNote(exp, H[i + 1]);
    }
  }
  return null;
}
const AHEAD = 5; // så mange glemte ord må der springes over i et vers
const EV_MAX = 6; // så ét vindue ikke kan afgøre det alene
const HIFZ_MINJ = 0.7; // hifz: en tydelig ordfejl tæller, også når modellen ikke er helt sikker på nabo-lydene
const MARK = new Set(['ڇ', 'ـ', 'ۜ', 'ؙ', '۪', 'ٲ']);
const SOFT = new Set(['ا', 'ه', 'ۥ', 'ۦ', 'ء', 'َ', 'ُ', 'ِ', 'ت', 'ن']);
function hifzErr(n, atStop) {
  if (n.rule === 'word' || n.rule === 'vowel') return !(n.rule === 'vowel' && atStop);
  if (!['letter', 'dropped', 'added'].includes(n.rule)) return false;
  const chs = [...String(n.expected || '') + String(n.heard || '')];
  if (chs.every(c => MARK.has(c) || 'َُِ'.includes(c)) && chs.some(c => MARK.has(c))) return false; // qalqala-ekko hørt som en kort vokal o.l., ikke et bogstav
  if (chs.every(c => ['ا', 'ۥ', 'ۦ', 'َ', 'ُ', 'ِ'].includes(c))) return false;
  if (atStop && chs.every(c => SOFT.has(c))) return false;
  return true;
}

const api = { Resampler, Vad, Tracker, Index, align, matchFrom, hifzErr };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Track = api;
})(typeof self !== 'undefined' ? self : this);
