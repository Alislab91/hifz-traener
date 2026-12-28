// Tajwed-farver: finder farven på hvert tegn i et vers ud fra mushaffens skrift (Hafs, Uthmani-tekst, quran.json).
// Farver og regler følger den trykte tajwed-mushaf:
//   s grå: udtales ikke     g grøn: ghunna (ikhfa, idgham, iqlab, نّ مّ)     t mørkeblå: tykt bogstav     q lyseblå: qalqala
//   l mørkerød: madd 6      w pink: madd 4-5      o orange: madd 2-4-6 før et stop      m gul: madd 2 (de små tegn)
// Resultatet er ét tegn pr. kodepunkt i verset; '.' er almindelig sort.
(function (root) {
'use strict';
const FATHA = '\u064E', DAMMA = '\u064F', KASRA = '\u0650', SHADDA = '\u0651', SUKUN = '\u06E1', MUTE = '\u0652', MADDA = '\u0653', DAGGER = '\u0670';
const TAN_A = '\u064B\u0657', TAN_U = '\u064C\u065E', TAN_I = '\u064D\u0656', TANWIN = TAN_A + TAN_U + TAN_I, OPEN = '\u0657\u065E\u0656', IQLAB = '\u06E2\u06ED';
const STOP = '\u06D6\u06D7\u06D8\u06DA\u06DB', SIGN = STOP + '\u06D9\u06DE\u06E9';
const HEAVY = 'خصضغطقظ', QALQALA = 'قطبجد', IKHFA = 'تثجدذزسشصضطظفقك', HAMZA = 'ءأإؤئ';
const SMALL_WAW = '\u06E5', SMALL_YA = '\u06E6', SMALL_YA_HIGH = '\u06E7', SMALL_NOON = '\u06E8', TATWEEL = '\u0640', HAMZA_ABOVE = '\u0654', HAMZA_BELOW = '\u0655';
const MARK = /\p{M}/u;

// verset som bogstaver med hver deres tegn: { c, i, m: [[tegn, plads]], w: ord nr., stop }
function letters(cs) {
  const U = []; let w = 0;
  cs.forEach((c, i) => {
    const u = U[U.length - 1];
    if (/\s/.test(c)) { if (u) w = u.w + 1; return; }
    if (SIGN.includes(c)) { if (u && STOP.includes(c)) u.stop = true; return; }
    if (MARK.test(c)) { if (u) u.m.push([c, i]); return; }
    U.push({ c, i, m: [], w, stop: false });
  });
  U.forEach((u, k) => { u.first = !k || U[k - 1].w !== u.w; u.last = !U[k + 1] || U[k + 1].w !== u.w; });
  if (U.length) U[U.length - 1].stop = U[U.length - 1].end = true;
  return U;
}

function farver(text) {
  const cs = [...text], out = new Array(cs.length).fill('.'), U = letters(cs);
  const has = (u, set) => !!u && u.m.some(([c]) => set.includes(c));
  const bare = u => !!u && !u.m.length;
  const vowel = u => has(u, FATHA + TAN_A) ? 'a' : has(u, DAMMA + TAN_U) ? 'u' : has(u, KASRA + TAN_I) ? 'i' : '';
  const letter = (u, f, over) => { // bogstavet og dets vokaltegn; tanwin, lille alif og lille meem har deres egen farve
    if (over || out[u.i] === '.') out[u.i] = f;
    for (const [c, i] of u.m) if (!(TANWIN + IQLAB + DAGGER + MADDA).includes(c) && (over || out[i] === '.')) out[i] = f;
  };
  const marks = (u, set, f) => { for (const [c, i] of u.m) if (set.includes(c)) out[i] = f; };

  // ٱللَّه: lam nr. 2 er tyk efter fatha og damma
  const allah = k => { // k = lam med shadda i Allahs navn
    const a = U[k], b = U[k - 1], h = U[k + 1];
    if (!a || a.c !== 'ل' || !has(a, SHADDA) || !b || b.c !== 'ل' || !h || h.c !== 'ه' || a.w !== b.w || h.w !== a.w) return false;
    if (has(h, SUKUN) || has(a, KASRA + DAMMA + DAGGER)) return false;
    return h.last || (U[k + 2].c === 'م' && has(U[k + 2], SHADDA));
  };
  const maddLetter = (k) => { // trækker bogstavet den foregående vokal?
    const u = U[k], p = U[k - 1]; if (!u || !p || p.w !== u.w && !u.first) return false;
    if (u.first || has(u, FATHA + DAMMA + KASRA + SUKUN + SHADDA + TANWIN + MUTE + '\u06E0' + HAMZA_ABOVE)) return false;
    if (u.c === 'ا') return has(p, FATHA) && !has(u, DAGGER);
    if (u.c === 'و') return has(p, DAMMA) && !has(u, DAGGER);
    if (u.c === 'ي' || u.c === 'ى') return has(p, KASRA) && !has(u, DAGGER);
    return false;
  };

  for (let k = 0; k < U.length; k++) {
    const u = U[k], n = U[k + 1], p = U[k - 1];

    // bogstaver, der skrives, men ikke udtales
    if (has(u, MUTE)) { letter(u, 's', true); continue; }
    if (u.c === '\u0671' && !u.first) { if (!(n && n.c === 'ل' && allah(k + 2))) letter(u, 's'); }
    if (u.c === 'ل' && bare(u) && n && n.w === u.w && has(n, SHADDA) && !allah(k + 1) && p && (p.c === '\u0671' || p.c === 'ل')) letter(u, 's');
    if (has(u, DAGGER) && (u.c === 'و' || (u.c === 'ى' && !u.last && !has(p, '\u065C'))) && !vowel(u) && !has(u, SHADDA)) letter(u, 's');

    if (u.c === 'ي' && (has(u, HAMZA_BELOW) || bare(u) && n && n.w === u.w && n.c === 'ي' && has(n, SHADDA))) out[u.i] = 's'; // تِلۡقَآيِٕ, بِأَييِّكُمُ
    if (u.c === 'ص' && has(u, '\u06DC') && n && n.c === 'ط') out[u.i] = 's'; // وَيَبۡصُۜطُ læses med س

    // نۡ og tanwin
    const tan = has(u, TANWIN), nq = has(u, IQLAB);
    if (nq && !(U[k + 1] ? U[k + 1].end && U[k + 1].c === 'ا' : true)) { marks(u, IQLAB, 'g'); if (u.c === 'ن' && !vowel(u)) out[u.i] = 's'; }
    if (tan && has(u, OPEN) || u.c === 'ن' && bare(u) && !u.stop || has(u, SMALL_NOON) && !vowel(u)) {
      let q = k + 1; if (tan && has(u, TAN_A)) while (U[q] && U[q].w === u.w) q++;
      const x = U[q], f = !x ? '' : x.c === 'ن' && !tan ? '' : 'يومن'.includes(x.c) ? 'sg' : 'لر'.includes(x.c) ? 's' : IKHFA.includes(x.c) ? 'g' : '';
      if (f) { if (tan) marks(u, TANWIN, f[0]); else { letter(u, f[0]); marks(u, SMALL_NOON, f[0]); } }
      if (f === 'sg') letter(x, 'g');
    }
    // مۡ før ب, og نّ مّ
    if (u.c === 'م' && bare(u) && !u.stop && n && n.c === 'ب' && n.w !== u.w) letter(u, 'g');
    if ('نم'.includes(u.c) && has(u, SHADDA) && k) letter(u, 'g');
    // bogstav, der smelter sammen med det næste: قَد تَّ, بَسَطتَ
    if (bare(u) && !u.stop && n && has(n, SHADDA) && u.c !== n.c && 'تدذطثبقكل'.includes(u.c) && !(p && p.c === '\u0671') && out[u.i] === '.') letter(u, 's');

    // qalqala: med sukun, eller sidst før et stop
    if (QALQALA.includes(u.c) && (has(u, SUKUN) || (u.stop && !has(u, TAN_A)))) letter(u, 'q');

    // tykke bogstaver
    if (HEAVY.includes(u.c) && out[u.i] !== 's') letter(u, 't');
    if (u.c === 'ر' && heavyRa(k)) letter(u, 't');
    if (allah(k) && soundBefore(k) !== 'i') letter(u, 't');
  }

  // vokalen lige før bogstav k, også hen over ordgrænsen (efter et stop begynder man forfra med ٱ = a)
  function soundBefore(k) {
    for (let j = k - 1; j >= 0; j--) {
      const u = U[j]; if (u.stop) return ''; if (has(u, TANWIN)) return 'i'; // tanwin + ٱ læses med kasra
      const v = vowel(u); if (v) return v; if (has(u, DAGGER)) return 'a';
      if (has(u, SUKUN)) return 'i';
    }
    return '';
  }
  // er ر tyk? Sidst før et stop læses den uden vokal, så dér afgør lyden før
  function heavyRa(k) {
    const u = U[k], p = U[k - 1], n = U[k + 1], v = vowel(u);
    if (has(u, '\u065C')) return false; // مَجۡرٜىٰهَا
    if (u.stop && p && p.w === u.w && !has(u, TAN_A)) {
      if ('يى'.includes(p.c) && !vowel(p) && !has(p, DAGGER)) return false;
      for (let j = k - 1; j >= 0 && U[j].w === u.w; j--) { const x = vowel(U[j]); if (x) return x !== 'i'; if (has(U[j], DAGGER)) return true; }
      return true;
    }
    if (v === 'i') return false;
    if (v || has(u, DAGGER + SHADDA) || !p) return true;
    if (p.c === '\u0671') return true; // ٱرۡجِعُوٓاْ
    if (vowel(p) !== 'i') return true;
    return !!(n && n.w === u.w && HEAVY.includes(n.c) && vowel(n) !== 'i');
  }

  // madd
  for (let k = 0; k < U.length; k++) {
    const u = U[k];
    const small = u.c === SMALL_WAW || u.c === SMALL_YA, dag = has(u, DAGGER), high = has(u, SMALL_YA_HIGH) && !(U[k + 1] && U[k + 1].c === 'ي');
    const next = U.slice(k + 1).find(x => !(x.c === 'ا' && has(x, MUTE)) && !(x.c === TATWEEL && !x.m.length));
    const letterless = U.every(x => x.w !== u.w || !vowel(x)); // الٓمٓ, يسٓ: bogstavernes navne trækkes 6
    const paint = f => {
      if (small) out[u.i] = f;
      if (dag) marks(u, DAGGER, f);
      if (high) marks(u, SMALL_YA_HIGH, f);
      if (!small && !dag && !high || dag && u.c === 'ى' && u.last) out[u.i] = f;
      marks(u, MADDA, f);
    };
    const badal = u.c === 'أ' && has(u, MADDA); // أٓ er almindelig madd 2
    if (has(u, MADDA) && !badal) {
      const h = next && (HAMZA.includes(next.c) || has(next, HAMZA_ABOVE + HAMZA_BELOW));
      if (letterless) paint('l'); else if (next) paint(h ? 'w' : 'l');
      continue;
    }
    const finalYa = u.c === 'ى' && u.last;
    if (dag && !finalYa || high || small && !u.end) paint('m');
    // sidste madd før et stop: ـُونَ, ـِيمٌ, ـَاتٖ, og bløde وۡ يۡ som i قُرَيۡشٍ
    const e = U[k + 1], leen = 'وي'.includes(u.c) && has(u, SUKUN) && vowel(U[k - 1]) === 'a' && !u.first;
    if (e && e.w === u.w && e.last && e.stop && !has(e, (e.c === 'ة' ? '' : TAN_A) + DAGGER + MUTE) && !maddLetter(k + 1) && e.c !== SMALL_WAW && e.c !== SMALL_YA && (dag || high || small || badal || maddLetter(k) || leen)) {
      if (badal) marks(u, MADDA, 'o'); else paint('o');
      if (leen) marks(u, SUKUN, 'o');
    }
  }
  return out;
}

const api = { farver };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Farver = api;
})(typeof self !== 'undefined' ? self : this);
