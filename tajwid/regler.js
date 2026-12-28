/* Siden "Tajwed-regler": stoptegn, farver og regler med eksempler fra Koranen, der kan høres.
   Regler.html(Q) giver indholdet. Eksemplerne farves af farver.js, så de altid passer med siderne i appen. */
(function (root) {
  'use strict';
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const draw = (t, cols) => root.Tegn.svg(t, cols) || esc(t);
  // arabiske bogstaver midt i teksten, alle i samme farve: a('ل ر', 's')
  const a = (t, k) => `<span class="ra" dir="rtl">${t.split(' ').map(x => draw(x, k ? k.repeat([...x].length) : '')).join(' ')}</span>`;
  const N = k => `${a('نۡ', k)} eller tanwin (${a('ـٗ ـٖ ـٞ', k)})`; // n uden vokal

  const STOP = [
    { t: 'ۘ', f: '#c8323c', n: 'Du skal stoppe', d: 'Fortsætter du, kan betydningen blive forkert.' },
    { t: 'ۗ', f: '#cc6a00', n: 'Bedst at stoppe', d: 'Du må også gerne fortsætte.' },
    { t: 'ۛ', f: '#d2925a', n: 'Stop kun ét af stederne', d: 'Tegnet står to steder tæt på hinanden. Stopper du ved det ene, skal du ikke stoppe ved det andet.' },
    { t: 'ۜ', f: '#d9b25f', n: 'Kort pause', d: 'Hold en lille pause uden at trække vejret (sakt).', only: 5 },
    { t: 'ۚ', f: '#7fb288', n: 'Stop eller fortsæt', d: 'Begge dele er lige godt.' },
    { t: 'ۖ', f: '#5ba069', n: 'Bedst at fortsætte', d: 'Du må også gerne stoppe.' },
    { t: 'ۙ', f: '#3f8551', n: 'Stop ikke her', d: 'Tegnet findes i nogle mushaffer, men ikke i teksten i denne app.' },
  ];
  const RULES = () => [
    { h: 'Nasallyd', k: 'g', c: 'Grøn' },
    { k: 'g', n: 'Ghunna', v: [104, 8], d: `${a('نّ', 'g')} og ${a('مّ', 'g')} siges med en lyd gennem næsen, som holdes i 2 tællinger. En tælling er cirka den tid, det tager at strække en finger.` },
    { k: 'g', n: 'Ikhfa (n gemmes)', v: [105, 4], d: `${N('g')} siges ikke tydeligt, men som en let nasallyd, når et af disse bogstaver følger: ${a('ت ث ج د ذ ز س ش ص ض ط ظ ف ق ك', 'g')}. Det samme gælder ${a('مۡ', 'g')} før ${a('ب')}.` },
    { k: 'g', n: 'Idgham med nasallyd', v: [106, 4], d: `${N()} smelter sammen med det næste ord, når det begynder med ${a('يـ ن م و', 'g')}. Nasallyden ligger på det grønne bogstav. Det samme sker, når ${a('مۡ')} møder ${a('مّ', 'g')}.` },
    { k: 'g', n: 'Iqlab (n bliver til m)', v: [69, 4], d: `${N()} siges som et m med nasallyd, når ${a('ب')} følger. Det vises med et lille grønt ${a('م', 'g')} over eller under ordet.` },
    { h: 'Siges ikke', k: 's', c: 'Grå' },
    { k: 's', n: 'Idgham uden nasallyd', v: [112, 4], d: `${N('s')} siges slet ikke, når ${a('ل')} eller ${a('ر')} følger. Du går direkte til det næste bogstav.` },
    { k: 's', n: 'Stumme bogstaver', v: [91, 1], d: `Bogstaver, der skrives, men ikke siges. Det er for eksempel ${a('ٱ', 's')} inde i en sætning, ${a('ل', 's')} foran et solbogstav og ${a('ا', 's')} efter ${a('و')} sidst i et ord.` },
    { h: 'Udtale af bogstavet', k: 'q', c: 'Lyseblå og mørkeblå' },
    { k: 'q', n: 'Qalqala (ekko)', v: [112, 3], d: `${a('ق ط ب ج د', 'q')} får et lille ekko, når de ingen vokal har, eller når du stopper på dem.` },
    { k: 't', n: 'Tafkhim (tung lyd)', v: [112, 2], d: `${a('خ ص ض غ ط ق ظ', 't')} siges tungt og fyldigt. Det samme gælder ${a('ر', 't')} med a- eller u-lyd og ${a('ل', 't')} i Allah, når der er a- eller u-lyd før.` },
    { h: 'Madd: hvor længe vokalen trækkes', k: 'm', c: 'Guld, orange, pink og mørk lilla' },
    { k: 'm', n: 'Madd i 2 tællinger', v: [100, 6], d: `De små tegn ${a('ـٰـ ۥ ۦ', 'm')} er lange vokaler, der er let at overse. De almindelige lange vokaler ${a('ا و يـ')} trækkes også 2 tællinger, men er sorte.` },
    { k: 'o', n: 'Madd i 2, 4 eller 6 tællinger', v: [1, 2], d: `Den lange vokal (eller ${a('وۡ يۡـ')} efter a-lyd) lige før det sidste bogstav, når du stopper ved et stoptegn eller sidst i verset. Vælg én længde, og brug den hele vejen.` },
    { k: 'w', n: 'Madd i 4 eller 5 tællinger', v: [110, 1], d: `En lang vokal lige før hamza ${a('ء')}, i samme ord eller først i det næste. Den har en bølge over sig: ${a('آ', 'w')}.` },
    { k: 'l', n: 'Madd i 6 tællinger', v: [69, 1], d: `En lang vokal lige før et bogstav med shadda eller sukun, og i bogstaverne, som nogle surahs begynder med, for eksempel ${a('الٓمٓ', 'l')}.` },
  ];
  const PLAY = '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path class="on" d="M10 8.2v7.6l6-3.8z"/><path class="off" d="M10 8.5v7M14 8.5v7" stroke-width="2.2" stroke-linecap="round"/></svg>';

  function verse(Q, [s, v]) {
    const t = Q[s - 1][2][v - 1], f = root.Farver.farver(t); let o = 0, h = '';
    for (const w of t.split(/([ \u2009]+)/)) { const n = [...w].length; h += w.trim() ? draw(w, f.slice(o, o + n).join('')) : ' '; o += n; }
    return h;
  }
  function html(Q) {
    const all = Q.map(s => s[2].join(' ')).join(' ');
    const count = x => x.only || all.split(x.t).length - 1;
    return '<h4>Stoptegn</h4><ul class="rs">'
      + STOP.map(x => { const n = count(x); return `<li><i style="background:${x.f}">${root.Tegn.icon(x.t, x.z || 26) || esc('ـ' + x.t)}</i><div><b>${x.n}</b><span>${x.d}</span></div><em>${n ? n.toLocaleString('da-DK') + ' gange' : ''}</em></li>`; }).join('')
      + '</ul>'
      + RULES().map(x => x.h ? `<h4>${x.h}<small>${x.c}</small></h4>`
        : `<section class="rr"><div class="rh"><i class="f-${x.k}"></i><b>${x.n}</b><button type="button" class="pl" data-v="${x.v.join(':')}" aria-label="Hør eksemplet til ${esc(x.n)}">${PLAY}</button></div><p>${x.d}</p><div class="rx" dir="rtl">${verse(Q, x.v)}</div><div class="rv">${esc(Q[x.v[0] - 1][1])} ${x.v.join(':')}</div></section>`).join('');
  }
  root.Regler = { html };
})(typeof self !== 'undefined' ? self : this);
