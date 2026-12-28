/* Tegner Koran-ord som SVG med skriften KFGQPC HAFS (fonts/KFGQPC-Hafs.ttf, uændret).
   Hvorfor ikke bare farvet tekst? En browser giver små tegn (vokaler, lille alif, lille meem) samme farve
   som bogstavet, de står på. I mushaffen har de tit deres egen farve. HarfBuzz (hb/, MIT) former ordet,
   og her får hvert tegn farven fra farver.js.
   Tegn.load(fontUrl) -> Promise. Tegn.svg(ord, farver) -> SVG-tekst, eller null hvis skriften ikke er klar. */
(function (root) {
  'use strict';
  const EM = 2048, SAJDA = 0x06E4;
  const SRC = root.document && root.document.currentScript ? root.document.currentScript.src : '';
  let hb = null, font = null;
  const glyphs = new Map(), shapes = new Map(), svgs = new Map();

  // Glyffer, der dækker flere tegn på én gang: hvilken del (kontur) hører til hvilket tegn i gruppen. Resten hører til det første.
  const PART = {
    291: { 0: 1, 2: 1 }, 293: { 1: 1, 2: 1 },
    580: { 2: 2, 3: 1, 4: 2 }, 583: { 3: 1, 1: 2, 2: 3 }, 584: { 2: 1, 1: 2 }, 585: { 1: 1, 2: 2, 3: 3 },
    586: { 3: 1, 2: 2, 4: 2 }, 587: { 1: 1, 2: 2, 3: 2 }, 588: { 2: 1, 1: 2 }, 589: { 4: 1, 3: 2 }, 590: { 2: 1, 1: 2 }, 591: { 2: 1, 1: 2 },
    592: { 2: 1, 1: 2, 4: 2 }, 593: { 4: 2, 2: 1, 3: 1 }, 594: { 2: 2, 0: 1, 1: 1 }, 595: { 1: 1, 2: 2, 3: 2 }, 596: { 1: 1, 2: 2, 3: 2, 4: 3 },
    597: { 3: 1, 2: 2, 4: 2 }, 598: { 0: 1 }, 599: { 2: 1 }, 600: { 5: 2, 3: 1, 4: 1 }, 601: { 3: 2, 4: 1 }, 602: { 1: 1, 2: 2, 3: 3, 4: 3 },
    609: { 5: 1, 4: 2, 2: 4, 3: 5 }, 610: { 2: 1, 3: 3, 4: 4, 5: 5, 0: 6 }, 615: { 0: 1, 2: 2, 3: 3, 4: 3 },
    617: { 2: 1, 1: 2, 3: 2 }, 618: { 2: 1, 1: 2, 3: 2 }, 619: { 5: 2, 2: 3, 3: 4, 4: 1 },
  };
  const LLH = 300; // لله i ét stykke: andet lam (det med shadda) skæres ud, så det kan få sin egen farve
  const LAA = 580, LAA_A = 980, LAA_L = 979; // لَأٓ i ét stykke: tegnes med alif og lam hver for sig, så alif kan få sin egen farve
  const isSajda = g => g >= 909 && g <= 923; // hele ord med streg over (sajda)

  // "M x,y L … Q … Z" -> konturer med relative trin, y vendt nedad som i SVG
  function parse(d) {
    const out = []; let c = null, X = 0, Y = 0;
    for (const m of d.matchAll(/([MLQZ])([^MLQZ]*)/g)) {
      const n = m[2] ? m[2].trim().split(/[\s,]+/).map(Number) : [];
      if (m[1] === 'M') { c = { x: n[0], y: -n[1], d: '', pts: [[n[0], n[1]]] }; X = n[0]; Y = -n[1]; out.push(c); }
      else if (m[1] === 'Z') c.d += 'z';
      else {
        c.d += m[1].toLowerCase(); const r = [];
        for (let i = 0; i < n.length; i += 2) r.push(n[i] - X, -n[i + 1] - Y);
        c.d += r.join(' ');
        if (m[1] === 'L') c.pts.push([n[0], n[1]]);
        else for (let k = 1; k <= 10; k++) { const t = k / 10, u = 1 - t; c.pts.push([u * u * X + 2 * u * t * n[0] + t * t * n[2], -u * u * Y + 2 * u * t * n[1] + t * t * n[3]]); }
        X = n[n.length - 2]; Y = -n[n.length - 1];
      }
    }
    return out;
  }
  // behold den side af en polygon, hvor f(x, y) >= 0
  function clip(pts, f) {
    const out = [];
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length], a = f(p), b = f(q);
      if (a >= 0) out.push(p);
      if ((a >= 0) !== (b >= 0)) { const t = a / (a - b); out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]); }
    });
    return out;
  }
  function poly(pts, part) {
    let X = Math.round(pts[0][0]), Y = Math.round(-pts[0][1]), d = '';
    const c = { x: X, y: Y, part };
    for (const p of pts.slice(1)) { const x = Math.round(p[0]), y = Math.round(-p[1]); d += `l${x - X} ${y - Y}`; X = x; Y = y; }
    c.d = d + 'z'; return c;
  }
  function glyph(g) {
    let cs = glyphs.get(g); if (cs) return cs;
    cs = parse(font.glyphToPath(g));
    const p = PART[g]; cs.forEach((c, i) => { c.part = (p && p[i]) || 0; const x = c.pts.map(q => q[0]), y = c.pts.map(q => -q[1]); c.box = [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)]; });
    if (g === LLH) {
      const right = p => p[0] - (1075 + (p[1] - 210) * 0.214), left = p => 600 - p[0], o = [];
      cs.forEach(c => {
        const R = clip(c.pts, right), L = clip(c.pts, left), M = clip(clip(c.pts, p => -right(p)), p => -left(p));
        if (R.length > 2) o.push(poly(R, 0)); if (L.length > 2) o.push(poly(L, 0)); if (M.length > 2) o.push(poly(M, 1));
      });
      cs = o;
    }
    if (g === LAA) cs = [...cs.slice(2), ...parse(font.glyphToPath(LAA_A)).map(c => ({ ...c, part: 3 })), ...parse(font.glyphToPath(LAA_L)).map(c => ({ ...c, x: c.x + font.glyphHAdvance(LAA_A), part: 0 }))];
    for (const c of cs) delete c.pts;
    glyphs.set(g, cs); return cs;
  }
  function run(text) {
    const b = new hb.Buffer(); b.addCodePoints([...text].map(c => c.codePointAt(0)));
    b.setClusterLevel(hb.ClusterLevel.CHARACTERS); b.guessSegmentProperties(); hb.shape(font, b);
    let x = 0; const g = b.getGlyphInfosAndPositions().map(i => { const o = { g: i.codepoint, c: i.cluster, x: x + i.xOffset, y: -i.yOffset, a: x, b: x + i.xAdvance }; x += i.xAdvance; return o; });
    return { g, w: x };
  }
  // ordet formet: {g:[{g glyf, c tegnnummer, x, y}], w bredde, bar streg over (sajda)}
  function shape(text) {
    let s = shapes.get(text); if (s) return s;
    s = run(text);
    const j = s.g.find(o => isSajda(o.g));
    if (j) {
      const cs = [...text], k = cs.findIndex(c => c.codePointAt(0) === SAJDA);
      if (k >= 0) {
        cs.splice(k, 1); const from = j.c; s = run(cs.join(''));
        const r = s.g.filter(o => o.c >= from && o.c < k), a = Math.min(...r.map(o => o.a)), b = Math.max(...r.map(o => o.b));
        s.bar = [a - 40, b - a + 80]; s.g.forEach(o => { if (o.c >= k) o.c++; });
      }
    }
    shapes.set(text, s); return s;
  }
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  // --w er ordets bredde i em; siden kan trykke en lang linje lidt sammen med --sx (se fit() i index.html).
  // farver: ét bogstav pr. tegn i ordet ('.' = sort). Klasserne hedder f-<bogstav>.
  function svg(text, cols) {
    if (!font) return null;
    text = text.replace(/\u2009/g, ' ');
    const key = text + '|' + (cols || ''); let r = svgs.get(key); if (r) return r;
    const s = shape(text), by = { '.': '' };
    for (const o of s.g) for (const c of glyph(o.g)) {
      const k = (cols && cols[o.c + c.part]) || '.';
      by[k] = (by[k] || '') + `M${o.x + c.x} ${o.y + c.y}${c.d}`;
    }
    if (s.bar) by['.'] += `M${s.bar[0]}-2148h${s.bar[1]}v99h${-s.bar[1]}z`;
    r = `<svg class="tg" role="img" aria-label="${esc(text)}" viewBox="0 -1024 ${s.w} 1024" preserveAspectRatio="none" style="--w:${+(s.w / EM).toFixed(4)}">`
      + Object.keys(by).filter(k => by[k]).map(k => `<path${k === '.' ? '' : ` class="f-${k}"`} d="${by[k]}"/>`).join('') + '</svg>';
    if (svgs.size > 4000) svgs.clear();
    svgs.set(key, r); return r;
  }
  // et tegn alene (fx stoptegn), skaleret til at fylde sin ramme; det bæres af en streg (ـ), som ikke tegnes
  function icon(mark, size) {
    if (!font) return null;
    let d = ''; const B = [1e9, 1e9, -1e9, -1e9];
    for (const o of shape('ـ' + mark).g) if (o.c > 0) for (const c of glyph(o.g)) {
      d += `M${o.x + c.x} ${o.y + c.y}${c.d}`;
      B[0] = Math.min(B[0], o.x + c.box[0]); B[1] = Math.min(B[1], o.y + c.box[1]); B[2] = Math.max(B[2], o.x + c.box[2]); B[3] = Math.max(B[3], o.y + c.box[3]);
    }
    return `<svg width="${size}" height="${size}" viewBox="${B[0]} ${B[1]} ${B[2] - B[0]} ${B[3] - B[1]}" fill="currentColor" aria-hidden="true"><path d="${d}"/></svg>`;
  }
  let P = null;
  function load(url) {
    return P || (P = (async () => {
      const [m, buf] = await Promise.all([import(new URL('hb/index.mjs', SRC).href), fetch(url).then(r => { if (!r.ok) throw new Error('skrift ' + r.status); return r.arrayBuffer(); })]);
      hb = m; font = new m.Font(new m.Face(new m.Blob(buf)));
    })().catch(e => { P = null; throw e; }));
  }
  root.Tegn = { load, svg, icon, get ready() { return !!font; } };
})(typeof self !== 'undefined' ? self : this);
