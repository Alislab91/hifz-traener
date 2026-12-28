// Tajwid-prøve: lyd -> Whisper log-mel -> HisnLabs tajweed-v2 (ONNX) -> fonetisk skrift -> regler pr. ord.
// Reglerne er en JavaScript-oversættelse af imam.py fra HisnLabs/tajweed-v2 (Apache-2.0).
(function (root) {
'use strict';
const PHONEMES = ['ء','ب','ت','ث','ج','ح','خ','د','ذ','ر','ز','س','ش','ص','ض','ط','ظ','ع','غ','ف','ق','ك','ل','م','ن','ه','و','ي','ا','ۦ','ۥ','َ','ُ','ِ','۪','ـ','ٲ','ڇ','ں','۾','ۜ','ؙ'];
const SR = 16000, NFFT = 400, HOP = 160, NMEL = 80, LEAD = Math.round(SR * 0.4);

// ---------- Whisper log-mel (som faster_whisper.FeatureExtractor, padding=0) ----------
let MELF = null, COS = null, SIN = null, WIN = null;
function melFilters() {
  const nb = NFFT / 2 + 1, f = new Float32Array(NMEL * nb);
  const fft = []; for (let i = 0; i < nb; i++) fft.push(i * SR / NFFT);
  const maxMel = 45.245640471924965, fsp = 200 / 3, minLogHz = 1000, minLogMel = minLogHz / fsp, ls = Math.log(6.4) / 27;
  const fr = [];
  for (let i = 0; i < NMEL + 2; i++) {
    const m = maxMel * i / (NMEL + 1);
    fr.push(m >= minLogMel ? minLogHz * Math.exp(ls * (m - minLogMel)) : fsp * m);
  }
  for (let m = 0; m < NMEL; m++) {
    const en = 2 / (fr[m + 2] - fr[m]);
    for (let k = 0; k < nb; k++) {
      const lo = -(fr[m] - fft[k]) / (fr[m + 1] - fr[m]);
      const up = (fr[m + 2] - fft[k]) / (fr[m + 2] - fr[m + 1]);
      f[m * nb + k] = Math.max(0, Math.min(lo, up)) * en;
    }
  }
  return f;
}
function initMel() {
  if (MELF) return;
  MELF = melFilters();
  const nb = NFFT / 2 + 1;
  WIN = new Float32Array(NFFT);
  for (let n = 0; n < NFFT; n++) WIN[n] = 0.5 - 0.5 * Math.cos(2 * Math.PI * n / NFFT);
}
// hurtig 400-punkts FFT (blandet radix 2·2·2·2·5·5) i stedet for en direkte DFT: ca. 20 gange hurtigere
let FW = null;
function fftRec(re, im, off, stride, n, oRe, oIm, oOff, tw) {
  if (n === 1) { oRe[oOff] = re[off]; oIm[oOff] = im[off]; return; }
  const p = n % 2 === 0 ? 2 : 5, m = n / p;
  for (let r = 0; r < p; r++) fftRec(re, im, off + r * stride, stride * p, m, oRe, oIm, oOff + r * m, tw);
  const tRe = new Float64Array(p), tIm = new Float64Array(p), step = NFFT / n;
  for (let k = 0; k < m; k++) {
    for (let r = 0; r < p; r++) { tRe[r] = oRe[oOff + r * m + k]; tIm[r] = oIm[oOff + r * m + k]; }
    for (let q = 0; q < p; q++) {
      const kk = k + q * m; let sr = 0, si = 0;
      for (let r = 0; r < p; r++) {
        const idx = ((r * kk) % n) * step, c = tw[0][idx], s_ = tw[1][idx];
        sr += tRe[r] * c + tIm[r] * s_; si += tIm[r] * c - tRe[r] * s_;
      }
      oRe[oOff + kk] = sr; oIm[oOff + kk] = si;
    }
  }
}
const fRe = new Float64Array(NFFT), fIm = new Float64Array(NFFT), gRe = new Float64Array(NFFT), gIm = new Float64Array(NFFT);
function fftPow(fr, mag) {
  if (!FW) { FW = [new Float64Array(NFFT), new Float64Array(NFFT)]; for (let i = 0; i < NFFT; i++) { FW[0][i] = Math.cos(2 * Math.PI * i / NFFT); FW[1][i] = Math.sin(2 * Math.PI * i / NFFT); } }
  for (let i = 0; i < NFFT; i++) { fRe[i] = fr[i]; fIm[i] = 0; }
  fftRec(fRe, fIm, 0, 1, NFFT, gRe, gIm, 0, FW);
  for (let k = 0; k < mag.length; k++) mag[k] = gRe[k] * gRe[k] + gIm[k] * gIm[k];
}
// audio: Float32Array 16 kHz. Giver {data: Float32Array [80 * T], T}
function logMel(audio) {
  initMel();
  const L = audio.length, pad = NFFT / 2, nb = NFFT / 2 + 1;
  const x = new Float32Array(L + 2 * pad);
  x.set(audio, pad);
  for (let i = 1; i <= pad; i++) { x[pad - i] = audio[Math.min(i, L - 1)]; x[pad + L - 1 + i] = audio[Math.max(0, L - 1 - i)]; }
  let T = Math.floor(L / HOP);              // sidste stft-ramme droppes, som i Whisper
  T = Math.min(3000, T - (T % 2));
  const out = new Float32Array(NMEL * T), fr = new Float32Array(NFFT), mag = new Float32Array(nb);
  let mx = -Infinity;
  for (let t = 0; t < T; t++) {
    const o = t * HOP;
    for (let n = 0; n < NFFT; n++) fr[n] = x[o + n] * WIN[n];
    fftPow(fr, mag);
    for (let m = 0; m < NMEL; m++) {
      let s = 0; const base = m * nb;
      for (let k = 0; k < nb; k++) s += MELF[base + k] * mag[k];
      const v = Math.log10(Math.max(s, 1e-10));
      out[m * T + t] = v; if (v > mx) mx = v;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i], mx - 8) + 4) / 4;
  return { data: out, T };
}

// ---------- model: hør ----------
// run(melData, T) -> Promise<{lp: Float32Array [F*43], F}>
async function hear(audio, run) {
  const a = new Float32Array(audio.length + 2 * LEAD); a.set(audio, LEAD);
  const { data, T } = logMel(a);
  const { lp, F } = await run(data, T);
  const V = PHONEMES.length + 1, step = a.length / SR / F;
  const ids = new Int32Array(F);
  for (let t = 0; t < F; t++) { let bi = 0, bv = -Infinity; for (let v = 0; v < V; v++) { const z = lp[t * V + v]; if (z > bv) { bv = z; bi = v; } } ids[t] = bi; }
  let out = '', probs = [], times = [], prev = 0, last = -1;
  for (let t = 0; t < F; t++) {
    const i = ids[t];
    if (i !== prev && i !== 0) { out += PHONEMES[i - 1]; probs.push(Math.exp(lp[t * V + i])); times.push((t + 0.5) * step - LEAD / SR); }
    if (i !== 0) last = t;
    prev = i;
  }
  times.push(last >= 0 ? (last + 1) * step - LEAD / SR : 0);
  return { heard: out, probs, times, lp, F, step, lead: LEAD / SR };
}

// ---------- Levenshtein (som python-Levenshtein) ----------
function chars(s) { return Array.from(s); }
function distance(a, b) {
  const n = a.length, m = b.length; let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return prev[m];
}
function editops(a, b) {
  // fælles præfiks/suffiks fjernes først, som i rapidfuzz
  let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const A = a.slice(p, a.length - s), B = b.slice(p, b.length - s), n = A.length, m = B.length;
  const D = []; for (let i = 0; i <= n; i++) { D.push(new Int32Array(m + 1)); D[i][0] = i; }
  for (let j = 0; j <= m; j++) D[0][j] = j;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++)
    D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1));
  const ops = []; let i = n, j = m;
  while (i > 0 || j > 0) {
    // samme rækkefølge som python-Levenshtein: slet, erstat, indsæt, ens
    if (i && D[i][j] === D[i - 1][j] + 1) { ops.push(['delete', i - 1 + p, j + p]); i--; }
    else if (i && j && A[i - 1] !== B[j - 1] && D[i][j] === D[i - 1][j - 1] + 1) { ops.push(['replace', i - 1 + p, j - 1 + p]); i--; j--; }
    else if (j && D[i][j] === D[i][j - 1] + 1) { ops.push(['insert', i + p, j - 1 + p]); j--; }
    else { i--; j--; }
  }
  return ops.reverse();
}
function opcodes(a, b) {
  const ops = editops(a, b), res = []; let si = 0, di = 0, k = 0;
  while (k < ops.length) {
    const [t, sp, dp] = ops[k];
    if (si < sp || di < dp) { res.push(['equal', si, sp, di, dp]); si = sp; di = dp; }
    const s0 = si, d0 = di;
    while (k < ops.length && ops[k][0] === t && ops[k][1] === si && ops[k][2] === di) {
      if (t !== 'insert') si++;
      if (t !== 'delete') di++;
      k++;
    }
    res.push([t, s0, si, d0, di]);
  }
  if (si < a.length || di < b.length) res.push(['equal', si, a.length, di, b.length]);
  return res;
}

// ---------- referencen (forudberegnet med quran-transcript) ----------
const KINDS = ['madd', 'qalqalah', 'ikhfa', 'iqlab', 'ghunnah', 'idgham_ghunnah', 'shadda', 'idgham'];
const RULES = ['', 'NormalMaddRule', 'MonfaselMaddRule', 'MottaselMaddRule', 'MottaselMaddPauseRule', 'LazemMaddRule', 'AaredMaddRule', 'LeenMaddRule', 'BadalMadd', 'LeenHamzaMadd'];
function decodeSeg(g, words, a, b) {
  const [ph, sp, us] = g;
  const spans = []; for (let i = 0; i < sp.length; i += 2) spans.push([sp[i], sp[i + 1]]);
  const units = us.map(u => ({ s: u[0], e: u[1], kind: KINDS[u[2]], word: u[3], golden: u[4],
    allowed: [0, 1, 2, 3, 4, 5, 6].filter(x => u[5] & (1 << x)), rule: RULES[u[6]], char: u[7] }));
  return { words: words.slice(a, b), phonemes: chars(ph), spans, units };
}
function join(parts) {
  const r = { words: [], phonemes: [], spans: [], units: [], index: [], ends: [], stops: [], restarts: [] };
  for (const [x, a] of parts) {
    const o = r.phonemes.length, w0 = r.words.length;
    r.words.push(...x.words); x.words.forEach((_, k) => r.index.push(a + k));
    x.spans.forEach(([s, e]) => r.spans.push([s + o, e + o]));
    x.units.forEach(u => r.units.push(Object.assign({}, u, { s: u.s + o, e: u.e + o, word: u.word + w0 })));
    r.phonemes.push(...x.phonemes);
    r.ends.push(r.words.length - 1); r.restarts.push(a);
  }
  r.stops = r.ends.slice(0, -1).map(e => r.index[e]);
  return r;
}
// Hvor stoppede og genoptog læseren? (som imam.recited, men kun ved waqf-tegnene, hvor referencen er beregnet)
function recited(aya, heard, margin = 3, back = 1) {
  const H = chars(heard), cache = {};
  const ref = (a, b) => cache[a + ',' + b] || (cache[a + ',' + b] = decodeSeg(aya.g[a + ',' + b], aya.w, a, b));
  const cost = phr => distance([].concat(...phr.map(([a, b]) => ref(a, b).phonemes)), H);
  const B = aya.b, n = aya.w.length;
  let phr = [[0, n]], best = cost(phr);
  for (;;) {
    let bc = Infinity, bn = null;
    phr.forEach(([a, b], i) => {
      B.filter(k => k > a && k < b).forEach(k => {
        const ki = B.indexOf(k);
        for (let q = Math.max(B.indexOf(a), ki - back); q <= ki; q++) {
          const j = B[q]; if (j >= b) continue;
          const c = phr.slice(0, i).concat([[a, k], [j, b]], phr.slice(i + 1));
          const v = cost(c); if (v < bc) { bc = v; bn = c; }
        }
      });
    });
    if (!bn || bc > best - margin) break;
    best = bc; phr = bn;
  }
  return join(phr.map(([a, b]) => [ref(a, b), a]));
}

// ---------- imam.listen ----------
const LONG = new Set(['ا', 'ۥ', 'ۦ']), HARAKAT = new Set(['َ', 'ُ', 'ِ']), ONSET = 3;
const TIME_SIX = 8.3, TIME_FIVE = 7.0;
const MADDN = {
  NormalMaddRule: ['المد الطبيعي', 'naturlig madd'], MonfaselMaddRule: ['المد المنفصل', 'madd munfasil'],
  MottaselMaddRule: ['المد المتصل', 'madd muttasil'], MottaselMaddPauseRule: ['المد المتصل وقفا', 'madd muttasil ved stop'],
  LazemMaddRule: ['المد اللازم', 'madd lazim'], AaredMaddRule: ['المد العارض للسكون', 'madd ʿarid (ved stop)'],
  LeenMaddRule: ['مد اللين', 'madd lin'], BadalMadd: ['مد البدل', 'madd badal'], LeenHamzaMadd: ['مد اللين المهموز', 'madd lin før hamza'],
};
const AR_N = { 2: 'حركتان', 3: 'ثلاث حركات', 4: 'أربع حركات', 5: 'خمس حركات', 6: 'ست حركات' };
const counts = (n, l) => l === 'ar' ? (n ? (AR_N[n] || n + ' حركات') : 'بلا مد') : (n ? n + ' takter' : 'ingen madd');
const VOWEL = { 'َ': ['فتحة', 'a (fatha)'], 'ُ': ['ضمة', 'u (damma)'], 'ِ': ['كسرة', 'i (kasra)'] };
const T = {
  madd_short: ['{name}: {heard} بدل {want}', '{name} for kort: {heard} i stedet for {want}'],
  madd_long: ['{name}: {heard} بدل {want}', '{name} for lang: {heard} i stedet for {want}'],
  madd_missing: ['{name}: المد محذوف', '{name} mangler: vokalen skal forlænges'],
  madd_added: ['مد زائد في غير موضعه', 'en vokal er forlænget, hvor der ikke er madd'],
  madd_uneven: ['{name}: سوِّ بين المدود ({lens})', '{name}: hold samme længde hver gang ({lens})'],
  ghunnah_short: ['الغنة ناقصة: أطِل الغنة حركتين', 'ghunna for kort: hold næselyden i 2 takter'],
  ikhfa_izhar: ['إخفاء: أظهرتَ النون، والصواب إخفاؤها مع الغنة', 'ikhfaʾ: nun blev udtalt tydeligt; skjul den med ghunna'],
  ikhfa_short: ['إخفاء: الغنة قصيرة', 'ikhfaʾ: ghunnaen er for kort'],
  iqlab_missed: ['إقلاب: تُقلب النون ميمًا مخفاة مع الغنة', 'iqlab: nun bliver til en skjult mim med ghunna før ب'],
  idgham_missed: ['إدغام: أظهرتَ النون، والصواب إدغامها في {letter}', 'idgham: nun blev udtalt; den skal smelte ind i {letter}'],
  idgham_ghunnah_short: ['إدغام بغنة: الغنة ناقصة', 'idgham med ghunna: ghunnaen mangler'],
  shadda_missing: ['الشدة على {letter} غير ظاهرة', 'shadda på {letter} blev ikke udtalt'],
  qalqalah_missing: ['القلقلة غير ظاهرة على {letter}', 'qalqala mangler på {letter}: lad den give genlyd'],
  letter: ['نطقتَ {heard} بدل {want}', 'udtalte {heard} i stedet for {want}'],
  vowel: ['الحركة: {heard} بدل {want}', 'forkert vokal: {heard} i stedet for {want}'],
  dropped: ['سقط حرف: {want}', 'en lyd faldt ud: {want}'],
  added: ['زيادة: {heard}', 'en lyd for meget: {heard}'],
  word_missing: ['لم تُقرأ هذه الكلمة', 'ordet blev ikke hørt'],
};
// de særlige lydtegn vises som almindelige bogstaver: ۥ ۦ = lang و/ي, ں = skjult nun, ۾ = iqlab-mim, ڇ = qalqala
const PRETTY = { 'ۥ': 'و', 'ۦ': 'ي', 'ں': 'ن', '۾': 'م', 'ڇ': '', 'ٲ': 'ا', '۪': '', 'ـ': '', 'ۜ': '', 'ؙ': '' };
const pretty = s => { const t = [...s].map(c => PRETTY[c] ?? c).join(''); return t || s; };
function msg(kind, k) {
  if (['letter', 'dropped', 'added'].includes(kind)) for (const x of ['want', 'heard']) if (typeof k[x] === 'string') k[x] = '«' + pretty(k[x]) + '»';
  const out = {};
  ['ar', 'da'].forEach((l, li) => {
    out[l] = T[kind][li].replace(/\{(\w+)\}/g, (_, x) => { const v = k[x]; return v && typeof v === 'object' ? v[l] : v; });
  });
  return out;
}
const nameL = r => ({ ar: MADDN[r][0], da: MADDN[r][1] });
function stripLen(s) {
  const o = []; for (const c of s) { if (o.length && o[o.length - 1] === c) continue; o.push(c); }
  return o.filter(c => !LONG.has(c) && !'ںڇ۾'.includes(c)).join('');
}
function boundaries(ref, heard) {
  const b = new Array(ref.length + 1).fill(0);
  for (const [tag, i1, i2, j1, j2] of opcodes(ref, heard))
    for (let k = i1; k <= i2; k++) b[k] = j1 + (i2 > i1 ? Math.round((k - i1) * (j2 - j1) / (i2 - i1)) : 0);
  b[ref.length] = heard.length;
  return b;
}
function run_(heard, a, b, c) {
  let k = -1; for (let x = a; x < b; x++) if (heard[x] === c) { k = x; break; }
  if (k < 0) return [0, a, a];
  let s = k, e = k; while (s > 0 && heard[s - 1] === c) s--; while (e < heard.length && heard[e] === c) e++;
  return [e - s, s, e];
}
function dur(heard, times, s, e) {
  const a = s && HARAKAT.has(heard[s - 1]) ? times[s - 1] : times[s];
  return Math.max(0, times[Math.min(e, times.length - 1)] - a);
}
function tempoOf(ref, heard, b, times, tempo) {
  if (!times || times.length !== heard.length + 1) return null;
  const ends = new Set(ref.ends && ref.ends.length ? ref.ends : [ref.words.length - 1]);
  let nat = [];
  for (const u of ref.units) if (u.kind === 'madd' && u.rule === 'NormalMaddRule' && !ends.has(u.word)) {
    const [n, s, e] = run_(heard, Math.max(0, b[u.s] - 1), Math.min(heard.length, b[u.e] + 1), u.char);
    if (n >= 1 && n <= 3) nat.push(dur(heard, times, s, e));
  }
  nat = nat.filter(d => d > 0.08 && d < 2.0);
  if (tempo) { tempo.push(...nat); tempo.splice(0, Math.max(0, tempo.length - 40)); }
  const src = nat.length >= 2 ? nat : (tempo && tempo.length >= 3 ? tempo : []);
  if (!src.length) return null;
  const srt = src.slice().sort((x, y) => x - y);
  return srt[Math.floor(srt.length / 2)] / 2;
}
function listen(ref, heardStr, probs, times, opt = {}) {
  const minProb = opt.minProb ?? 0.3, jaliThr = opt.minProbJali ?? 0.7, tempo = opt.tempo || null;
  const P = ref.phonemes, heard = chars(heardStr.replace(/ /g, ''));
  const b = boundaries(P, heard);
  const notes = ref.words.map(() => []), covered = new Array(P.length).fill(false);
  let pos = null, span = [0, 0];
  const unsure = (hs, he, thr) => {
    if (!probs || !probs.length) return false;
    const seg = probs.slice(Math.max(0, hs - 1), Math.min(probs.length, he + 1));
    return seg.length > 0 && Math.min(...seg) < (thr ?? minProb);
  };
  const doubt = ref.words.map(() => false); // en mulig fejl, som modellen var for usikker på til at melde
  const add = (w, rule, sev, exp, got, kind, k = {}) => {
    if (unsure(span[0], span[1])) { if (sev === 'jali') doubt[w] = true; return; }
    notes[w].push({ rule, severity: sev, expected: exp, heard: got, pos, msg: msg(kind, k) });
  };
  const count = (arr, a, z, c) => { let n = 0; for (let i = Math.max(0, a); i < Math.min(arr.length, z); i++) if (arr[i] === c) n++; return n; };
  const moreNun = (u, hs, he) => count(heard, hs - 2, he, 'ن') > count(P, u.s - 2, u.e, 'ن');
  const has = (arr, a, z, c) => count(arr, a, z, c) > 0;
  const maddSeen = {}, maddHeard = ref.words.map(() => []);
  const unit = tempoOf(ref, heard, b, times, tempo);
  for (const u of ref.units) {
    for (let x = u.s; x < u.e; x++) covered[x] = true;
    const hs = b[u.s], he = b[u.e];
    pos = u.s; span = [hs, he];
    if (u.kind === 'madd') {
      let [n, rs, re] = run_(heard, Math.max(0, hs - 1), Math.min(heard.length, he + 1), u.char);
      if (u.rule.startsWith('Leen') && n > 0) n += 1;
      const sym = n; let allowed = u.allowed, shown = n ? (n <= 3 ? 2 : n <= 5 ? 4 : 6) : 0;
      if (unit && (n === 4 || n === 5)) {
        const tc = dur(heard, times, rs, re) / unit;
        n = tc >= TIME_SIX ? 6 : tc >= TIME_FIVE ? 5 : 4;
        shown = tc >= TIME_SIX ? 6 : 4;
      }
      const near = allowed.reduce((p, a) => Math.abs(a - n) < Math.abs(p - n) ? a : p, allowed[0]);
      (maddSeen[u.rule] = maddSeen[u.rule] || []).push([u.word, sym]);
      if (shown && u.rule !== 'NormalMaddRule') maddHeard[u.word].push({ rule: u.rule, heard: shown, name: nameL(u.rule) });
      if (n === 0 && !u.rule.startsWith('Leen')) add(u.word, u.rule, 'jali', u.golden, 0, 'madd_missing', { name: nameL(u.rule) });
      else if (Math.abs(n - near) > 1 && !unsure(hs, he)) {
        const want = allowed.includes(u.golden) ? u.golden : near;
        notes[u.word].push({ rule: u.rule, severity: 'khafi', expected: allowed, heard: n, pos: u.s,
          msg: msg(n > near ? 'madd_long' : 'madd_short', { name: nameL(u.rule), heard: { ar: counts(n, 'ar'), da: counts(n, 'da') }, want: { ar: counts(want, 'ar'), da: counts(want, 'da') } }) });
      }
    } else if (u.kind === 'qalqalah') {
      if (!has(heard, hs - 1, he + 1, 'ڇ')) add(u.word, 'qalqalah', 'khafi', 'ڇ', '', 'qalqalah_missing', { letter: u.s ? P[u.s - 1] : '' });
    } else if (u.kind === 'ikhfa') {
      const [n] = run_(heard, hs, Math.max(he, hs + 1), 'ں');
      if (n === 0 && has(heard, hs, he + 1, 'ن')) add(u.word, 'ikhfa', 'khafi', u.golden, 0, 'ikhfa_izhar');
      else if (n && n < u.golden - 1) add(u.word, 'ikhfa', 'khafi', u.golden, n, 'ikhfa_short');
    } else if (u.kind === 'iqlab') {
      if (!has(heard, hs - 1, he + 1, '۾')) add(u.word, 'iqlab', 'khafi', u.golden, 0, 'iqlab_missed');
    } else if (u.kind === 'ghunnah' || u.kind === 'idgham_ghunnah') {
      const [n] = run_(heard, Math.max(0, hs - 1), Math.min(heard.length, he + 1), u.char);
      if (u.kind === 'idgham_ghunnah' && u.char !== 'ن' && moreNun(u, hs, he)) add(u.word, 'idgham', 'khafi', u.golden, n, 'idgham_missed', { letter: u.char });
      else if (n < u.golden) add(u.word, u.kind, 'khafi', u.golden, n, u.kind === 'ghunnah' ? 'ghunnah_short' : 'idgham_ghunnah_short');
    } else if (u.kind === 'shadda' || u.kind === 'idgham') {
      const [n] = run_(heard, Math.max(0, hs - 1), Math.min(heard.length, he + 1), u.char);
      if (u.kind === 'idgham' && moreNun(u, hs, he)) add(u.word, 'idgham', 'khafi', 2, n, 'idgham_missed', { letter: u.char });
      else if (n === 1) add(u.word, 'shadda', 'jali', 2, 1, 'shadda_missing', { letter: u.char });
    }
  }
  const OKSET = new Set([...LONG, 'ڇ', 'ں', '۾', 'ن', 'م']);
  for (const [tag, i1, i2, j1, j2] of opcodes(P, heard)) {
    if (tag === 'equal') continue;
    const exp = P.slice(i1, i2).join(''), got = heard.slice(j1, j2).join('');
    if (i2 > i1 && covered.slice(i1, i2).every(Boolean) && (!got || [...got].every(c => exp.includes(c) || OKSET.has(c)))) continue;
    if (tag === 'insert' && ref.units.some(u => u.kind === 'madd' && u.s <= i1 && i1 <= u.e && [...got].every(c => c === u.char))) continue;
    let w = ref.spans.findIndex(([a, z]) => a <= i1 && i1 < z); if (w < 0) w = ref.words.length - 1;
    pos = i1; span = [j1, j2];
    if (i1 < ONSET) continue;
    const ec = stripLen(exp), gc = stripLen(got);
    if (ec === gc) continue;
    if (opt.tightJali ? (j2 > j1 && Math.min(...probs.slice(j1, j2)) < jaliThr) : unsure(j1, j2, jaliThr)) { doubt[w] = true; continue; } // tightJali: kun de hørte fonemer selv, ikke naboerne
    if (tag === 'replace' && ec.length === 1 && gc.length === 1 && HARAKAT.has(ec) && HARAKAT.has(gc)) {
      notes[w].push({ rule: 'vowel', severity: 'jali', expected: exp, heard: got, pos: i1,
        msg: msg('vowel', { want: { ar: VOWEL[ec][0], da: VOWEL[ec][1] }, heard: { ar: VOWEL[gc][0], da: VOWEL[gc][1] } }) });
    } else if (tag === 'replace') add(w, 'letter', 'jali', exp, got, 'letter', { want: exp, heard: got });
    else if (tag === 'delete') {
      if (exp.length === 1 && (LONG.has(exp) || HARAKAT.has(exp))) continue;
      add(w, 'dropped', 'jali', exp, '', 'dropped', { want: exp });
    } else if (tag === 'insert') {
      if (i1 === 0 || i1 === P.length) continue;
      if ([...got].every(c => LONG.has(c))) { if (got.length >= 2) add(w, 'madd_added', 'khafi', '', got, 'madd_added'); continue; }
      if (got.length === 1 && HARAKAT.has(got)) continue;
      add(w, 'added', 'jali', '', got, 'added', { heard: got });
    }
  }
  ref.spans.forEach(([a, z], k) => {
    if (z > a && b[z] - b[a] <= Math.max(0, Math.floor((z - a) / 4)))
      notes[k] = [{ rule: 'word', severity: 'jali', expected: P.slice(a, z).join(''), heard: heard.slice(b[a], b[z]).join(''), pos: a, msg: msg('word_missing', {}) }];
  });
  for (const [rule, seen] of Object.entries(maddSeen)) {
    if (['MonfaselMaddRule', 'MottaselMaddRule', 'AaredMaddRule', 'BadalMadd'].includes(rule) && seen.length >= 2) {
      const lens = seen.map(x => x[1]).filter(Boolean);
      if (lens.length && Math.max(...lens) - Math.min(...lens) >= 2) {
        const avg = Math.round(lens.reduce((s, x) => s + x, 0) / lens.length);
        const w = seen.reduce((p, x) => Math.abs(x[1] - avg) > Math.abs(p[1] - avg) ? x : p)[0];
        notes[w].push({ rule: rule + ':uneven', severity: 'khafi', expected: 'same', heard: lens, pos: null, msg: msg('madd_uneven', { name: nameL(rule), lens: lens.join(' / ') }) });
      }
    }
  }
  const idx = ref.index || ref.words.map((_, k) => k), ends = ref.ends || [];
  return ref.words.map((w, k) => ({ word: w, index: idx[k], stop: ends.slice(0, -1).includes(k), ok: !notes[k].length, doubt: doubt[k] && !notes[k].length, notes: notes[k], madd: maddHeard[k] }));
}

// ---------- efterprøvning af hvert ord (hifz) ----------
// I stedet for at stole på det ene bedste gæt spørges der: passer lyden bedre med en forkert udtale af ordet end med den rigtige?
// Svaret er en log-kvotient mellem to CTC-sandsynligheder. Lat regner den rigtige udtale igennem én gang; swap() giver derefter
// billigt sandsynligheden, når et lille stykke udskiftes.
const NV = PHONEMES.length + 1, IX = {}; PHONEMES.forEach((c, i) => { IX[c] = i + 1; });
const NEG = -Infinity;
const ladd = (a, b) => a > b ? (b === NEG ? a : a + Math.log1p(Math.exp(b - a))) : (a === NEG ? b : b + Math.log1p(Math.exp(a - b)));
class Lat {
  // lp: F * NV log-sandsynligheder; P: fonem-numre; openStart: må begynde inde i de første openStart fonemer; openEnd: må slutte hvor som helst
  constructor(lp, F, P, openStart = 0, openEnd = false) {
    const n = P.length, S = 2 * n + 1, A = new Float64Array(F * S).fill(NEG), B = new Float64Array(F * S).fill(NEG);
    Object.assign(this, { lp, F, P, n, S, A, B, openEnd });
    const em = (t, s) => lp[t * NV + (s & 1 ? P[s >> 1] : 0)];
    for (let s = 0; s <= Math.min(S - 1, 2 * openStart + 1); s++) A[s] = em(0, s);
    for (let t = 1; t < F; t++) for (let s = 0, o = t * S, q = o - S; s < S; s++) {
      let v = A[q + s]; if (s > 0) v = ladd(v, A[q + s - 1]);
      if (s > 1 && (s & 1) && P[s >> 1] !== P[(s >> 1) - 1]) v = ladd(v, A[q + s - 2]);
      A[o + s] = v + em(t, s);
    }
    for (let s = openEnd ? 0 : S - 2; s < S; s++) B[(F - 1) * S + s] = 0;
    for (let t = F - 2; t >= 0; t--) for (let s = 0, o = t * S, q = o + S; s < S; s++) {
      let v = B[q + s] + em(t + 1, s); if (s < S - 1) v = ladd(v, B[q + s + 1] + em(t + 1, s + 1));
      if ((s & 1) && s < S - 2 && P[s >> 1] !== P[(s >> 1) + 1]) v = ladd(v, B[q + s + 2] + em(t + 1, s + 2));
      B[o + s] = v;
    }
    let tot = NEG; for (let s = 0; s < S; s++) if (A[(F - 1) * S + s] > NEG && B[(F - 1) * S + s] === 0) tot = ladd(tot, A[(F - 1) * S + s]);
    this.tot = tot;
    this.at = new Float64Array(n); // hvornår hvert fonem omtrent siges (ramme)
    for (let i = 0; i < n; i++) { let w = 0, x = 0; for (let t = 0; t < F; t++) { const g = Math.exp(A[t * S + 2 * i + 1] + B[t * S + 2 * i + 1] - tot); w += g; x += g * t; } this.at[i] = w > 1e-6 ? x / w : (i ? this.at[i - 1] : 0); }
  }
  // log-sandsynligheden, når fonemerne i..j (uden j) udskiftes med Q
  swap(i, j, Q, R = 50) {
    const { A, B, S, F, lp, P, n } = this, m = Q.length;
    const t0 = Math.max(0, Math.floor(this.at[Math.max(0, i - 1)] - R)), t1 = Math.min(F - 1, Math.ceil(this.at[Math.min(n - 1, j)] + R));
    const pv = i > 0 ? P[i - 1] : 0, nx = j < n ? P[j] : 0;
    const g = t => t < 0 ? NEG : A[t * S + 2 * i], h = t => t < 0 || i === 0 ? NEG : A[t * S + 2 * i - 1];
    let st = new Float64Array(2 * m + 1).fill(NEG), ns = new Float64Array(2 * m + 1).fill(NEG);
    let tot = !m && i === 0 && j < n ? lp[nx] + B[2 * j + 1] : NEG;
    for (let t = t0; t <= t1; t++) {
      for (let s = 1; s <= 2 * m; s++) {
        let v = st[s];
        if (s > 1) v = ladd(v, st[s - 1]); else { v = ladd(v, g(t - 1)); if (Q[0] !== pv) v = ladd(v, h(t - 1)); if (t === 0 && i === 0) v = 0; }
        if ((s & 1) && s > 2 && Q[s >> 1] !== Q[(s >> 1) - 1]) v = ladd(v, st[s - 2]);
        ns[s] = v + lp[t * NV + (s & 1 ? Q[s >> 1] : 0)];
      }
      [st, ns] = [ns, st];
      if (j < n && t + 1 < F) {
        let v;
        if (m) { v = st[2 * m]; if (Q[m - 1] !== nx) v = ladd(v, st[2 * m - 1]); } else { v = g(t); if (pv !== nx) v = ladd(v, h(t)); }
        tot = ladd(tot, v + lp[(t + 1) * NV + nx] + B[(t + 1) * S + 2 * j + 1]);
      }
    }
    if (j === n || (this.openEnd && t1 === F - 1)) { // slutter her: resten er stilhed
      let v = m ? ladd(st[2 * m], st[2 * m - 1]) : ladd(g(t1), h(t1));
      for (let t = t1 + 1; t < F; t++) v += lp[t * NV];
      tot = ladd(tot, v);
    }
    return tot;
  }
}
const LONGOF = { 'َ': 'ا', 'ُ': 'ۥ', 'ِ': 'ۦ' }, NASAL = new Set(['ن', 'م', 'ں', '۾']);
const CONS = PHONEMES.slice(0, 28), WEAK_END = new Set(['ه', 'ت', 'ا', 'ء', 'ن']);
// hvor meget bedre den forkerte udtale skal passe, før ordet er rødt. Modellen er trænet på rigtige oplæsninger og gætter helst
// på den rigtige tekst; derfor er kravet lavt, hvor forvekslinger er sjældne (vokaler, tanwin), og højere, hvor lyde ligner hinanden
const NEED = { vowel: -0.75, tanwin: -1.25, novowel: 5, letter: 4, gone: 4, word: 5, endvowel: 1.25 };
// sådan kan et ord lyde, når man standser efter det (waqf): endelsen falder væk, -an bliver til langt a, og ة til h.
// w: ordets lyde midt i oplæsningen, hvor tanwin og n kan være gledet over i næste ord (idgham, ikhfa, iqlab); text: ordet, som det skrives.
// loose: også med endelsen udtalt (det er ikke rigtig waqf, men heller ikke et forkert ord)
const GLIDE = new Set(['', 'ن', 'ں', '۾', 'و', 'ي', 'ر', 'ل', 'م']);
function waqfForms(w, text, loose) {
  const m = [...String(text || '')].filter(c => /[\u0621-\u063A\u0641-\u0652]/.test(c)), tan = m.some(c => c >= '\u064B' && c <= '\u064D'), end = m[m.length - 1] || '', o = [];
  const last = m.filter(c => c < '\u064B' && !'اى'.includes(c)).pop() || '', bare = end < '\u064B' || end === '\u0652'; // bare: ordet slutter med et bogstav uden vokal
  if (tan && w[w.length - 1] === 'ِ' && w[w.length - 2] === 'ن') w = w.slice(0, -1); // -uni foran et ord med ٱ
  const n = w.length; let h = n - 1; while (h >= 0 && !HARAKAT.has(w[h]) && !LONG.has(w[h])) h--; // den sidste vokal
  const tail = [...new Set(w.slice(h + 1))].join(''), v = w.slice(0, h + 1), add = x => { if (x.length > 1) o.push(x); };
  if (h < 1) return o;
  if (!tan && bare) { // det sidste bogstav er gledet over i næste ord: مِن، هُم، أَنفُسَكُم مِّن
    if ('اى'.includes(end)) { if (tail === '' && w[h] === 'َ') { add([...v, 'ا', 'ا']); if (last === 'و') add([...v, 'و']); } else if (tail === '' && w[h] === 'ُ' && last === 'و') add([...v, 'ۥ', 'ۥ']); else if (tail === '' && HARAKAT.has(w[h])) add([...v, last]); }
    else if (tail === '' && w[h] === 'ِ' && last === 'ي') add([...v, 'ۦ', 'ۦ']);
    else if (GLIDE.has(tail) && tail !== last && HARAKAT.has(w[h])) add([...v, last]);
  } else if (HARAKAT.has(w[h]) && (tail === '' || (tan && GLIDE.has(tail)))) {
    const e = w.slice(0, h), c = w[h - 1];
    if (tan && w[h] === 'َ' && last !== 'ة') add([...v, 'ا', 'ا']); else add(c === 'ت' && last === 'ة' ? [...e.slice(0, -1), 'ه'] : e);
    if (c === 'و' && w[h - 2] === 'ُ') add([...e.slice(0, -1), 'ۥ', 'ۥ']); else if (c === 'ي' && w[h - 2] === 'ِ') add([...e.slice(0, -1), 'ۦ', 'ۦ']); // هُوَ، هِيَ
    if (loose) { if (c === 'ت') { add(e); add([...e.slice(0, -1), 'ه']); } if (tan) { add(e); add([...v, 'ن']); } if (tail) add(v); }
    for (const x of o.slice()) if ('قطبجد'.includes(x[x.length - 1])) add([...x, 'ڇ']);
  } else if (h === n - 1 && (w[h] === 'ۥ' || w[h] === 'ۦ') && last === 'ه') { // ...hu/hi med lang vokal
    let j = n; while (j && LONG.has(w[j - 1])) j--; if (w[j - 2] === 'ه') add(w.slice(0, j - 1));
  }
  return o;
}
// et stykke af verset, der slutter med ord k i stop-form f (når læseren standser et sted uden stoptegn)
function pauseSeg(seg, k, f) {
  const [a, z] = seg.spans[k], old = seg.phonemes.slice(a, z); let same = 0; while (same < f.length && f[same] === old[same]) same++;
  return { words: seg.words.slice(0, k + 1), phonemes: [...seg.phonemes.slice(0, a), ...f], spans: [...seg.spans.slice(0, k), [a, a + f.length]], units: seg.units.filter(u => u.e <= a + same) };
}
// ref: {phonemes, spans, words}; ks: de ord (i ref), der skal bedømmes; heardOf(k): hvad modellen skrev for ordet; stopAt: ordet, læseren standsede efter; pausal: sidste ord i ref er allerede i stop-form
function verify(lp, F, ref, ks, o = {}) {
  let ph = ref.phonemes, spans = ref.spans, L = new Lat(lp, F, ph.map(c => IX[c]), o.openStart || 0, !!o.openEnd);
  const out = {}, soft = o.soft || 0;
  // var der en pause efter ordet? Så må endelsen falde væk (waqf), også midt i et vers
  const paused = k => {
    if (k === o.stopAt) return true;
    const z = ref.spans[k][1]; if (z >= ph.length) return false;
    let run = 0; for (let t = Math.floor(L.at[Math.max(0, z - 3)]); t <= Math.min(F - 1, L.at[z]); t++) { let q = true; for (let v = 1; v < NV; v++) if (lp[t * NV + v] > lp[t * NV]) { q = false; break; } run = q ? run + 1 : 0; if (run >= 15) return true; }
    return false;
  };
  // er der standset efter et ord, sammenlignes der med ordets stop-form, hvis den passer bedst: "misk" og ikke "miskuw" (som i miskuw-wa...)
  const stops = spans.map((_, k) => paused(k)), P2 = [], S2 = []; let nyt = false;
  spans.forEach(([a, z], k) => {
    let w = ph.slice(a, z);
    if (stops[k] && !(o.pausal && k === spans.length - 1)) { let top = L.tot; for (const f of waqfForms(w, ref.words && ref.words[k], true)) { const v = L.swap(a, z, f.map(c => IX[c])); if (v > top) { top = v; w = f; nyt = true; } } }
    S2.push([P2.length, P2.length + w.length]); P2.push(...w);
  });
  if (nyt) { ph = P2; spans = S2; L = new Lat(lp, F, ph.map(c => IX[c]), o.openStart || 0, !!o.openEnd); }
  for (const k of ks) {
    const [a, z] = spans[k], stop = stops[k]; let best = null, top = {};
    const t = (kind, i, j, Q, got, ok = 0) => {
      const r = L.swap(i, j, Q.map(q => IX[q])) - L.tot - ok; if (!(top[kind] >= r)) top[kind] = r;
      const over = r - NEED[kind] - soft; if (over > 0 && (!best || over > best.over)) best = { over, r, kind, i, want: ph.slice(i, j).join(''), got };
    };
    for (let i = a; i < z;) {
      const c = ph[i]; let j = i + 1; while (j < ph.length && ph[j] === c) j++;
      if (HARAKAT.has(c)) {
        let e = j; while (e < ph.length && ph[e] === LONGOF[c]) e++;
        if (stop && e === j && (j === z || (j === z - 1 && ph[j] === 'ن'))) break; // endelsen (vokal eller tanwin) ved et stop
        // en lang vokal kan være læst kortere end i referencen; længden tæller ikke i hifz, så begge vokaler prøves i flere længder
        const len = [...new Set([0, 2, e - j])].filter(x => x < e - j), ok = Math.max(L.tot, ...len.map(x => L.swap(i, e, [c, ...Array(x).fill(LONGOF[c])].map(y => IX[y])))) - L.tot;
        for (const q of HARAKAT) if (q !== c) for (const x of [...len, e - j]) t('vowel', i, e, [q, ...Array(x).fill(LONGOF[q])], q, ok);
        if (e === j) { t('novowel', i, j, [], ''); if (j < ph.length && !NASAL.has(ph[j])) t('tanwin', j, j, ['ن'], 'ن'); }
        i = e; continue;
      }
      if (IX[c] <= 28 && j - i < 3) {
        const end = stop && j >= z;
        for (const q of CONS) if (q !== c && !(NASAL.has(c) && NASAL.has(q)) && !(end && WEAK_END.has(c) && WEAK_END.has(q))) t('letter', i, j, Array(j - i).fill(q), q);
        if (!end && !(i === 0 && c === 'ء')) t('gone', i, j, [], '');
      }
      i = j;
    }
    let hw = o.heardOf && o.heardOf(k); // et helt andet ord: prøv det, modellen selv hørte
    if (hw && (stop || z >= ph.length)) { hw = hw.slice(); while (hw.length > 2 && (HARAKAT.has(hw[hw.length - 1]) || LONG.has(hw[hw.length - 1])) && hw[hw.length - 1] !== ph[z - 1]) hw.pop(); } // læst videre: endelsen er ikke med i referencen
    if (hw && hw.length >= 2 && ![ph.slice(a, z), ref.phonemes.slice(...ref.spans[k])].some(w => stripLen(w) === stripLen(hw))) t('word', a, z, hw, hw.join(''));
    let end = null; // versets sidste ord: vokalen må falde væk, men udtaler man en vokal, skal det være den rigtige
    if (o.endVowel && k === spans.length - 1 && !best) {
      const tail = q => Math.max(...[[q], [q, LONGOF[q], LONGOF[q]], [q, 'ن']].map(Q => L.swap(z, z, Q.map(c => IX[c])))), ok = Math.max(L.tot, tail(o.endVowel.exp));
      for (const q of HARAKAT) if (q !== o.endVowel.exp) { const r = tail(q) - ok; if (!(top.endvowel >= r)) top.endvowel = r; if (r > NEED.endvowel + soft && (!end || r > end.r)) end = { r, got: q, exp: o.endVowel.exp }; }
    }
    let over = -99; for (const n in top) over = Math.max(over, top[n] - NEED[n] - soft); // over 0: en forkert udtale passer klart bedre
    out[k] = { best, top, end, over };
  }
  return out;
}
// Hvor meget ligner det hørte ordet? 1: samme konsonanter i samme rækkefølge, 0: intet til fælles. Lyde, der ofte forveksles, tæller næsten som ens.
// Under OTHER er det et andet ord end det, der står
const ALIKE = ['طتدج', 'ضدظذز', 'صسزثش', 'قكغخ', 'حهخ', 'ءعه', 'لنرم'], OTHER = 0.85;
function likeness(want, heard) {
  const bone = p => { let q = [...p].map(c => c === 'ں' ? 'ن' : c).filter((c, i, a) => c !== a[i - 1] && PHONEMES.indexOf(c) >= 0 && PHONEMES.indexOf(c) < 28); return q; };
  let a = bone(want), b = bone(heard); if (a.length > 3 && b.length > 2 && a[0] === 'ل' && b[0] === 'ل') { a = a.slice(1); b = b.slice(1); } // bestemt artikel siger ikke noget om ordet
  if (!a.length || !b.length) return a.length === b.length ? 1 : 0;
  const D = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    const s = a[i - 1] === b[j - 1] ? 1 : ALIKE.some(g => g.includes(a[i - 1]) && g.includes(b[j - 1])) ? 0.75 : 0;
    D[i][j] = Math.max(D[i - 1][j], D[i][j - 1], D[i - 1][j - 1] + s);
  }
  return 2 * D[a.length][b.length] / (a.length + b.length);
}
function verifyNote(b) {
  if (b.kind === 'vowel') { const e = [...b.want][0]; return { rule: 'vowel', severity: 'jali', expected: e, heard: b.got, pos: b.i, msg: msg('vowel', { want: { ar: VOWEL[e][0], da: VOWEL[e][1] }, heard: { ar: VOWEL[b.got][0], da: VOWEL[b.got][1] } }) }; }
  const kind = b.kind === 'tanwin' ? 'added' : b.kind === 'novowel' || b.kind === 'gone' ? 'dropped' : 'letter';
  const k = kind === 'added' ? { heard: b.got } : kind === 'dropped' ? { want: b.want } : { want: b.want, heard: b.got };
  return { rule: kind, severity: 'jali', expected: kind === 'added' ? '' : b.want, heard: kind === 'dropped' ? '' : b.got, pos: b.i, sure: true, other: b.kind === 'word' && likeness(b.want, b.got) < OTHER, msg: msg(kind, k) };
}

const api = { likeness, Lat, IX, waqfForms, pauseSeg, verify, verifyNote, NEED, stripLen, boundaries, PHONEMES, logMel, hear, distance, editops, opcodes, recited, listen, decodeSeg, join, SR };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Tajwid = api;
})(typeof self !== 'undefined' ? self : this);
