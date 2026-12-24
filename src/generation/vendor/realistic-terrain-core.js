// Adapted from realistic-terrain-js, MIT; see public/licenses/realistic-terrain-js.txt.
// Generatore di rilievi realistici. JavaScript puro, deterministico, nessuna dipendenza.
//   creaRilievo(seed, tipo, W, H, metriPerCella) -> Float32Array(W*H) in 0..1, mare a 0,43
//   metri di terra = (e - 0,43) / 0,57 * 650        profondita' = (0,43 - e) / 0,43 * 120
// Idea: non si disegna il rilievo con il rumore, si fa sollevare la terra e la si lascia scavare dall'acqua
// (legge "stream power", soluzione implicita di Braun e Willett 2013), poi frane, ghiacciai o strati di roccia.
const realisticTerrain = (() => {
  'use strict';
  const MARE = 0.43, TOP = 650, FONDO = 120;
  const TIPI = ['continente', 'isole', 'pangea', 'atollo', 'fiordi', 'canyon'];
  const DX = [1, 1, 0, -1, -1, -1, 0, 1], DY = [0, 1, 1, 1, 0, -1, -1, -1], R2 = Math.SQRT2, DD = [1, R2, 1, R2, 1, R2, 1, R2];
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v, lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  function caso(a) { let s = a >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  // Rumore a gradiente; x, y in lunghezze d'onda. fbm in circa -1..1
  function rumore(seed) {
    const r = caso(seed), p = new Uint8Array(512), gx = new Float64Array(256), gy = new Float64Array(256);
    for (let i = 0; i < 256; i++) { p[i] = i; const a = r() * 6.283185307; gx[i] = Math.cos(a); gy[i] = Math.sin(a); }
    for (let i = 255; i > 0; i--) { const j = (r() * (i + 1)) | 0, t = p[i]; p[i] = p[j]; p[j] = t; }
    for (let i = 0; i < 256; i++) p[i + 256] = p[i];
    const n = (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y), u = x - xi, v = y - yi, X = xi & 255, Y = yi & 255, a = p[X] + Y, b = p[(X + 1) & 255] + Y;
      const A = p[a & 255], B = p[b & 255], C = p[(a + 1) & 255], D = p[(b + 1) & 255], s = u * u * u * (u * (u * 6 - 15) + 10), t = v * v * v * (v * (v * 6 - 15) + 10);
      const p1 = gx[A] * u + gy[A] * v, p2 = gx[B] * (u - 1) + gy[B] * v, p3 = gx[C] * u + gy[C] * (v - 1), p4 = gx[D] * (u - 1) + gy[D] * (v - 1);
      const q = p1 + (p2 - p1) * s; return (q + (p3 + (p4 - p3) * s - q) * t) * 1.5;
    };
    return (x, y, o) => { let s = 0, a = 1, m = 0; for (let i = 0; i < o; i++) { s += n(x + i * 17.3, y - i * 9.1) * a; m += a; a *= 0.5; x *= 2.03; y *= 2.03; } return s / m * 1.3; };
  }

  // ---------------------------------------------------------------- griglia, acqua, erosione
  function griglia(w, h, dx) {
    const N = w * h;
    return { w, h, dx, N, z: new Float32Array(N), f: new Float32Array(N), dir: new Int32Array(N), acc: new Float32Array(N), ord: new Int32Array(N), base: new Uint8Array(N), done: new Uint8Array(N), hk: new Float32Array(N + 1), hv: new Int32Array(N + 1), pila: new Int32Array(N), ex: null };
  }
  // Rete irregolare (idea di Cordonnier e altri 2016): ogni nodo e' spostato a caso dentro la sua cella, cosi' fiumi e crinali
  // non si allineano alla griglia. ex[i*8+d] = 1 / distanza vera, in celle, dal vicino d
  function irregolare(G, seed, quanto) {
    const { w, h, N } = G, r = caso(seed), jx = new Float32Array(N), jy = new Float32Array(N), e = new Float32Array(N * 8);
    for (let i = 0; i < N; i++) { jx[i] = (r() - 0.5) * quanto; jy[i] = (r() - 0.5) * quanto; }
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; for (let d = 0; d < 8; d++) { const m = i + DY[d] * w + DX[d], a = DX[d] + jx[m] - jx[i], b = DY[d] + jy[m] - jy[i]; e[i * 8 + d] = 1 / Math.max(0.45, Math.sqrt(a * a + b * b)); } }
    G.ex = e; G.lun = new Float32Array(N).fill(1);
  }
  // Riempimento delle conche (Barnes 2014: coda di priorita' piu' pila per le conche) e discesa piu' ripida.
  function acqua(G) {
    const { w, h, N, z, f, dir, acc, ord, base, done, hk, hv, pila } = G; let n = 0, k = 0; done.fill(0);
    const push = (v, q) => { let i = n++; while (i) { const p = (i - 1) >> 1; if (hk[p] <= q) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; } hk[i] = q; hv[i] = v; };
    for (let i = 0; i < N; i++) { const x = i % w; if (base[i] || x === 0 || x === w - 1 || i < w || i >= N - w) { done[i] = 1; f[i] = z[i]; dir[i] = -1; } }
    // della base entrano solo le celle che toccano terra: il resto non serve
    for (let i = 0; i < N; i++) if (done[i]) { const x = i % w, y = (i / w) | 0; let t = false; for (let d = 0; d < 8 && !t; d++) { const nx = x + DX[d], ny = y + DY[d]; if (nx >= 0 && ny >= 0 && nx < w && ny < h && !done[ny * w + nx]) t = true; } if (t) push(i, f[i]); else ord[k++] = i; }
    let ps = 0, pt = 0;
    while (n || ps < pt) {
      let c;
      if (ps < pt && (!n || f[pila[ps]] <= hk[0])) { c = pila[ps++]; if (ps === pt) ps = pt = 0; }
      else { c = hv[0]; const q = hk[--n], v = hv[n]; let i = 0; for (;;) { let a = 2 * i + 1; if (a >= n) break; if (a + 1 < n && hk[a + 1] < hk[a]) a++; if (hk[a] >= q) break; hk[i] = hk[a]; hv[i] = hv[a]; i = a; } hk[i] = q; hv[i] = v; }
      ord[k++] = c; const x = c % w, y = (c / w) | 0, fc = f[c];
      for (let d = 0; d < 8; d++) {
        const nx = x + DX[d], ny = y + DY[d]; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue; const m = ny * w + nx; if (done[m]) continue; done[m] = 1;
        if (z[m] <= fc + 0.002) { f[m] = fc + 0.002; pila[pt++] = m; } else { f[m] = z[m]; push(m, z[m]); }
      }
    }
    for (let j = 0; j < N; j++) { const i = ord[j]; acc[i] = 1; if (dir[i] === -1 && (base[i] || i % w === 0 || i % w === w - 1 || i < w || i >= N - w)) continue; let b = 0, r = -1; const e = G.ex; for (let d = 0; d < 8; d++) { const m = i + DY[d] * w + DX[d], q = e ? e[i * 8 + d] : 1 / DD[d], s = (f[i] - f[m]) * q; if (s > b) { b = s; r = m; if (e) G.lun[i] = 1 / q; } } dir[i] = r; }
    for (let j = N - 1; j >= 0; j--) { const i = ord[j], r = dir[i]; if (r >= 0) acc[r] += acc[i]; }
  }
  // Registratore facoltativo delle fasi (creaRilievo.registra): riceve il nome della fase e la griglia, non cambia mai la mappa
  let film = null, roccia_ = null; const tieni = (G, K) => { roccia_ = { k: Float32Array.from(K), w: G.w, h: G.h, dx: G.dx }; };
  // pieghe: strati duri e teneri inclinati, a fasce lunghe (Appennino, Appalachi). Ogni seme ha le sue: a volte fortissime, a volte assenti
  function strati(seed, LY) { const r = caso(seed * 29 + 3), n = rumore(seed + 401), a = r() * 3.14, c = Math.cos(a), s = Math.sin(a), f = r() < 0.5 ? 0.3 + 0.55 * r() : 0, l = LY * (0.09 + 0.13 * r()), l2 = l * (0.52 + 0.2 * r()), zona = r() * 90; return (x, y) => { if (!f) return 1; const q = (x * c + y * s) + l * 0.9 * n(x / (l * 3), y / (l * 3), 3), m = smooth(-0.35, 0.35, n(x / (LY * 0.8) + zona, y / (LY * 0.8), 2)); return Math.exp(f * m * (0.75 * Math.sin(q / l * 6.283) + 0.55 * Math.sin(q / l2 * 6.283 + zona))); }; }
  // Un passo: sollevamento + scavo dei fiumi (E = K A^0,45 S), risolto dalla foce verso monte. A0: area del versante, sotto la quale non c'e' un torrente.
  function erodi(G, dt, U, K, A0, soglia) {
    acqua(G); const { w, dx, N, z, f, dir, acc, ord, base } = G, a1 = dx * dx;
    for (let j = 0; j < N; j++) {
      const i = ord[j], r = dir[i]; if (base[i]) continue; if (r < 0) { continue; }
      if (z[i] < f[i]) z[i] = f[i];   // le conche si riempiono di sedimenti
      const A = acc[i] * a1; let k = K[i]; if (soglia) k *= smooth(soglia * 0.6, soglia * 1.4, A);
      const d = Math.abs(r - i), F = k * Math.pow(A + A0, 0.45) * dt / (dx * (G.ex ? G.lun[i] : d === 1 || d === w ? 1 : R2));
      const v = (z[i] + dt * U[i] + F * z[r]) / (1 + F); z[i] = v > z[r] ? v : z[r] + 0.002;
    }
    if (film) film('erosion', G);
  }
  // Frane: nessun versante sale piu' di s (tangente) dai vicini. s puo' variare da cella a cella
  function frane(G, s, giri) {
    const { w, h, dx, z } = G, a = dx, b = dx * R2, fun = typeof s === 'number' ? null : s;
    for (let g = 0; g < giri; g++) {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x, q = fun ? fun[i] : s; let v = z[i]; if (x) v = Math.min(v, z[i - 1] + q * a); if (y) { v = Math.min(v, z[i - w] + q * a); if (x) v = Math.min(v, z[i - w - 1] + q * b); if (x < w - 1) v = Math.min(v, z[i - w + 1] + q * b); } z[i] = v; }
      for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) { const i = y * w + x, q = fun ? fun[i] : s; let v = z[i]; if (x < w - 1) v = Math.min(v, z[i + 1] + q * a); if (y < h - 1) { v = Math.min(v, z[i + w] + q * a); if (x) v = Math.min(v, z[i + w - 1] + q * b); if (x < w - 1) v = Math.min(v, z[i + w + 1] + q * b); } z[i] = v; }
    }
  }
  // Suolo che scivola piano: arrotonda dorsali e fondi
  function liscia(G, k, giri) { const { w, h, z } = G, t = new Float32Array(G.N); for (let g = 0; g < giri; g++) { t.set(z); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (G.base[i]) continue; z[i] = t[i] + k * ((t[i - 1] + t[i + 1] + t[i - w] + t[i + w]) * 0.2 + (t[i - w - 1] + t[i - w + 1] + t[i + w - 1] + t[i + w + 1]) * 0.05 - t[i]); } } }
  function distanza(src, w, h, dx) {
    const N = w * h, d = new Float32Array(N); for (let i = 0; i < N; i++) d[i] = src[i] ? 0 : 1e9; const a = dx, b = dx * R2;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; let v = d[i]; if (x) v = Math.min(v, d[i - 1] + a); if (y) { v = Math.min(v, d[i - w] + a); if (x) v = Math.min(v, d[i - w - 1] + b); if (x < w - 1) v = Math.min(v, d[i - w + 1] + b); } d[i] = v; }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) { const i = y * w + x; let v = d[i]; if (x < w - 1) v = Math.min(v, d[i + 1] + a); if (y < h - 1) { v = Math.min(v, d[i + w] + a); if (x) v = Math.min(v, d[i + w - 1] + b); if (x < w - 1) v = Math.min(v, d[i + w + 1] + b); } d[i] = v; }
    return d;
  }
  // Allarga i fondovalle: attorno a ogni cella di canale il terreno non puo' stare sopra una conca di raggio r e profilo dato
  // Fondovalle curvo: stretto e in salita verso i fianchi, senza strisce piatte. l = larghezza della valle in metri
  const culla = (i, z, l) => ({ i, z: z + 0.3, r: l * 1.1, w: l * 0.5, t: 7, p: 2 });
  function scava(G, celle) {
    const { w, h, dx, z } = G;
    for (const c of celle) { const R = Math.ceil(c.r / dx), x0 = c.i % w, y0 = (c.i / w) | 0; for (let y = Math.max(0, y0 - R); y <= Math.min(h - 1, y0 + R); y++) for (let x = Math.max(0, x0 - R); x <= Math.min(w - 1, x0 + R); x++) { const d = Math.hypot(x - x0, y - y0) * dx; if (d > c.r) continue; const i = y * w + x, v = c.z + (c.p === 2 ? c.t * d * d / (c.w * c.w) : c.t * d); if (v < z[i]) z[i] = v; } }
  }
  function passaA(G, w, h, dx) {   // stessa mappa su una griglia piu' fitta (Catmull-Rom)
    const Q = griglia(w, h, dx), z = G.z, cr = (a, b, c, d, t) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    for (let y = 0; y < h; y++) { const gy = y / (h - 1) * (G.h - 1), yi = Math.min(G.h - 2, gy | 0), v = gy - yi; for (let x = 0; x < w; x++) { const gx = x / (w - 1) * (G.w - 1), xi = Math.min(G.w - 2, gx | 0), u = gx - xi; const q = k => { const o = clamp(yi + k, 0, G.h - 1) * G.w; return cr(z[o + Math.max(0, xi - 1)], z[o + xi], z[o + xi + 1], z[o + Math.min(G.w - 1, xi + 2)], u); }; Q.z[y * w + x] = cr(q(-1), q(0), q(1), q(2), v); } }
    return Q;
  }

  // ---------------------------------------------------------------- pianta di ogni tipo di mappa
  // terra(x, y): "voglia di terra" (il mare prende i valori piu' bassi); alza(x, y): sollevamento relativo; metri, origine al centro
  const QUOTA = { continente: [280, 410, 540], pangea: [270, 400, 530], fiordi: [420, 560, 640], isole: [260, 380, 500], canyon: [340, 420, 480], atollo: [140, 230, 320] };
  function pianta(seed, tipo, LX, LY, opz) {
    const r = caso(seed * 31 + TIPI.indexOf(tipo) * 7919 + 5), nW = rumore(seed + 11), nA = rumore(seed + 97), nB = rumore(seed + 53), nK = rumore(seed + 211);
    const km = LX / 1000, tg = km < 7.5 ? 0 : km < 12.5 ? 1 : 2, F = tg ? 4 : 3, piccola = tg === 0;
    const P = { r, F, tg, nW, nA, nB, nK, annega: 14, quota: QUOTA[tipo][tg] * (0.92 + r() * 0.13), A0: 1.1e4, taglio: 0.56, siti: null };
    P.quota = Math.min(P.quota, 648); const gr = opz.grande || 0; P.gr = gr; if (gr) { P.A0 = gr === 1 ? 900 : 300; P.taglio = 0.62; P.quota = gr === 1 ? 480 : 260; }   // celle da 100 m o 1 km: il versante e' piu' piccolo di una cella, resta solo la rete delle valli
    P.terraQ = { continente: 0.47, isole: piccola ? 0.42 : 0.30, pangea: 0.64, atollo: piccola ? 0.42 : 0.26, fiordi: 0.50, canyon: 0.78 }[tipo];
    const orlo = (x, y) => { const m = Math.min(LX / 2 - Math.abs(x), LY / 2 - Math.abs(y)) / LY; return m; };   // distanza dal bordo in altezze di mappa
    const w1 = LY * 0.55, am = LY * 0.11;
    const piega = (x, y) => [x + am * nW(x / w1 + 3.1, y / w1, 3) + am * 0.22 * nW(x / 700, y / 700 + 8, 3), y + am * nW(x / w1 - 7.7, y / w1 + 5.2, 3) + am * 0.22 * nW(x / 700 + 5, y / 700, 3)];
    const bordo = (x, y) => -3 * (1 - smooth(0.012, 0.034, orlo(x, y)));
    // catene montuose: spezzate curve che attraversano la terra
    const catene = []; const catena = (ang, off, peso, larg) => { const c = Math.cos(ang), s = Math.sin(ang), b = (r() - 0.5) * 0.5; catene.push({ c, s, off, peso, larg, b }); };
    const suCatena = (x, y) => { let u = 0; for (const k of catene) { const a = x * k.c + y * k.s, q = -x * k.s + y * k.c - k.off - k.b * a * a / LY - LY * 0.06 * nA(a / (LY * 0.35) + k.off, 2.2, 2); u += k.peso * Math.exp(-q * q / (k.larg * k.larg)) * (0.8 + 0.45 * nB(a / 1500, k.off / 900, 2)); } return u; };

    if (tipo === 'continente' || tipo === 'pangea' || tipo === 'fiordi') {
      const pg = tipo === 'pangea', e = pg ? 2.6 : 2.3, aC = pg ? 0.5 : 0.36, sx = (r() - 0.5) * 0.16, sy = (r() - 0.5) * 0.12, conche = [];
      if (tipo === 'pangea' && !opz.senzaLaghi) for (let i = 0; i < (piccola ? 1 : 2); i++) conche.push([(r() - 0.5) * LX * 0.5, (r() - 0.5) * LY * 0.45, LY * (0.09 + r() * 0.06)]);
      P.terra = (x, y) => { const [a, b] = piega(x, y), u = a / LX * 2 - sx, v = b / LY * 2 - sy; let t = 1 - Math.pow(Math.pow(Math.abs(u), e) + Math.pow(Math.abs(v), e), 1 / e) + aC * nA(x / (LY * 0.6), y / (LY * 0.6), 4); for (const c of conche) t -= 1.1 * Math.exp(-((a - c[0]) ** 2 + (b - c[1]) ** 2) / (c[2] * c[2])); if (pg) t -= 0.9 * Math.pow(1 - smooth(0, 0.17, orlo(x, y)), 2) * (1 + nB(x / 1300, y / 1300, 3)); return t + bordo(x, y); };
      const a0 = (r() < 0.5 ? 1 : -1) * (0.15 + r() * 0.55);
      if (tipo === 'fiordi') {
        P.annega = 60; P.A0 = 2.2e4; P.taglio = 1.05; const terra0 = P.terra, bracci = P.bracci = [], n = piccola ? 3 : tg === 1 ? 5 : 7, dir = r() * 3.14;
        // bracci di fiordo: entrano dal mare quasi paralleli (fratture della roccia), poi continuano come valle glaciale
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5 + (r() - 0.5) * 0.5) / n * 6.283 + dir, x0 = Math.cos(t) * LX * 0.5, y0 = Math.sin(t) * LY * 0.5, L = LY * (0.42 + r() * 0.3), w = Math.min(330, LY * 0.045) * (0.75 + r() * 0.6), g = Math.atan2(-y0, -x0) + (r() - 0.5) * 1.1, pts = []; let x = x0, y = y0;
          for (let s = 0; s < L * 1.75; s += 50) { const a = g + 0.75 * nK(s / 1700, k * 5.3 + 2, 2); x += Math.cos(a) * 50; y += Math.sin(a) * 50; if (s > L * 0.6 && bracci.some(b => b.pts.some(p => Math.hypot(p[0] - x, p[1] - y) < LY * 0.1))) break; pts.push([x, y, s / L]); }
          bracci.push({ pts, w });
        }
        const vicino = (x, y) => { let m = 9; for (const b of bracci) for (let j = 0; j < b.pts.length; j += 2) { const p = b.pts[j]; if (p[2] > 1) break; const w = b.w * (1.15 - 0.6 * p[2]), dx = x - p[0], dy = y - p[1], q = dx * dx + dy * dy; if (q < 9 * w * w) m = Math.min(m, Math.sqrt(q) / w); } return m; };
        P.terra = (x, y) => { const m = vicino(x + 90 * nA(x / 600, y / 600, 2), y + 90 * nA(x / 600 + 9, y / 600, 2)), t = terra0(x, y) + 0.1; return m < 1 ? Math.min(t, -1 + m * 0.2) : Math.min(t, 0.2 + (m - 1) * 0.6); };
        catena(a0, (r() - 0.5) * LY * 0.2, 0.7, LY * 0.3); P.alza = (x, y) => 0.4 + suCatena(x, y) + 0.3 * nB(x / 1700, y / 1700, 3);
      }
      else {
        catena(a0, (r() - 0.5) * LY * 0.3, 1.2, LY * 0.13); if (tipo === 'pangea') catena(a0 + (r() < 0.5 ? 1 : -1) * (0.7 + r() * 0.6), (r() - 0.5) * LX * 0.35, 0.9, LY * 0.11); else catena(a0 + (r() - 0.5) * 0.5, (r() < 0.5 ? 1 : -1) * LY * 0.3, 0.45, LY * 0.09);
        if (gr) { const n = gr === 1 ? 3 : 4; for (let i = 0; i < n; i++) catena(a0 + (r() - 0.5) * (gr === 1 ? 0.5 : 1.6), (r() - 0.5) * LY * 0.9, 0.5 + r() * 0.6, LY * (0.045 + r() * 0.05)); }
        P.alza = gr ? (x, y) => (gr === 1 ? 0.16 : 0.05) + suCatena(x, y) * 0.9 + (gr === 1 ? 0.34 : 0.3) * smooth(-0.1, 0.7, nB(x / (gr === 1 ? 2300 : 1500), y / (gr === 1 ? 2300 : 1500), 4)) : (x, y) => 0.36 + suCatena(x, y) * 0.9 + 0.32 * smooth(-0.3, 0.6, nB(x / 2300, y / 2300, 2));
      }
    } else if (tipo === 'isole' && opz.parola) {   // prova: una parola nel mare, ogni lettera un'isola con la sua catena
      const a = [0, 0], b = [1, 0], c = [0, 1], d = [1, 1], e = [0, 0.5], f = [1, 0.5], g = [0.5, 0], h = [0.5, 1];   // lettere a tratti dritti, in un quadrato 1 x 1
      const LET = { A: [[c, g, d], [[0.21, 0.64], [0.79, 0.64]]], B: [[c, a, [0.8, 0.02], [0.9, 0.25], [0.7, 0.48], e], [[0.7, 0.48], [1, 0.72], [0.85, 0.98], c]], C: [[[1, 0.08], g, [0, 0.25], [0, 0.75], h, [1, 0.92]]], D: [[a, c, [0.6, 1], [1, 0.7], [1, 0.3], [0.6, 0], a]], E: [[b, a, c, d], [e, [0.8, 0.5]]], F: [[b, a, c], [e, [0.8, 0.5]]], G: [[[1, 0.08], g, [0, 0.25], [0, 0.75], h, [1, 0.85], [1, 0.55], [0.6, 0.55]]], H: [[a, c], [b, d], [e, f]], I: [[g, h]], J: [[b, [1, 0.75], h, [0, 0.8]]], K: [[a, c], [b, e, d]], L: [[a, c, d]], M: [[c, a, [0.5, 0.55], b, d]], N: [[c, a, d, b]], O: [[g, [0, 0.25], [0, 0.75], h, [1, 0.75], [1, 0.25], g]], P: [[c, a, [0.8, 0], [1, 0.25], [0.8, 0.52], e]], Q: [[g, [0, 0.25], [0, 0.75], h, [1, 0.75], [1, 0.25], g], [[0.6, 0.7], d]], R: [[c, a, [0.8, 0], [1, 0.25], [0.8, 0.5], e], [[0.5, 0.5], d]], S: [[[1, 0.06], [0.3, 0], [0, 0.22], [0.3, 0.47], [0.7, 0.53], [1, 0.78], [0.7, 1], [0, 0.94]]], T: [[a, b], [g, h]], U: [[a, [0, 0.75], h, [1, 0.75], b]], V: [[a, h, b]], W: [[a, [0.25, 1], [0.5, 0.45], [0.75, 1], b]], X: [[a, d], [b, c]], Y: [[a, [0.5, 0.5], b], [[0.5, 0.5], h]], Z: [[a, b, c, d]] };
      const testo = [...opz.parola.toUpperCase()].filter(c => LET[c]).slice(0, 12); if (!testo.length) testo.push('A'); const larghi = testo.map(c => c === 'I' ? 0.3 : c === 'M' || c === 'W' ? 1.15 : 1), tot = larghi.reduce((a, b) => a + b, 0), gap = LX * 0.058, un = (LX * 0.9 - gap * (testo.length - 1)) / tot, alt = LY * 0.6, seg = [], hw = un * 0.165; let x0 = -LX * 0.45;
      testo.forEach((c, k) => { const l = larghi[k] * un; for (const tr of LET[c]) for (let j = 1; j < tr.length; j++) { const q = v => c === 'I' ? x0 + l / 2 : x0 + hw + v * (l - 2 * hw); seg.push([q(tr[j - 1][0]), (tr[j - 1][1] - 0.5) * alt, q(tr[j][0]), (tr[j][1] - 0.5) * alt]); } x0 += l + gap; });
      const dist = (x, y) => { let m = 1e9; for (const s of seg) { const a = s[2] - s[0], b = s[3] - s[1], u = clamp(((x - s[0]) * a + (y - s[1]) * b) / (a * a + b * b), 0, 1); m = Math.min(m, Math.hypot(x - s[0] - u * a, y - s[1] - u * b)); } return m; };
      P.terra = (x, y) => 1 - dist(x + 60 * nW(x / 900, y / 900, 2), y + 60 * nW(x / 900 + 7, y / 900, 2)) / (hw * 1.16) + 0.26 * nA(x / 650, y / 650, 4);
      P.alza = (x, y) => { const d = dist(x + 110 * nB(x / 700, y / 700, 2), y + 110 * nB(x / 700 + 5, y / 700, 2)) / hw; return 0.35 + 1.5 * Math.exp(-d * d * 7) * (0.75 + 0.5 * nK(x / 900, y / 900, 2)); };
      P.siti = []; P.annega = 8; P.taglio = 0.85; P.A0 = 6e3; P.quota = gr ? (gr === 1 ? 480 : 260) : Math.min(330, hw * 0.78); let n = 0; for (let j = 0; j < 160; j++) for (let i = 0; i < 240; i++) if (P.terra((i / 239 - 0.5) * LX, (j / 159 - 0.5) * LY) > 0) n++; P.terraQ = n / 38400;
    } else if (tipo === 'isole') {
      const is = []; let g = 0; const asp = LX / LY;
      const px = (x, y) => [(x - 0.5) * LX, (y - 0.5) * LY];
      while (is.length < F && g++ < 4000) { const x = 0.17 + r() * 0.66, y = 0.255 + r() * 0.49, lim = 0.62 - g * 0.0001; if (is.every(s => Math.hypot((s.u - x) * asp, s.v - y) > lim)) is.push({ u: x, v: y, r: LY * (piccola ? 0.25 : 0.225) * (0.92 + r() * 0.2), q: is.length ? 0.55 + r() * 0.35 : 1, grande: 1 }); }
      const k = 5 + (r() * 5 | 0); for (g = 0; g < 200 && is.length < F + k; g++) { const x = 0.08 + r() * 0.84, y = 0.1 + r() * 0.8, q = LY * (0.03 + r() * 0.055); if (is.every(s => Math.hypot((s.u - x) * LX, (s.v - y) * LY) > s.r * 0.95 + q)) is.push({ u: x, v: y, r: q, q: 0.12 + r() * 0.25 }); }
      for (const s of is) { [s.x, s.y] = px(s.u, s.v); s.a = r() * 3.14; s.e = 1 + r() * 0.45; s.g = 1 + r() * 4; s.c = Math.cos(s.a); s.s = Math.sin(s.a); }
      P.isole = is; P.annega = 22; P.taglio = 0.66; P.A0 = gr ? 900 : 1.1e4;
      const qui = (x, y) => { let b = -9, w = null; for (const s of is) { const dx = x - s.x, dy = y - s.y, a = (dx * s.c + dy * s.s) / s.e, c = (-dx * s.s + dy * s.c) * Math.sqrt(s.e), t = Math.atan2(c, a); const rr = s.r * (1 + 0.2 * nA(Math.cos(t) * s.g * 0.5 + s.u * 40, Math.sin(t) * s.g * 0.5 + s.v * 40, 3)); const v = (1 - Math.hypot(a, c) / rr) * Math.min(1, s.r / (LY * 0.12)); if (v > b) { b = v; w = s; } } return [b, w]; };
      P.terra = (x, y) => { const [a, b] = piega(x, y); return qui(lerp(x, a, 0.5), lerp(y, b, 0.5))[0] + bordo(x, y); };
      if (gr) P.quota = gr === 1 ? 480 : 260;
      P.alza = (x, y) => { const [a, b] = piega(x, y), [v, s] = qui(lerp(x, a, 0.5), lerp(y, b, 0.5)); return s.q * (0.3 + 1.5 * smooth(0, 1, Math.max(0, v))) * (1 + 0.35 * nB(x / 1300, y / 1300, 2)); };
      // l'aeroporto sta sul fianco basso di ogni isola grande, dalla parte che guarda il centro della mappa
      P.siti = is.slice(0, F).map(s => { const t = Math.atan2(-s.y, -s.x) + (r() - 0.5) * 1.6; return [s.x + Math.cos(t) * s.r * 0.55, s.y + Math.sin(t) * s.r * 0.55]; });
      const vulc = is.slice(0, F).filter(() => r() < 0.45); P.vulcani = vulc;
    } else if (tipo === 'atollo') {
      const ax = LX * 0.355, ay = LY * 0.335, passi = F + (r() < 0.5 ? 0 : 1), t0 = r() * 6.283;
      P.anello = (x, y) => { const t = Math.atan2(y / ay, x / ax), c = Math.cos(t), s = Math.sin(t), k = 1 + 0.1 * nA(c * 0.9 + 4, s * 0.9, 2), R = Math.hypot(ax * c, ay * s) * k, d = Math.hypot(x, y) - R; return [d, t]; };
      const vx = (r() - 0.5) * LX * 0.12, vy = (r() - 0.5) * LY * 0.1, vr = LY * (piccola ? 0.1 : 0.13) * (0.8 + r() * 0.5); P.cuore = r() < 0.75 ? [vx, vy, vr] : null;
      P.terra = (x, y) => {
        const [d, t] = P.anello(x, y); let w = 1 + 0.45 * nB(Math.cos(t) * 1.3, Math.sin(t) * 1.3 + 7, 2);
        for (let k = 0; k < passi; k++) { let q = Math.abs(((t - t0 - k * 6.2832 / passi) % 6.2832 + 9.4248) % 6.2832 - 3.1416); w -= 2.4 * Math.exp(-((q * LY * 0.42 / (LY * 0.05 + 120)) ** 2)); }
        let v = w - Math.abs(d) / (LY * 0.075) + 0.16 * nW(x / 600, y / 600, 3);
        if (P.cuore) { const q = Math.hypot(x - vx, y - vy), a = Math.atan2(y - vy, x - vx); v = Math.max(v, (1 - q / vr) * 1.4 + 0.55 * nW(Math.cos(a) * 1.5, Math.sin(a) * 1.5 + 3, 3) + 0.4); }
        return v + bordo(x, y);
      };
      P.siti = []; for (let k = 0; k < F; k++) { const t = t0 + (Math.floor(k * passi / F) + 0.5) * 6.2832 / passi; let lo = 0, hi = LX; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (P.anello(Math.cos(t) * ax / LY * m, Math.sin(t) * ay / LY * m)[0] < 0) lo = m; else hi = m; } P.siti.push([Math.cos(t) * ax / LY * lo, Math.sin(t) * ay / LY * lo]); }
      P.alza = () => 0;
    } else {   // canyon: altopiano quasi rettangolare inciso da un fiume a meandri
      const e = 6, sx = 0;
      P.terra = (x, y) => { const [a, b] = piega(x, y), q = LY * 0.5, m = Math.min(LX / 2 - Math.abs(lerp(x, a, 0.55)), LY / 2 - Math.abs(lerp(y, b, 0.55))) / q; return Math.min(m, 0.3) - 0.75 * Math.max(0, nA(x / (LY * 0.55), y / (LY * 0.55), 3)) + 0.13 * nB(x / 1100, y / 1100, 4) + bordo(x, y); };
      P.alza = () => 0; P.annega = 12;
      // tracciato: la direzione oscilla (curva generata da seno), cosi' i meandri possono ripiegarsi
      const verso = r() < 0.5 ? 1 : -1, passo = 25, lam = 1500 + 900 * r(), pts = []; let x = -verso * LX * 0.36, y = (r() - 0.5) * LY * 0.3, s = 0; const y1 = (r() - 0.5) * LY * 0.4, f0 = r() * 6;
      while (pts.length < 6000 && Math.abs(x) < LX * 0.52 && Math.abs(y) < LY * 0.52) {
        pts.push([x, y]); const mira = Math.atan2(clamp((y1 - y) * 1.2, -LY * 0.3, LY * 0.3), LX * 0.28), am2 = 1.15 + 0.5 * nA(s / 3000, 1.5, 2); const a = mira + am2 * Math.sin(6.283 * s / lam + f0 + 1.3 * nB(s / 2600, 9.5, 2)) + 0.35 * nB(s / 500, 4, 2);
        x += verso * Math.cos(a) * passo; y += Math.sin(a) * passo; s += passo;
      }
      P.fiume = pts;
    }
    return P;
  }

  // ---------------------------------------------------------------- piazzole pianeggianti
  const SITO = { L: 1050, B: 390 };
  function scegliSiti(P, G, dMare, LX, LY) {   // F punti lontani fra loro, dentro la terra
    const { w, h, dx } = G, c = [], min = Math.min(600, LY * 0.13); for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) if (dMare[y * w + x] > min * (P.fiume ? 1.35 : 1) && dMare[y * w + x] < min * (P.fiume ? 9 : 1.9) && !(P.fiume && P.fiume.some((p, k) => k % 6 === 0 && Math.hypot(p[0] - (x / (w - 1) - 0.5) * LX, p[1] - (y / (h - 1) - 0.5) * LY) < LY * 0.13))) c.push([(x / (w - 1) - 0.5) * LX, (y / (h - 1) - 0.5) * LY]);
    if (!c.length) return [[0, 0]]; let best = null, bv = -1;
    for (let t = 0; t < 40; t++) { const s = [c[(P.r() * c.length) | 0]]; for (let k = 1; k < P.F; k++) { let q = null, v = -1; for (let j = 0; j < 160; j++) { const p = c[(P.r() * c.length) | 0], d = Math.min(...s.map(o => Math.hypot(o[0] - p[0], o[1] - p[1]))); if (d > v) { v = d; q = p; } } s.push(q); } let m = 1e9; for (let i = 0; i < s.length; i++) for (let j = 0; j < i; j++) m = Math.min(m, Math.hypot(s[i][0] - s[j][0], s[i][1] - s[j][1])); if (m > bv) { bv = m; best = s; } }
    return best;
  }
  // Cerca vicino al punto previsto il posto che chiede meno terra da spostare e lo rende una terrazza alluvionale:
  // leggera schiena d'asino, un filo di pendenza, un fossato naturale attorno che devia i torrenti.
  function terrazza(G, P, c, altri, LX, LY, distMin = 0.24, raggio = 0.16) {
    const { w, h, dx, z } = G, X = (c[0] / LX + 0.5) * (w - 1), Y = (c[1] / LY + 0.5) * (h - 1), hl = SITO.L / 2 / dx + 1.5, hb = SITO.B / 2 / dx + 1.5; let best = null, bv = Infinity;
    const prova = (X0, Y0, k, passo) => {
      const ux = Math.cos(k * Math.PI / 8), uy = Math.sin(k * Math.PI / 8); let n = 0, s = 0, sa = 0, saa = 0, sb = 0, sbb = 0, mare = 0, lo = 1e9, hi = -1e9;
      for (let a = -hl; a <= hl; a += passo) for (let b = -hb; b <= hb; b += passo) { const x = Math.round(X0 + ux * a - uy * b), y = Math.round(Y0 + uy * a + ux * b); if (x < 9 || y < 9 || x >= w - 9 || y >= h - 9) return null; const v = z[y * w + x]; if (v <= 1) mare++; n++; s += v; sa += v * a; saa += a * a; sb += v * b; sbb += b * b; if (v < lo) lo = v; if (v > hi) hi = v; }
      return { n, m: s / n, g: sa / saa, gb: sb / sbb, mare: mare / n, d: hi - Math.max(0, lo) };
    };
    const R = Math.min(1500 * raggio / 0.16, LY * raggio) / dx;
    for (let oy = -R; oy <= R; oy += 3) for (let ox = -R; ox <= R; ox += 3) { if (ox * ox + oy * oy > R * R) continue; const X0 = X + ox, Y0 = Y + oy; if (altri.some(o => Math.hypot(o.X - X0, o.Y - Y0) < LY * distMin / dx)) continue; for (let k = 0; k < 8; k++) { const q = prova(X0, Y0, k, 3); if (!q) continue; const v = q.d + q.mare * 900 + Math.hypot(ox, oy) / R * 25 + (P.fiume ? 0 : Math.max(0, q.m - 45) * 0.45); if (v < bv) { bv = v; best = { X: X0, Y: Y0, k, ...q }; } } }
    if (!best) return null;
    best.piano = Math.max(9, best.m); best.g = clamp(best.g, -0.4, 0.4); best.g = (best.g < 0 ? -1 : 1) * clamp(Math.abs(best.g), 0.1, 0.28); best.gb = clamp(best.gb, -0.25, 0.25); return best;   // metri per cella lungo la pista
  }
  function spiana(G, P, t, alzo, siti) {
    const { w, h, dx, z } = G, ux = Math.cos(t.k * Math.PI / 8), uy = Math.sin(t.k * Math.PI / 8), hl = SITO.L / 2 / dx + 1.6, hb = SITO.B / 2 / dx + 1.6, R = Math.ceil(hl + 40);
    for (let y = Math.max(1, Math.floor(t.Y - R)); y <= Math.min(h - 2, t.Y + R); y++) for (let x = Math.max(1, Math.floor(t.X - R)); x <= Math.min(w - 2, t.X + R); x++) {
      const px = x - t.X, py = y - t.Y, a = px * ux + py * uy, b = -px * uy + py * ux, ca = clamp(a, -hl, hl), cb = clamp(b, -hb, hb), i = y * w + x;
      if (siti.some(o => { if (o === t) return false; const vx = Math.cos(o.k * Math.PI / 8), vy = Math.sin(o.k * Math.PI / 8), qx = x - o.X, qy = y - o.Y; return Math.abs(qx * vx + qy * vy) < hl + 2.4 && Math.abs(-qx * vy + qy * vx) < hb + 2.4; })) continue;   // non toccare la pista di un altro
      const d = Math.max(0, Math.hypot(a - ca, b - cb) - 1.8 - (P.tg ? 8 : 5) * Math.max(0, 0.1 + P.nK(x / 19, y / 19, 3)));   // orlo irregolare
      const q = t.piano + alzo + t.g * ca + t.gb * cb - 5.5 * Math.pow(Math.abs(cb) / hb, 1.1) - 1.5 * (ca / hl) ** 4, m = Math.max(2, q);
      if (d === 0) z[i] = m + 0.3 * P.nB(x / 6, y / 6, 1);
      else { const e = Math.min(d, 14), giu = m - 1.2 - (d < 11 ? 0.022 * e * e * dx : 1e9), su = d > 22 ? 1e9 : m - 2.4 + Math.max(0, d - 2.2) ** 1.6 * dx * 0.075; let v = z[i]; if (v > su) v = su; if (v < giu) v = giu; z[i] = v; }
    }
  }
  // L'acqua deve girare attorno alle terrazze: si calcola il deflusso come se fossero muri altissimi, poi lungo quei percorsi
  // si apre un letto sempre in discesa. Cosi' nessun torrente attraversa la pista.
  function devia(G, siti) {
    const { w, h, dx, z, f, dir, acc, N } = G, muro = new Uint8Array(N), hl = SITO.L / 2 / dx + 1.6, hb = SITO.B / 2 / dx + 1.6, vicino = [];
    for (const t of siti) { const ux = Math.cos(t.k * Math.PI / 8), uy = Math.sin(t.k * Math.PI / 8), R = Math.ceil(hl + 12); for (let y = Math.max(1, Math.floor(t.Y - R)); y <= Math.min(h - 2, t.Y + R); y++) for (let x = Math.max(1, Math.floor(t.X - R)); x <= Math.min(w - 2, t.X + R); x++) { const px = x - t.X, py = y - t.Y, a = Math.abs(px * ux + py * uy), b = Math.abs(-px * uy + py * ux), i = y * w + x; if (a <= hl + 0.7 && b <= hb + 0.7) muro[i] = 1; else if (a <= hl + 10 && b <= hb + 10) vicino.push(i); } }
    const vero = Float32Array.from(z); for (let i = 0; i < N; i++) { if (muro[i]) z[i] += 3000; G.base[i] = z[i] <= 0 ? 1 : 0; } acqua(G);
    const via = new Uint8Array(N), da = vicino.filter(i => !muro[i] && z[i] > 0 && (f[i] > z[i] + 0.05 || acc[i] * dx * dx > 4e4)).sort((a, b) => f[b] - f[a]);
    for (const s of da) { let c = s, q = z[s]; for (let n = 0; n < 3000 && c >= 0 && z[c] > 0 && !muro[c]; n++) { if (z[c] > q) z[c] = q; else q = z[c]; if (via[c] && z[c] >= q && n > 0 && via[c] === 2) break; via[c] = 1; q = Math.max(0.3, q - 0.012); c = dir[c]; } }
    for (let i = 0; i < N; i++) if (muro[i]) z[i] = vero[i];
  }
  function sitoBuono(G, t) {   // stessa impronta del generatore: niente acqua, niente torrente, dislivello
    const { w, dx, z, acc } = G, ux = Math.cos(t.k * Math.PI / 8), uy = Math.sin(t.k * Math.PI / 8), hl = SITO.L / 2 / dx + 1, hb = SITO.B / 2 / dx + 1; let lo = 1e9, hi = -1e9, fiume = 0, mare = 0;
    for (let a = -hl; a <= hl; a++) for (let b = -hb; b <= hb; b++) { const i = Math.round(t.Y + uy * a + ux * b) * w + Math.round(t.X + ux * a - uy * b), v = z[i]; if (v <= 0) mare++; if (acc[i] * dx * dx > 6.5e4) fiume++; if (v < lo) lo = v; if (v > hi) hi = v; }
    return { dislivello: hi - lo, fiume, mare, ok: !mare && !fiume && hi - lo <= 45 };
  }

  // ---------------------------------------------------------------- generatore
  // opz (facoltativo): { pianure: false } senza le piane per gli aeroporti
  // Se una pianura non riesce si riprova con una pianta diversa dello stesso seme (sempre nello stesso ordine: resta deterministico)
  function creaRilievo(seed, tipo, W, H, cella, opz) {
    seed = seed | 0; if (opz && (opz.pianure === false || opz.parola)) return unTentativo(seed, tipo, W, H, cella, opz);
    const servono = W < 300 ? 3 : 4; let meglio = null, info = null, nb = -1;
    for (let k = 0; k < 5; k++) {
      const e = unTentativo(k ? Math.imul(seed + k * 7919, 2654435761) >>> 1 : seed, tipo, W, H, cella, opz), n = creaRilievo.ultimo.siti.filter(s => s.ok).length;
      if (n > nb) { nb = n; meglio = e; info = creaRilievo.ultimo; info.tentativi = k + 1; } if (n >= servono) break;
    }
    creaRilievo.ultimo = info; return meglio;
  }
  function unTentativo(seed, tipo, W, H, cella, opz) {
    opz = opz || {}; if (film) film('restart');
    seed = seed | 0; if (!TIPI.includes(tipo)) tipo = 'continente'; cella = cella || 25;
    const LX = (W - 1) * cella, LY = (H - 1) * cella, P = pianta(seed, tipo, LX, LY, opz), { r, tg } = P;
    const livello = m => { const w = Math.max(8, Math.round((W - 1) / m) + 1), h = Math.max(8, Math.round((H - 1) / m) + 1); return [w, h, LX / (w - 1)]; };
    const campo = (G, fn, fine) => { if (!fine && G.dx < cella * 1.5) { const Q = griglia(...livello(2)); Q.z = campo(Q, fn); return passaA(Q, G.w, G.h, G.dx).z; } const o = new Float32Array(G.N); for (let y = 0; y < G.h; y++) for (let x = 0; x < G.w; x++) o[y * G.w + x] = fn((x / (G.w - 1) - 0.5) * LX, (y / (G.h - 1) - 0.5) * LY); return o; };
    const quantile = (a, q) => { const s = Float32Array.from(a).sort(); return s[clamp(Math.floor(q * (s.length - 1)), 0, s.length - 1)]; };

    // 1. pianta grossolana: mare, montagne, conche pianeggianti
    let G = griglia(...livello(4)), T = campo(G, P.terra); const quotaMare = { continente: 0.95, pangea: 0.95, fiordi: 0.9, isole: 0.93, atollo: 1, canyon: 0.97 }[tipo];
    const soglia = quantile(T, (1 - P.terraQ) * quotaMare), mareIn = (Q, TT) => { for (let i = 0; i < Q.N; i++) Q.base[i] = TT[i] <= soglia ? 1 : 0; };
    mareIn(G, T); if (opz.pianure === false) P.siti = []; if (!P.siti) P.siti = scegliSiti(P, G, distanza(G.base, G.w, G.h, G.dx), LX, LY);
    const rs = Math.min(1000, LY * 0.15), conca = (x, y) => { let m = 0; for (const s of P.siti) m = Math.max(m, Math.exp(-Math.pow(((x - s[0]) ** 2 + (y - s[1]) ** 2) / (rs * rs), 1.5))); return m; };
    // piana alluvionale attorno a ogni sito: il terreno sale adagio e poi sempre piu' ripido, come ai piedi dei monti veri
    const piana = (x, y) => { let b = 1e9; for (const s of P.siti) { const d = Math.hypot(x - s[0], y - s[1]) * (1 + 0.3 * P.nB(x / 800, y / 800, 2)), e = Math.max(0, d - (tg ? 230 : 330)); b = Math.min(b, 14 + d * 0.012 + e * e / (tipo === 'fiordi' ? 1000 : tg ? 1800 : 700)); } return b; };
    const kConca = 0.55, alza = (x, y) => Math.max(0.03, P.alza(x, y)) * (1 - kConca * conca(x, y));
    const pieghe = opz.pianure === false ? strati(seed, LY) : () => 1, roccia = (x, y) => pieghe(x, y) * Math.exp(0.55 * P.nK(x / 2600, y / 2600, 3)) * (1 + 0.8 * conca(x, y));   // rocce tenere e dure

    if (tipo === 'atollo') G = faiAtollo(G); else if (tipo === 'canyon') G = faiCanyon(G); else G = faiMonti(G);
    const { z, N } = G;

    // 5. quota terra giusta, fondali, pianori per gli aeroporti
    const livella = () => { const q = quantile(z, 1 - P.terraQ); for (let i = 0; i < N; i++) z[i] -= q; };
    livella();
    if (tipo !== 'atollo' && tipo !== 'canyon') {   // onde: spianano punte e calette piu' strette di un centinaio di metri
      const B = griglia(W, H, cella); B.z.set(z); liscia(B, 0.9, tipo === 'fiordi' ? 4 : 14); const lim = tipo === 'fiordi' ? 12 : 26; for (let i = 0; i < N; i++) { const p = smooth(lim, lim * 0.25, Math.abs(z[i])); z[i] = lerp(z[i], B.z[i], p); } livella();
    }
    for (let i = 0; i < N; i++) G.base[i] = z[i] <= 0 ? 1 : 0;
    const siti = []; for (const c of P.siti) { const t = terrazza(G, P, c, siti, LX, LY) || terrazza(G, P, c, siti, LX, LY, 0.17, 0.3); if (t) siti.push(t); }
    const base = () => { for (let i = 0; i < N; i++) G.base[i] = z[i] <= 0 ? 1 : 0; };
    G.ex = null;   // da qui la griglia normale, la stessa con cui il gioco traccia i fiumi
    for (let giro = 0; giro < 8; giro++) {
      if (giro === 3 || giro === 5) for (let j = 0; j < siti.length; j++) if (!siti[j].ok) { const v = siti[j], n = terrazza(G, P, [(v.X / (W - 1) - 0.5) * LX, (v.Y / (H - 1) - 0.5) * LY], siti.filter(o => o !== v).concat([{ X: v.X, Y: v.Y }]), LX, LY, 0.19, 0.42); if (n) siti[j] = n; }   // posto sbagliato: se ne cerca un altro
      for (const t of siti) if (!t.ok) spiana(G, P, t, t.alzo = (t.alzo || 0) + (giro ? 3 : 0), siti);
      devia(G, siti); base(); acqua(G);
      for (let i = 0; i < N; i++) if (!G.base[i] && G.f[i] > z[i]) z[i] = G.f[i];
      let bene = true; for (const t of siti) { Object.assign(t, sitoBuono(G, t)); if (!t.ok) bene = false; } if (bene) break;
    }
    // niente briciole di terra o pozzanghere di mare; la quota di terra si rimette a posto muovendo la sola riva
    const macchie = (dentro, minimo, metti) => { const seen = new Uint8Array(N), q = G.pila; for (let s = 0; s < N; s++) { if (seen[s] || !dentro(s)) continue; let a = 0, b = 0; q[b++] = s; seen[s] = 1; while (a < b) { const c = q[a++], x = c % W; for (const n of [x ? c - 1 : -1, x < W - 1 ? c + 1 : -1, c - W, c + W]) if (n >= 0 && n < N && !seen[n] && dentro(n)) { seen[n] = 1; q[b++] = n; } } if (b < minimo) for (let j = 0; j < b; j++) z[q[j]] = metti; } };
    macchie(i => z[i] > 0, 14, -2); macchie(i => z[i] <= 0, tipo === 'pangea' ? 30 : 60, 2);
    let terra = 0; for (let i = 0; i < N; i++) if (z[i] > 0) terra++;
    let manca = Math.round(P.terraQ * N) - terra; const vietato = new Uint8Array(N); for (const t of siti) { const R = SITO.L / 2 / cella + 5; for (let i = 0; i < N; i++) if (Math.hypot(i % W - t.X, ((i / W) | 0) - t.Y) < R) vietato[i] = 1; }
    for (let g = 0; g < 60 && Math.abs(manca) > N * 0.001; g++) { const su = manca > 0, riva = []; for (let y = 3; y < H - 3; y++) for (let x = 3; x < W - 3; x++) { const i = y * W + x; if (z[i] > 0 === su || vietato[i]) continue; let n = 0; for (let d = 0; d < 8; d++) if (z[i + DY[d] * W + DX[d]] > 0 === su) n++; if (n >= 3) riva.push([su ? -z[i] : z[i], i]); } riva.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const k = Math.min(Math.abs(manca), Math.max(20, riva.length >> 2), riva.length); if (!k) break; for (let j = 0; j < k; j++) z[riva[j][1]] = su ? 2 : -2; manca += su ? -k : k; }
    // cornice di mare
    for (let i = 0; i < N; i++) { const x = i % W, y = (i / W) | 0; if ((x < 3 || y < 3 || x >= W - 3 || y >= H - 3) && z[i] > -3) z[i] = -3; }
    const suolo = new Uint8Array(N); for (let i = 0; i < N; i++) suolo[i] = z[i] > 0 ? 1 : 0;
    const dT = distanza(suolo, W, H, cella);   // sott'acqua non serve rilievo: un fondale liscio che scende dalla riva
    const bagno = griglia(W, H, cella); for (let i = 0; i < N; i++) { if (suolo[i]) bagno.base[i] = 1; else bagno.z[i] = Math.max(-115, -1 - dT[i] * 0.06); }
    liscia(bagno, 0.8, 3);
    // 6. metri -> 0..1
    let mx = 0; for (let i = 0; i < N; i++) if (z[i] > mx) mx = z[i]; const k = mx > 649 ? 649 / mx : 1, out = new Float32Array(N);
    for (let i = 0; i < N; i++) out[i] = suolo[i] ? Math.max(MARE + 0.0015, MARE + z[i] * k / TOP * (1 - MARE)) : Math.min(MARE - 0.0005, MARE + bagno.z[i] / FONDO * MARE);
    creaRilievo.ultimo = { siti: siti.map(t => ({ x: Math.round(t.X), y: Math.round(t.Y), gradi: t.k * 22.5, dislivello: +(t.dislivello * k).toFixed(1), torrente: t.fiume, mare: t.mare, giri: t.alzo / 3, ok: t.ok })), altezza: mx * k };
    return out;

    // ------------------------------------------------ monti, isole e fiordi: sollevamento contro erosione
    function faiMonti(G) {
      const fj = tipo === 'fiordi', prep = (Q, s) => { T = campo(Q, P.terra); mareIn(Q, T); irregolare(Q, seed + s, 0.8); return [campo(Q, alza), campo(Q, roccia)]; };
      let [U, K] = prep(G, 1); const dM = distanza(G.base, G.w, G.h, G.dx), c0 = campo(G, conca);
      // superficie di partenza: vecchie colline larghe, che decidono dove passeranno i primi fiumi
      const z0 = campo(G, (x, y) => 0.5 + 0.6 * P.nK(x / 1900 + 9, y / 1900, 4));
      for (let i = 0; i < G.N; i++) { U[i] *= 0.52; K[i] *= 0.02; const riva = smooth(0, fj ? 420 : 1300, dM[i]); G.z[i] = G.base[i] ? -P.annega : riva * (fj ? 380 + 190 * z0[i] : 240 * z0[i]) * (1 - (fj ? 0.7 : 0.9) * c0[i]) + 6 * P.nB(i * 0.37, (i % 97) * 0.21, 1); }
      let tetto = campo(G, piana); const sotto = Q => { for (let i = 0; i < Q.N; i++) if (!Q.base[i] && Q.z[i] > tetto[i]) Q.z[i] = tetto[i]; };
      for (let s = 0; s < (fj ? 9 : 48); s++) { erodi(G, fj ? 9 : 22, U, K, P.A0 * 1.3, 0); sotto(G); frane(G, P.taglio * 0.8, 1); if (s % 6 === 5) liscia(G, 0.2, 1); }
      const k = (P.quota + P.annega * 0.6) / Math.max(1, quantile(G.z, 0.9995) + P.annega); for (let i = 0; i < G.N; i++) G.z[i] = (G.z[i] + P.annega) * k - P.annega;
      for (const m of [2, 1]) {
        G = passaA(G, ...livello(m)); [U, K] = prep(G, m + 1); tetto = campo(G, piana); sotto(G); const mosso = campo(G, (x, y) => P.nB(x / 170, y / 170, 2), true);
        for (let i = 0; i < G.N; i++) { U[i] *= 0.52 * k; K[i] *= 0.02; if (G.base[i]) G.z[i] = -P.annega; else G.z[i] = Math.max(-P.annega + 0.1, G.z[i] + mosso[i] * (m === 2 ? 7 : 3)); }
        for (let s = 0; s < (m === 2 ? (fj ? 4 : 12) : (fj ? 3 : 5)); s++) { erodi(G, m === 2 ? 10 : 5, U, K, P.A0, 0); frane(G, P.taglio, 1); }
      }
      acqua(G); tieni(G, K);
      if (tipo === 'fiordi') ghiacci(G); else {
        // fondovalle: i fiumi grandi spianano una striscia larga in proporzione alla portata
        const c = []; for (let i = 0; i < G.N; i++) { const A = G.acc[i] * cella * cella; if (!G.base[i] && A > 4e5) { const q = 55 * Math.pow(A / 1e6, 0.42) * (tipo === 'isole' ? 0.8 : 1.5) * (P.gr ? 0.5 / P.gr : 1); c.push(opz.pianure === false ? culla(i, G.z[i], Math.min(q * 0.75, 200)) : { i, z: G.z[i] + 0.3, r: Math.min(q, 330), t: 0.025, p: 1 }); } } scava(G, c);
      }
      if (P.vulcani) for (const v of P.vulcani) {   // vulcani giovani: cono poco inciso e cratere
        const q = P.quota * v.q * 0.8, rc = v.r * 0.13; for (let i = 0; i < G.N; i++) { if (G.base[i]) continue; const x = (i % G.w) * cella - LX / 2 - v.x, y = ((i / G.w) | 0) * cella - LY / 2 - v.y, d = Math.hypot(x, y); if (d > v.r) continue; const cono = q * Math.pow(Math.max(0, 1 - d / (v.r * 0.95)), 1.45) - (d < rc ? (rc - d) * 0.5 : 0), t = 0.75 * smooth(v.r * 0.75, v.r * 0.3, d); G.z[i] = lerp(G.z[i], Math.max(cono, 0), t * (1 - conca(x + v.x, y + v.y))); }
      }
      frane(G, P.taglio, 2); liscia(G, P.gr ? 0.3 : 0.5, 1);
      if (fj && !P.gr) for (let i = 0; i < G.N; i++) if (G.z[i] > 0) G.z[i] = 330 * (1 - Math.exp(-G.z[i] / 300));   // le cime dei fiordi veri sono altopiani smussati: si abbassano le punte, l'acqua scorre uguale
      return G;
    }
    // Ghiacciai: seguono le valli grandi, le allargano a U e scavano sotto il livello del mare; circhi in testa alle valli
    function ghiacci(G) {
      const c = [], nq = P.nA; let max = 0; for (let i = 0; i < G.N; i++) if (!G.base[i] && G.z[i] > max) max = G.z[i];
      for (let i = 0; i < G.N; i++) {
        const A = G.acc[i] * cella * cella, x = i % G.w, y = (i / G.w) | 0;
        if (A > 7e5) { const q = Math.pow(Math.min(A, 2e7) / 1e6, 0.3), w = Math.min(LY * 0.075, 210 * q) * (1 + 0.25 * nq(x / 40, y / 40, 1)), t = 170 * Math.pow(q, 0.8); if (!G.base[i]) c.push({ i, z: Math.max(-115 - P.annega, G.z[i] - 38 * q), r: w * 1.55, w, t, p: 2 }); }
        else if (A > 1.1e5 && A < 1.6e5 && G.z[i] > max * 0.45 && !G.base[i] && (i * 2654435761 >>> 0) % 3 === 0) { const w = 150 + 90 * (0.5 + 0.5 * nq(x / 9, y / 9, 1)); c.push({ i, z: G.z[i] - 18, r: w * 1.35, w, t: 105, p: 2 }); }
      }
      for (const b of P.bracci) for (const p of b.pts) { if (p[2] < 0.75) continue; const X = Math.round((p[0] / LX + 0.5) * (G.w - 1)), Y = Math.round((p[1] / LY + 0.5) * (G.h - 1)), i = Y * G.w + X; if (X < 1 || Y < 1 || X >= G.w - 1 || Y >= G.h - 1) continue; const f = Math.max(0, p[2] - 1), w = b.w * (1.05 - 0.35 * f); c.push({ i, z: f * 130 - 8, r: w * 1.6, w, t: 190, p: 2 }); }
      scava(G, c);
    }

    // ------------------------------------------------ canyon: altopiano a strati, inciso dal basso
    function faiCanyon(G0) {
      let G = griglia(...livello(2)), T = campo(G, P.terra); mareIn(G, T); const Hp = P.quota, dM = distanza(G.base, G.w, G.h, G.dx);
      const larg = 420 + 260 * r(), forma = campo(G, (x, y) => 0.5 + 0.5 * P.nB(x / 2600 + 3, y / 2600, 2)), alto = campo(G, (x, y) => P.nA(x / 1900, y / 1900 + 6, 3));
      const fiume = new Uint8Array(G.N), quota = new Float32Array(G.N).fill(1e9), np = P.fiume.length; P.fiume.forEach((p, k) => { const x = Math.round((p[0] / LX + 0.5) * (G.w - 1)), y = Math.round((p[1] / LY + 0.5) * (G.h - 1)); if (x < 0 || y < 0 || x >= G.w || y >= G.h) return; const i = y * G.w + x; fiume[i] = 1; quota[i] = Math.min(quota[i], 2 + Hp * 0.2 * Math.pow(1 - k / np, 1.6)); });
      irregolare(G, seed + 1, 0.85); const U = new Float32Array(G.N), K = campo(G, roccia); for (let i = 0; i < G.N; i++) { K[i] *= 0.02; const riva = smooth(0, larg * (0.6 + 1.6 * forma[i]), dM[i]); G.z[i] = G.base[i] ? -P.annega : 3 + Hp * (0.1 + 0.66 * riva + 0.1 * forma[i]) + Hp * 0.24 * smooth(0.22, 0.4, alto[i]) * riva + 26 * P.nK(i % G.w / 24, ((i / G.w) | 0) / 24, 4); }
      // idrografia dolce sull'altopiano: il fiume e' gia' la valle piu' bassa
      const dF = distanza(fiume, G.w, G.h, G.dx); for (let i = 0; i < G.N; i++) if (!G.base[i]) G.z[i] -= Hp * 0.2 * Math.exp(-dF[i] / 1500);
      for (let i = 0; i < G.N; i++) if (fiume[i] && !G.base[i]) G.z[i] -= 12; for (let s = 0; s < 6; s++) erodi(G, 1.2, U, K, 3e4, 0);
      // il fiume principale si approfondisce, gli affluenti risalgono
      const fissa = () => { for (let i = 0; i < G.N; i++) if (fiume[i] && !G.base[i]) G.z[i] = Math.min(G.z[i], quota[i]); };
      for (let s = 0; s < 16; s++) { fissa(); erodi(G, 5, U, K, 0, 1.5e5); } fissa();
      const vecchio = G; G = passaA(G, ...livello(1)); T = campo(G, P.terra); mareIn(G, T); irregolare(G, seed + 2, 0.85);
      // riporta il tracciato esatto sulla griglia fitta
      let ult = -1; P.fiume.forEach((p, k) => { const x = Math.round((p[0] / LX + 0.5) * (G.w - 1)), y = Math.round((p[1] / LY + 0.5) * (G.h - 1)), i = y * G.w + x; if (i === ult || x < 1 || y < 1 || x >= G.w - 1 || y >= G.h - 1) return; ult = i; const q = 2 + Hp * 0.2 * Math.pow(1 - k / np, 1.6); for (let d = -1; d < 8; d++) { const j = d < 0 ? i : i + DY[d] * G.w + DX[d]; if (!G.base[j]) G.z[j] = Math.min(G.z[j], q + (d < 0 ? 0 : 1.5)); } });
      const U1 = new Float32Array(G.N), K1 = campo(G, roccia); for (let i = 0; i < G.N; i++) { K1[i] *= 0.02; if (G.base[i]) G.z[i] = -P.annega; else G.z[i] += 1.6 * P.nK((i % G.w) / 7, ((i / G.w) | 0) / 7, 2); }
      for (let s = 0; s < 4; s++) erodi(G, 3, U1, K1, 0, 6e4);
      // strati: roccia dura = parete, tenera = scarpata, ogni tanto un gradino piano. Da ogni punto basso la parete sale secondo gli strati
      const passo = 0.5, nT = Math.ceil(900 / passo), pend = new Float32Array(nT); let q = 0; while (q < 900) { const duro = 28 + r() * 38, tenero = 30 + r() * 45, pianoro = r() < 0.45 ? 5 + r() * 6 : 0; for (const [s, g] of [[tenero, 0.3 + r() * 0.12], [duro, 1.28], [pianoro, 0.07]]) { for (let a = 0; a < s; a += passo) { const j = Math.floor((q + a) / passo); if (j < nT) pend[j] = g; } q += s; } }
      const sali = d => { const t = new Float32Array(nT); for (let j = 0; j < nT; j++) { let a = j, m = d; while (a < nT && m > 0) { m -= passo / pend[a]; a++; } t[j] = a * passo + (m < 0 && a > j ? m * pend[a - 1] : 0) + 0; } return t; }, s1 = sali(cella), s2 = sali(cella * R2), su = (t, v) => { if (v < 0) return v + 20; const f = v / passo, j = Math.min(nT - 2, f | 0); return t[j] + (t[j + 1] - t[j]) * (f - j); };
      const { w, h, z } = G, vario = campo(G, (x, y) => clamp(1 + 0.55 * P.nW(x / 260, y / 260, 3), 0.55, 1.6), true);   // roccia piu' o meno friabile: pareti frastagliate
      const alto1 = (s, v, i) => v + (su(s, v) - v) * vario[i];
      for (let g = 0; g < 2; g++) {
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; let v = z[i]; if (x) v = Math.min(v, alto1(s1, z[i - 1], i)); if (y) { v = Math.min(v, alto1(s1, z[i - w], i)); if (x) v = Math.min(v, alto1(s2, z[i - w - 1], i)); if (x < w - 1) v = Math.min(v, alto1(s2, z[i - w + 1], i)); } z[i] = v; }
        for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) { const i = y * w + x; let v = z[i]; if (x < w - 1) v = Math.min(v, alto1(s1, z[i + 1], i)); if (y < h - 1) { v = Math.min(v, alto1(s1, z[i + w], i)); if (x) v = Math.min(v, alto1(s2, z[i + w - 1], i)); if (x < w - 1) v = Math.min(v, alto1(s2, z[i + w + 1], i)); } z[i] = v; }
      }
      liscia(G, 0.3, 1); return G;
    }

    // ------------------------------------------------ atollo: anello di scogliera sollevata, varchi, resto di vulcano nella laguna
    function faiAtollo() {
      const G = griglia(W, H, cella), T = campo(G, P.terra), s = quantile(T, 1 - P.terraQ); for (let i = 0; i < G.N; i++) G.base[i] = T[i] <= s ? 1 : 0;
      const d = distanza(G.base, W, H, cella), U = new Float32Array(G.N), K = new Float32Array(G.N).fill(0.02), a = r() * 6.283, alt = 18 + r() * 26;
      for (let i = 0; i < G.N; i++) {
        if (G.base[i]) { G.z[i] = -2 - Math.min(20, (s - T[i]) * 10); continue; } const x = (i % W) * cella - LX / 2, y = ((i / W) | 0) * cella - LY / 2, [dr, t] = P.anello(x, y);
        const lato = 0.5 + 0.5 * Math.cos(t - a), h = 4 + alt * Math.pow(lato, 1.5);   // un lato piu' sollevato, come Makatea
        let v = 2 + h * (0.55 * smooth(0, 70, d[i]) + 0.45 * smooth(110, 190, d[i])) + 2.2 * P.nK(x / 210, y / 210, 3) * smooth(0, 120, d[i]) + (dr > 0 ? 3 : 0) * smooth(0, 60, d[i]) * smooth(180, 90, d[i]);
        if (P.cuore) { const [cx, cy, cr] = P.cuore, q = Math.hypot(x - cx, y - cy), m = 1 + 0.75 * P.nB(x / 620, y / 620, 3); if (q < cr * 2) v = Math.max(v * smooth(cr * 2.2, cr * 1.6, q) * 0, 2 + P.quota * m * Math.pow(Math.max(0, 1 - q / (cr * 1.45)), 1.25)); }
        G.z[i] = Math.max(1.8, v);
      }
      irregolare(G, seed + 1, 0.85); for (let k = 0; k < 10; k++) erodi(G, 5, U, K, 1.2e3, 5e3); for (let i = 0; i < G.N; i++) if (!G.base[i]) G.z[i] = Math.max(1.8, G.z[i]);
      frane(G, 0.85, 2); liscia(G, 0.5, 2); return G;
    }
  }
  // ---------------------------------------------------------------- tipi di prova, non ancora nel contratto del gioco
  // catena: il cuore di una terra piu' grande, senza mare attorno
  function catenaMontuosa(seed, W, H, cella, opz) {
    const q = opz && opz.grande ? 1.22 : 1.45, w = Math.round(W * q), h = Math.round(H * q), e = creaRilievo(seed, 'pangea', w, h, cella, Object.assign({ senzaLaghi: true }, opz)), o = new Float32Array(W * H), x0 = (w - W) >> 1, y0 = (h - H) >> 1; for (let y = 0; y < H; y++) o.set(e.subarray((y + y0) * w + x0, (y + y0) * w + x0 + W), y * W); return o;
  }
  // amazzonia: grande fiume a meandri (larghezza = lunghezza d'onda / 11, come nei fiumi veri), argini, lanche, golena e terra firme incisa
  function amazzonia(seed, W, H, cella) {
    const r = caso(seed * 31 + 77), nA = rumore(seed + 5), nB = rumore(seed + 6), LX = (W - 1) * cella, LY = (H - 1) * cella, G = griglia(W, H, cella), N = G.N;
    const lam = LY * 0.36 * (0.9 + r() * 0.2), lar = lam / 11, f0 = r() * 6;
    const corso = (x, y, dir, lungo, lm, fase, forza, stop) => { const p = []; let s = 0; const y0 = y; while (s < lungo && x > -LX * 0.56 && x < LX * 0.56 && y > -LY * 0.56 && y < LY * 0.56) { p.push([x, y]); if (stop && stop(x, y)) break; const a = dir - (dir === 0 ? clamp((y - y0) / (LY * 0.3), -0.8, 0.8) : 0) + forza * (0.85 + 0.3 * nA(s / lm / 2, fase, 2)) * Math.sin(6.283 * s / (lm * 1.7) + fase + 0.9 * nB(s / lm / 1.7, fase + 3, 2)); x += Math.cos(a) * 20; y += Math.sin(a) * 20; s += 20; } return p; };
    const Y0 = (r() - 0.5) * LY * 0.2, fiume = corso(-LX * 0.55, Y0, 0, 1e6, lam, f0, 1.85), acquaDi = new Float32Array(N).fill(1e9), lanca = new Float32Array(N).fill(1e9);
    const segna = (o, pts, w) => { for (const p of pts) { const X = (p[0] / LX + 0.5) * (W - 1), Y = (p[1] / LY + 0.5) * (H - 1), R = Math.ceil(w * 1.2 / cella) + 3; for (let y = Math.max(0, Math.floor(Y - R)); y <= Math.min(H - 1, Y + R); y++) for (let x = Math.max(0, Math.floor(X - R)); x <= Math.min(W - 1, X + R); x++) { const d = Math.hypot(x - X, y - Y) * cella - w / 2, i = y * W + x; if (d < o[i]) o[i] = d; } } };
    segna(acquaDi, fiume, lar);
    const vicino = (x, y) => fiume.some((p, k) => k % 5 === 0 && Math.hypot(p[0] - x, p[1] - y) < lar * 0.4);
    for (const s of [-1, 1]) segna(acquaDi, corso((r() - 0.5) * LX * 0.7, s * LY * 0.55, -s * Math.PI / 2, 1e6, lam * 0.3, r() * 6, 1.1, vicino), Math.max(45, lar * 0.24));
    // lanche: pezzi di un corso piu' vecchio, tagliati fuori
    const vecchio = corso(-LX * 0.55, Y0 + (r() - 0.5) * lam * 0.3, 0, 1e6, lam * 0.8, f0 + 2.6, 2.05); for (let k = 0; k < 16; k++) { const a = (r() * vecchio.length) | 0, L = (lam * (0.4 + r() * 0.4) / 20) | 0; segna(lanca, vecchio.slice(a, a + L), lar * (0.45 + r() * 0.3)); }
    const d = distanza(Uint8Array.from(acquaDi, v => v <= 0 ? 1 : 0), W, H, cella), asse = new Float32Array(W); for (let x = 0; x < W; x++) { let s = 0, n = 0; const X = (x / (W - 1) - 0.5) * LX; for (const p of fiume) { const w = Math.exp(-(((p[0] - X) / lam) ** 2)); s += p[1] * w; n += w; } asse[x] = s / Math.max(1e-9, n); }
    const U = new Float32Array(N), K = new Float32Array(N).fill(0.02), firme = new Float32Array(N);
    for (let i = 0; i < N; i++) { const x = ((i % W) / (W - 1) - 0.5) * LX, y = (((i / W) | 0) / (H - 1) - 0.5) * LY, dv = Math.abs(y - asse[i % W]) + 420 * nA(x / 1500, y / 1500, 4); firme[i] = dv - lam * 0.62; G.base[i] = acquaDi[i] <= 0 || firme[i] < 0 && d[i] < 40 ? 1 : 0; G.z[i] = G.base[i] ? 1 : 3 + smooth(0, 160, firme[i]) * (38 + 26 * nB(x / 2400, y / 2400, 4)) + 1.5 * nA(x / 200, y / 200, 2); }
    irregolare(G, seed, 0.85); for (let s = 0; s < 26; s++) { erodi(G, 12, U, K, 2.5e3, 0); frane(G, 0.36, 1); }
    liscia(G, 0.6, 2); const out = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const x = (i % W) * cella, y = ((i / W) | 0) * cella; let z = G.z[i]; const g = smooth(140, -60, firme[i]);
      const golena = 3.2 + 2.6 * Math.exp(-d[i] / 140) + (d[i] < 700 ? 0.55 * Math.sin((d[i] + 120 * nB(x / 900, y / 900, 2)) / 30) * Math.exp(-d[i] / 260) : 0) + 2.4 * nA(x / 520, y / 520, 4); z = lerp(Math.max(2, z), Math.max(1.8, golena), g);
      if (acquaDi[i] <= 0) z = -2 - Math.min(16, -acquaDi[i] * 0.12); else if (lanca[i] <= 0 && firme[i] < 60 && acquaDi[i] > lar * 0.55) z = -2; else z = Math.max(1.8, z);
      out[i] = z > 0 ? MARE + z / TOP * (1 - MARE) : MARE + z / FONDO * MARE;
    }
    return out;
  }
  // ritaglia il centro di una griglia piu' larga (i bordi, dove l'acqua esce, restano fuori) e passa a 0..1
  function ritaglia(G, W, H) { const o = new Float32Array(W * H), x0 = (G.w - W) >> 1, y0 = (G.h - H) >> 1; let mx = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = o[y * W + x] = Math.max(1.5, G.z[(y + y0) * G.w + x + x0]); if (v > mx) mx = v; } const k = mx > 649 ? 649 / mx : 1; for (let i = 0; i < o.length; i++) o[i] = MARE + o[i] * k / TOP * (1 - MARE); return o; }
  // corso irregolare: anse di lunghezza e ampiezza diverse. vieta(x, y, n) = vero se il punto non va bene
  function corsoLibero(r, n1, n2, da, a, ansa, L, passo) {
    for (let prova = 0; prova < 12; prova++) {
      const p = [], f = r() * 900, amp = ansa * (1 - prova * 0.075); let [x, y] = da, s = 0, dir = Math.atan2(a[1] - y, a[0] - x), ok = true;
      while (p.length < 5000) {
        p.push([x, y]); const m = Math.atan2(a[1] - y, a[0] - x), resta = Math.hypot(a[0] - x, a[1] - y); if (resta < passo * 2) break; const quieto = smooth(0, L * 1.2, resta);
        const w = m + quieto * amp * (0.35 + 0.65 * smooth(-0.35, 0.35, n2(s / (L * 4), f, 1))) * 2.6 * n1(s / L, f + 3, 2); let dd = w - dir; dd = Math.atan2(Math.sin(dd), Math.cos(dd)); dir += clamp(dd, -passo / 170, passo / 170) ; if (resta < 400) dir = m; x += Math.cos(dir) * passo; y += Math.sin(dir) * passo; s += passo;
      }
      if (p.length >= 5000) continue; for (let i = 0; i < p.length && ok; i += 4) for (let j = i + 40; j < p.length; j += 4) if (Math.hypot(p[i][0] - p[j][0], p[i][1] - p[j][1]) < 420) { ok = false; break; }
      if (ok) return p;
    }
    const p = [], n = Math.ceil(Math.hypot(a[0] - da[0], a[1] - da[1]) / passo); for (let i = 0; i <= n; i++) p.push([lerp(da[0], a[0], i / n), lerp(da[1], a[1], i / n)]); return p;
  }
  // canyon: un altopiano quasi intatto inciso da un grande fiume. Ogni affluente risale con la pendenza che la sua acqua permette, finche' non
  // raggiunge l'altopiano; da ogni fondo la parete sale strato per strato
  function altopiano(seed, W, H, cella) {
    const r = caso(seed * 131 + 9), nA = rumore(seed + 21), nB = rumore(seed + 22), nK = rumore(seed + 23), w = Math.round(W * 1.3), h = Math.round(H * 1.3), G = griglia(w, h, cella), N = G.N, LX = (w - 1) * cella, LY = (h - 1) * cella;
    const Hp = 430 + 90 * r(), ansa = r() < 0.5 ? 1.7 : 0.85, lar = 70 + 70 * r(), giu = r() < 0.5, a0 = (r() - 0.5) * 0.7, P0 = new Float32Array(N), dF = new Float32Array(N), T = new Float32Array(N).fill(1e9);
    const met = i => [(i % w) * cella - LX / 2, ((i / w) | 0) * cella - LY / 2], cel = (x, y) => { const X = Math.round((x + LX / 2) / cella), Y = Math.round((y + LY / 2) / cella); return X < 0 || Y < 0 || X >= w || Y >= h ? -1 : Y * w + X; };
    const yy = LX * 0.5 * Math.tan(a0) * 0.8, fiume = corsoLibero(r, nA, nB, [-LX * 0.5, clamp(-yy, -LY * 0.36, LY * 0.36)], [LX * 0.5, clamp(yy, -LY * 0.36, LY * 0.36)], ansa, 1500 + 1300 * r(), 20); if (giu) fiume.forEach(p => { p[0] = -p[0]; });
    const corsi = [[fiume, lar, 3, 0]]; const nf = r() < 0.6 ? 1 : 0;
    for (let k = 0; k < nf; k++) { const j = Math.floor(fiume.length * (0.35 + r() * 0.35)), q = fiume[j], su = q[1] > 0 ? -1 : 1; let tr = corsoLibero(r, nB, nA, [q[0] + (r() - 0.5) * LX * 0.3, su * LY * 0.5], q, ansa * 0.8, 1300 + 700 * r(), 20), qui = j;
      for (let a = 0; a < tr.length; a++) { const b = fiume.findIndex(m => Math.hypot(m[0] - tr[a][0], m[1] - tr[a][1]) < lar * 1.3); if (b >= 0) { tr = tr.slice(0, a + 1).concat([fiume[b]]); qui = b; break; } }   // si ferma dove incontra il fiume
      corsi.push([tr.reverse(), lar * 0.7, 3 + qui * 0.02, 1]); }
    for (const [p, l, q0, rov] of corsi) p.forEach((q, k) => { const i = cel(q[0], q[1]); if (i >= 0) T[i] = Math.min(T[i], q0 + k * (rov ? 0.09 : 0.02)); });
    const src = Uint8Array.from(T, v => v < 1e8 ? 1 : 0), d0 = distanza(src, w, h, cella); dF.set(d0);
    const tx = (r() - 0.5) * 0.16, ty = (r() - 0.5) * 0.16;
    for (let i = 0; i < N; i++) { const [x, y] = met(i), n = nA(x / 5200 + 5, y / 5200, 3), gr = nB(x / 1900, y / 1900 + 4, 4); let v = 0.76 + tx * x / LX * 2 + ty * y / LY * 2 + 0.13 * n; v += 0.04 * smooth(0.02, 0.14, gr) + 0.07 * smooth(0.36, 0.44, gr) + 0.03 * nK(x / 700, y / 700, 3); P0[i] = Hp * v; G.base[i] = src[i]; G.z[i] = src[i] ? 0 : P0[i] - Hp * 0.34 * Math.exp(-dF[i] / 1500) + 5 * nK(x / 160, y / 160, 2); }
    if (film) film('plateau', G, P0);
    irregolare(G, seed + 3, 0.95); const U = new Float32Array(N), K = new Float32Array(N); for (let i = 0; i < N; i++) { const [x, y] = met(i); K[i] = 0.02 * Math.exp(0.9 * nK(x / 2100 + 7, y / 2100, 3)); } tieni(G, K);
    for (let s = 0; s < 9; s++) erodi(G, 1.1, U, K, 0, 0); acqua(G);
    if (film) film('route', G, G.z.map((v, i) => src[i] ? T[i] : v + 8));
    // altopiano appena inciso
    for (let i = 0; i < N; i++) P0[i] = Math.min(P0[i], G.base[i] ? 1e9 : lerp(P0[i], G.z[i], 0.16));
    const Z = new Float32Array(N), canale = new Uint8Array(N), { ord, dir, acc } = G, a1 = cella * cella;
    for (let j = 0; j < N; j++) { const i = ord[j], q = dir[i]; if (src[i]) { Z[i] = T[i]; canale[i] = 1; continue; } Z[i] = P0[i]; if (q < 0 || !canale[q]) continue; const A = acc[i] * a1; if (A < 3e4) continue; const [x, y] = met(i), forza = Math.exp(1.5 * nK(x / 3000, y / 3000 + 9, 2)), S = Math.min(1.1, 62 * forza * Math.pow(A, -0.45)), v = Z[q] + S * cella * G.lun[i]; if (v < P0[i] - 4) { Z[i] = v; canale[i] = 1; } }
    // fondo piatto del fiume grande
    for (const [p, l] of corsi) for (let k = 0; k < p.length; k++) { const X = Math.round((p[k][0] + LX / 2) / cella), Y = Math.round((p[k][1] + LY / 2) / cella), i0 = cel(p[k][0], p[k][1]); if (i0 < 0) continue; const R = Math.ceil(l * 1.5 / cella), m = l * (1 + 0.35 * nB(k / 60, l, 2)); for (let y = Math.max(0, Y - R); y <= Math.min(h - 1, Y + R); y++) for (let x = Math.max(0, X - R); x <= Math.min(w - 1, X + R); x++) { const d = Math.hypot(x - X, y - Y) * cella, i = y * w + x; if (d <= m) Z[i] = Math.min(Z[i], T[i0] + d * 0.05); } }
    if (film) film('channels', G, Z, canale);
    // strati
    const passo = 0.5, nT = 1500, pend = new Float32Array(nT); let q = 0; while (q < nT) for (const [s, g] of [[22 + r() * 40, 0.42 + r() * 0.15], [26 + r() * 45, 1.5 + r() * 0.5], [r() < 0.55 ? 4 + r() * 9 : 0, 0.09]]) for (let a = 0; a < s && q < nT; a += passo) pend[q++] = g;
    const sali = d => { const t = new Float32Array(nT); for (let j = 0; j < nT; j++) { let a = j, m = d; while (a < nT && m > 0) { const c = passo / pend[a]; if (c > m) break; m -= c; a++; } t[j] = a * passo + (a < nT ? m * pend[a] : 0); } return t; }, s1 = sali(cella), s2 = sali(cella * R2);
    const su = (t, v) => { const a = clamp(v / passo, 0, nT - 2), j = a | 0, u = a - j; return lerp(t[j], t[j + 1], u); }, va = new Float32Array(N); for (let i = 0; i < N; i++) { const [x, y] = met(i); va[i] = clamp(1 + 0.8 * nK(x / 300, y / 300, 3), 0.5, 1.7); }
    const da = (i, m, t) => { const v = Z[m] + (su(t, Z[m]) - Z[m]) * va[i]; if (v < Z[i]) Z[i] = v; };
    for (let g = 0; g < 2; g++) {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (x) da(i, i - 1, s1); if (y) { da(i, i - w, s1); if (x) da(i, i - w - 1, s2); if (x < w - 1) da(i, i - w + 1, s2); } }
      for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) { const i = y * w + x; if (x < w - 1) da(i, i + 1, s1); if (y < h - 1) { da(i, i + w, s1); if (x) da(i, i + w - 1, s2); if (x < w - 1) da(i, i + w + 1, s2); } }
    }
    G.z.set(Z); G.base.fill(0); liscia(G, 0.35, 1); return ritaglia(G, W, H);
  }
  // colline: versanti larghi e morbidi, rocce dure e tenere molto diverse, e pianure riempite dai fiumi da cui spuntano i colli
  function colline(seed, W, H, cella) {
    const r = caso(seed * 57 + 13), nA = rumore(seed + 31), nB = rumore(seed + 32), nK = rumore(seed + 33), w0 = Math.round(W * 1.3), h0 = Math.round(H * 1.3), w = Math.ceil(w0 / 2), h = Math.ceil(h0 / 2), dx = cella * 2; let G = griglia(w, h, dx); const N = G.N, LX = (w - 1) * dx, LY = (h - 1) * dx, pieghe = strati(seed, LY);
    const isolati = r() < 0.2, Hp = (isolati ? 370 : 350) + 170 * r(), U = new Float32Array(N), K = new Float32Array(N), met = i => [(i % w) * dx - LX / 2, ((i / w) | 0) * dx - LY / 2], T = new Uint8Array(N);
    const ang = r() * 3.14, c = Math.cos(ang), s = Math.sin(ang), lato = r() < 0.5 ? -1 : 1, R = Math.hypot(LX, LY) / 2;
    // fiumi di valle: uno grande di lato, un altro dalla parte opposta
    for (const [off, L] of isolati ? [] : [[lato * LY * (0.16 + 0.2 * r()), 2400], [-lato * LY * (0.36 + 0.14 * r()), 2000]]) { const p = corsoLibero(r, nA, nB, [-c * R - s * off, -s * R + c * off], [c * R - s * off, s * R + c * off], 0.6, L, 25); for (const q of p) { const X = Math.round((q[0] + LX / 2) / dx), Y = Math.round((q[1] + LY / 2) / dx); if (X >= 0 && Y >= 0 && X < w && Y < h) T[Y * w + X] = 1; } }
    const colli = []; if (isolati) { const n = 11 + (r() * 7 | 0), cx = (r() - 0.5) * LX * 0.3, cy = (r() - 0.5) * LY * 0.25; for (let k = 0; k < n; k++) colli.push([cx + (r() - 0.5) * LX * (k ? 0.85 : 0), cy + (r() - 0.5) * LY * (k ? 0.95 : 0), LY * (k ? 0.06 + 0.11 * r() : 0.27), k ? 0.25 + 0.45 * r() : 0.95, r() * 3.14, 1 + r() * 1.3]); }
    for (let i = 0; i < N; i++) {
      const [x, y] = met(i), px = x + 420 * nB(x / 1700, y / 1700, 3), py = y + 420 * nB(x / 1700 + 9, y / 1700, 3); let u = 0.55 + 0.75 * smooth(-0.5, 0.6, nA(x / 5200, y / 5200, 2));
      if (isolati) { u = 0.02; for (const [a, b, q, f, g, e] of colli) { const m = Math.cos(g), n = Math.sin(g), X = ((px - a) * m + (py - b) * n) / e, Y = (-(px - a) * n + (py - b) * m) * Math.sqrt(e); u += f * Math.exp(-(X * X + Y * Y) / (q * q)); } }
      U[i] = u * 0.5; K[i] = 0.02 * Math.exp(1.1 * nK(x / 1700, y / 1700, 3)) * pieghe(x, y); G.base[i] = T[i]; G.z[i] = T[i] ? 0 : (isolati ? 60 * u : 70) + 45 * nB(x / 2100, y / 2100 + 3, 4);
    }
    for (let i = 0; i < N; i++) { const x = i % w, y = (i / w) | 0; if (!x || !y || x === w - 1 || y === h - 1) G.z[i] = isolati ? 0 : G.z[i] * 0.5; }
    tieni(G, K); irregolare(G, seed + 4, 0.9); for (let k = 0; k < 46; k++) { erodi(G, 22, U, K, 4.2e4, 0); frane(G, isolati ? 0.4 : 0.5, 1); liscia(G, 0.27, 1); }
    const v = Float32Array.from(G.z).sort(), k = Hp / Math.max(1, v[(N * 0.998) | 0]); for (let i = 0; i < N; i++) G.z[i] *= k; if (film) film('scaled', G);
    // fondovalle larghi in proporzione alla portata
    acqua(G); const cc = []; for (let i = 0; i < N; i++) { const A = G.acc[i] * dx * dx / 1e6; if (T[i] || A > 0.5) cc.push(culla(i, G.z[i], T[i] ? 150 + 90 * nB((i % w) / 45, ((i / w) | 0) / 45 + 7, 2) : Math.min(130, 30 * Math.pow(A, 0.45)))); } scava(G, cc);
    liscia(G, 0.5, 1); if (film) film('floors', G);
    // la pianura dei fiumi sale piano e copre i piedi dei colli
    const piano = isolati ? Hp * (0.02 + 0.03 * r()) : Hp * 0.008, gx = (r() - 0.5) * 0.002, gy = (r() - 0.5) * 0.002, m = isolati ? 7 : 2.5;
    for (let i = 0; i < N; i++) { const [x, y] = met(i), p = piano + gx * x + gy * y + 1.5 * nA(x / 900, y / 900, 3), d = G.z[i] - p; G.z[i] = p + (d > m * 12 ? d : m * Math.log1p(Math.exp(d / m))); }
    const lo = isolati ? Math.max(0, piano - 14) : 0; for (let i = 0; i < N; i++) G.z[i] -= lo; if (film) film('plain', G);
    G = passaA(G, w0, h0, cella); for (let i = 0; i < G.N; i++) { const x = (i % w0) * cella, y = ((i / w0) | 0) * cella, q = G.z[i]; G.z[i] = q + 4.5 * nK(x / 210, y / 210, 4) * smooth(25, 90, q); } return ritaglia(G, W, H);
  }
  // come ritaglia, ma con il mare: z <= 0 diventa un fondale liscio
  function ritagliaMare(G, W, H, cella) {
    const o = new Float32Array(W * H), x0 = (G.w - W) >> 1, y0 = (G.h - H) >> 1; let mx = 1; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = o[y * W + x] = G.z[(y + y0) * G.w + x + x0]; if (v > mx) mx = v; }
    const d = distanza(Uint8Array.from(o, v => v > 0 ? 1 : 0), W, H, cella), k = mx > 649 ? 649 / mx : 1;
    for (let i = 0; i < o.length; i++) o[i] = o[i] > 0 ? MARE + Math.max(1.2, o[i] * k) / TOP * (1 - MARE) : MARE - Math.min(115, 1 + d[i] * 0.06) / FONDO * MARE; return o;
  }
  // I sedimenti riempiono gli angoli rientranti della riva: ogni giro diventa terra il mare che ha intorno, entro R, piu' terra che mare. Restano spiagge ad arco
  function spiagge(G, R, giri, n) {
    const { w, h, dx, z, N } = G, b = Math.max(1, Math.round(R / dx)), S = new Float64Array((w + 1) * (h + 1));
    for (let g = 0; g < giri; g++) {
      for (let y = 0; y < h; y++) { let a = 0; for (let x = 0; x < w; x++) { a += z[y * w + x] > 0 ? 1 : 0; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + a; } }
      const q = (x, y, m, n) => { const x0 = Math.max(0, x - m), y0 = Math.max(0, y - n), x1 = Math.min(w, x + m + 1), y1 = Math.min(h, y + n + 1); return [S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0], (x1 - x0) * (y1 - y0)]; };
      const m = Math.max(1, Math.round(b * 0.55)); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (z[i] > 0) continue; const A = q(x, y, b, m), B = q(x, y, m, b); if ((A[0] + B[0]) / (A[1] + B[1]) > 0.53 + 0.09 * n(x * dx / 1300, y * dx / 1300 + 3, 3)) z[i] = 1.5 + 0.35 * Math.min(12, giri - g); }
    }
  }
  // toglie pozze di mare e scogli troppo piccoli
  function pulisci(G, minT, minM) {
    const { w, h, z, N } = G, visto = new Uint8Array(N), q = G.pila; for (let s = 0; s < N; s++) { if (visto[s]) continue; const t = z[s] > 0; let a = 0, b = 0, bordo = false; q[b++] = s; visto[s] = 1; while (a < b) { const c = q[a++], x = c % w, y = (c / w) | 0; if (!x || !y || x === w - 1 || y === h - 1) bordo = true; for (let d = 0; d < 8; d += 2) { const X = x + DX[d], Y = y + DY[d]; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const m = Y * w + X; if (!visto[m] && z[m] > 0 === t) { visto[m] = 1; q[b++] = m; } } } if (!bordo && b < (t ? minT : minM)) for (let k = 0; k < b; k++) z[q[k]] = t ? -2 : 2; }
  }
  // paesaggio scavato dai fiumi su celle doppie, poi allagato fino a lasciare la quota di terra voluta
  function allagato(G, seed, U, K, o) {
    const N = G.N, dx = G.dx; tieni(G, K); irregolare(G, seed + 4, 0.9); for (let k = 0; k < o.passi; k++) { erodi(G, 22, U, K, o.A0, 0); frane(G, o.taglio, 1); liscia(G, o.creep, 1); }
    const v = Float32Array.from(G.z).sort(), k0 = 1 / Math.max(1, v[(N * 0.998) | 0]); for (let i = 0; i < N; i++) G.z[i] *= k0 * o.alto; if (film) film('scaled', G);
    const cx = []; for (let y = (G.h * 0.115) | 0; y < G.h * 0.885; y++) for (let x = (G.w * 0.115) | 0; x < G.w * 0.885; x++) cx.push(G.z[y * G.w + x]); cx.sort((a, b) => a - b); const q = cx[Math.floor((1 - o.terra) * (cx.length - 1))];
    for (let i = 0; i < N; i++) G.z[i] -= q;
    if (o.pieno) { let mx = 1; for (let i = 0; i < N; i++) if (G.z[i] > mx) mx = G.z[i]; for (let i = 0; i < N; i++) if (G.z[i] > 0) G.z[i] = mx * Math.pow(G.z[i] / mx, o.pieno); }
    if (film) film('sea', G);
    if (o.valle) { G.base.fill(0); acqua(G); const cc = []; for (let i = 0; i < N; i++) { const A = G.acc[i] * dx * dx / 1e6; if (A > 0.5 && G.z[i] > 0) cc.push(culla(i, G.z[i], Math.min(220, o.valle * 0.8 * Math.pow(A, 0.45)))); } scava(G, cc); }
  }
  // costa: un pezzo di terraferma che continua oltre la mappa, con i monti all'interno e il mare che ha risalito le valli
  function costa(seed, W, H, cella) {
    const r = caso(seed * 71 + 3), nA = rumore(seed + 41), nB = rumore(seed + 42), nK = rumore(seed + 43), w0 = Math.round(W * 1.3), h0 = Math.round(H * 1.3); let G = griglia(Math.ceil(w0 / 2), Math.ceil(h0 / 2), cella * 2);
    const { w, h, dx, N } = G, LX = (w - 1) * dx, LY = (h - 1) * dx, ang = (r() < 0.5 ? 1.57 : -1.57) + (r() - 0.5) * 1.5, c = Math.cos(ang), s = Math.sin(ang), stile = r(), terra = 0.6 + 0.18 * r(), roccia = stile < 0.4, U = new Float32Array(N), K = new Float32Array(N), met = i => [(i % w) * dx - LX / 2, ((i / w) | 0) * dx - LY / 2];
    const lung = Math.abs(c) * LX + Math.abs(s) * LY, cresta = lung * (0.12 + 0.2 * r()), pieghe = strati(seed, LY), promo = [0, 1, 2].map(() => [(r() - 0.5) * 1.3, 0.35 + 0.5 * r(), 500 + 900 * r()]), gx = r() * 40;
    for (let i = 0; i < N; i++) {
      const [x, y] = met(i), px = x + 500 * nB(x / 2300, y / 2300, 3), py = y + 500 * nB(x / 2300 + 9, y / 2300, 3), a = px * c + py * s, b = -px * s + py * c, e = a / lung + 0.5;   // e: 0 al largo, 1 all'interno
      let u = 0.06 + 0.55 * smooth(0.1, 0.75, e) + 0.75 * Math.exp(-(((a - cresta - 700 * nA(b / 4200, gx, 2)) / 900) ** 2)) * (0.7 + 0.6 * nA(b / 2600, gx + 5, 2)) + 0.35 * nA(x / 3600, y / 3600, 2);
      for (const [q, f, l] of promo) u += f * 0.6 * Math.exp(-(((b - q * lung) / l) ** 2)) * smooth(-0.05, 0.25, e) * smooth(0.75, 0.4, e);
      U[i] = Math.max(0.02, u) * 0.5; K[i] = 0.02 * Math.exp(0.9 * nK(x / 1700, y / 1700, 3)) * pieghe(x, y); const X = i % w, Y = (i / w) | 0, orlo = !X || !Y || X === w - 1 || Y === h - 1; G.base[i] = e < 0.02 || orlo && e < 0.5 ? 1 : 0; G.z[i] = G.base[i] ? 0 : 60 * e + 40 * nB(x / 2100, y / 2100 + 3, 4) + 30; if (orlo && !G.base[i]) G.z[i] *= 0.6;
    }
    allagato(G, seed, U, K, { passi: 42, A0: 3e4, taglio: 0.6, creep: 0.16, alto: 620 + 260 * r(), terra, valle: 38, pieno: 0.88 }); liscia(G, 0.4, 1);
    spiagge(G, roccia ? 120 : 260 + 220 * r(), roccia ? 2 : 8, nA); const m = 4; for (let i = 0; i < N; i++) if (G.z[i] > 0) { const d = G.z[i] - 3; G.z[i] = Math.max(1.2, 0.6 + (d > 60 ? d : m * Math.log1p(Math.exp(d / m)))); }
    if (film) film('beach', G);
    return rifinisci(G, w0, h0, W, H, cella, nK, nA, 40, 25, roccia ? 26 : 10);
  }
  // dalla griglia larga a quella fine: riva frastagliata, piccole forme, pulizia
  function rifinisci(G, w0, h0, W, H, cella, nK, nA, minT, minM, riva) {
    for (let i = 0; i < G.N; i++) if (G.z[i] <= 0) G.z[i] = Math.max(-40, G.z[i] - 1.5); const Q = passaA(G, w0, h0, cella);
    for (let i = 0; i < Q.N; i++) { const x = (i % w0) * cella, y = ((i / w0) | 0) * cella, q = Q.z[i]; Q.z[i] = q + 4 * nK(x / 210, y / 210, 4) * smooth(12, 80, q) + (q < riva * 2 && q > -riva ? riva * 0.35 * nA(x / 330, y / 330, 4) * smooth(riva * 2, riva * 0.4, Math.abs(q)) : 0); }
    pulisci(Q, minT, minM); return ritagliaMare(Q, W, H, cella);
  }
  // isole: cime di un paesaggio sommerso, oppure vulcani giovani con cratere o caldera
  function arcipelago(seed, W, H, cella) {
    const r = caso(seed * 83 + 5), nA = rumore(seed + 51), nB = rumore(seed + 52), nK = rumore(seed + 53), w0 = Math.round(W * 1.3), h0 = Math.round(H * 1.3); let G = griglia(Math.ceil(w0 / 2), Math.ceil(h0 / 2), cella * 2);
    const { w, h, dx, N } = G, LX = (w - 1) * dx, LY = (h - 1) * dx, vulc = r() < 0.4, g0 = r() * 3.14, U = new Float32Array(N), K = new Float32Array(N), met = i => [(i % w) * dx - LX / 2, ((i / w) | 0) * dx - LY / 2], is = [], n = vulc ? 3 + (r() * 3 | 0) : 5 + (r() * 5 | 0);
    for (let k = 0, g = 0; k < n && g < 400; g++) { const x = (r() - 0.5) * LX * 0.95, y = (r() - 0.5) * LY * 0.95, q = LY * (k < 2 ? 0.2 + 0.1 * r() : 0.05 + 0.1 * r()); if (is.some(b => Math.hypot(b.x - x, b.y - y) < (b.q + q) * (vulc ? 1.05 : 0.8))) continue; const e = vulc ? 1 + 0.25 * r() : 1.2 + 1.1 * r(), a = g0 + (r() - 0.5) * 0.9; is.push({ x, y, q, e, c: Math.cos(a), s: Math.sin(a), f: k < 2 ? 1 : 0.35 + 0.4 * r(), cal: r() < 0.55 && k < 2 ? 0.28 + 0.2 * r() : 0.09, apre: r() * 6.283 }); k++; }
    for (let i = 0; i < N; i++) {
      const [x, y] = met(i), am = vulc ? 260 : 520, px = x + am * nB(x / 1900, y / 1900, 3), py = y + am * nB(x / 1900 + 9, y / 1900, 3); let u = 0, cono = 0;
      for (const b of is) { const X = ((px - b.x) * b.c + (py - b.y) * b.s) / b.e, Y = (-(px - b.x) * b.s + (py - b.y) * b.c) * Math.sqrt(b.e), d = Math.hypot(X, Y) / b.q; u += b.f * Math.exp(-d * d * 1.3); if (d < 1.9) { let v = b.f * Math.pow(Math.max(0, 1 - d / 1.75), 1.35); if (d < b.cal * 1.6) { const orlo = b.f * Math.pow(1 - b.cal / 1.75, 1.35), rotto = b.cal > 0.2 ? smooth(0.5, 1, Math.cos(Math.atan2(Y, X) - b.apre)) : 0; v = Math.min(v, orlo * (b.cal > 0.2 ? 0.05 : 0.6) + orlo * 1.1 * smooth(b.cal * 0.75, b.cal * 1.15, d) * (1 - rotto)); } cono = Math.max(cono, v); } }
      const X = i % w, Y = (i / w) | 0; G.base[i] = !X || !Y || X === w - 1 || Y === h - 1 ? 1 : 0; U[i] = vulc ? 0 : (0.015 + u) * 0.5; K[i] = (vulc ? 0.004 : 0.02) * Math.exp(0.9 * nK(x / 1700, y / 1700, 3)); G.z[i] = G.base[i] ? 0 : vulc ? cono * 520 + 20 * nB(x / 900, y / 900, 4) * smooth(0, 0.2, cono) + 1 : 60 * u + 30 * nB(x / 2100, y / 2100, 4) + 20;
    }
    allagato(G, seed, U, K, vulc ? { passi: 5, A0: 1.5e4, taglio: 0.9, creep: 0.15, alto: 330 + 300 * r(), terra: 0.3 + 0.2 * r(), valle: 0 } : { passi: 42, A0: 2.2e4, taglio: 0.62, creep: 0.3, alto: 480 + 230 * r(), terra: 0.32 + 0.2 * r(), valle: 60, pieno: 0.88 });
    spiagge(G, vulc ? 120 : 200, vulc ? 2 : 5, nA); if (!vulc) for (let i = 0; i < N; i++) if (G.z[i] > 0) { const d = G.z[i] - 12; G.z[i] = Math.max(1.2, 0.6 + (d > 90 ? d : 8 * Math.log1p(Math.exp(d / 8)))); } return rifinisci(G, w0, h0, W, H, cella, nK, nA, 14, 25, vulc ? 16 : 20);
  }
  // fiordi: creste affilate (tipo Lofoten) o altopiano arrotondato (tipo Geiranger). La rete di valli scavata dall'acqua viene allargata a U dal ghiaccio e poi invasa dal mare
  function fiordoVero(seed, W, H, cella) {
    const r = caso(seed * 103 + 7), nA = rumore(seed + 71), nB = rumore(seed + 72), nK = rumore(seed + 73), w0 = Math.round(W * 1.3), h0 = Math.round(H * 1.3); let G = griglia(Math.ceil(w0 / 2), Math.ceil(h0 / 2), cella * 2);
    const { w, h, dx, N } = G, LX = (w - 1) * dx, LY = (h - 1) * dx, U = new Float32Array(N), K = new Float32Array(N), met = i => [(i % w) * dx - LX / 2, ((i / w) | 0) * dx - LY / 2], a0 = (r() - 0.5) * 1.4, c = Math.cos(a0), s = Math.sin(a0), largo = 400 + 180 * r(), R = Math.hypot(LX, LY) / 2, off = (r() < 0.5 ? -1 : 1) * LY * (0.1 + 0.2 * r()), alto = r() < 0.5, terra = alto ? 0.76 + 0.1 * r() : 0.6 + 0.14 * r();
    for (const q of corsoLibero(r, nA, nB, [-c * R - s * off, -s * R + c * off], [c * R - s * off, s * R + c * off], 0.7, 2600, 25)) { const X = Math.round((q[0] + LX / 2) / dx), Y = Math.round((q[1] + LY / 2) / dx); if (X >= 0 && Y >= 0 && X < w && Y < h) G.base[Y * w + X] = 1; }
    const T = Uint8Array.from(G.base);
    for (let i = 0; i < N; i++) { const [x, y] = met(i), X = i % w, Y = (i / w) | 0; if (!X || !Y || X === w - 1 || Y === h - 1) G.base[i] = 1; U[i] = (0.6 + 0.45 * nA(x / 3000, y / 3000, 2)) * 0.5; K[i] = 0.02 * Math.exp(0.8 * nK(x / 1500, y / 1500, 3)); G.z[i] = G.base[i] ? 0 : 60 + 50 * nB(x / 1800, y / 1800, 4); }
    tieni(G, K); irregolare(G, seed + 4, 0.9); for (let k = 0; k < 40; k++) { erodi(G, 22, U, K, 4e4, 0); frane(G, 1.0, 1); liscia(G, 0.12, 1); }
    const v = Float32Array.from(G.z).sort(), k0 = (alto ? 900 : 760 + 150 * r()) / Math.max(1, v[(N * 0.998) | 0]); for (let i = 0; i < N; i++) G.z[i] *= k0; if (film) film('scaled', G);
    if (alto) { for (let i = 0; i < N; i++) { const [x, y] = met(i), t = 470 + 230 * nA(x / 3300 + 7, y / 3300, 3) + 90 * nB(x / 1100, y / 1100 + 7, 3), d = (G.z[i] * 1.5 + 90 - t) / 70; if (!G.base[i]) G.z[i] = Math.max(2, t - 70 * Math.log1p(Math.exp(-Math.min(40, d))) + (d > 0 ? 0.22 * (G.z[i] * 1.5 + 90 - t) : 0)); } liscia(G, 0.6, 5); }
    acqua(G);
    // conca del ghiacciaio: larga secondo il ghiaccio raccolto, fondo quasi piatto, testate a circo
    const cc = []; for (let i = 0; i < N; i++) { const A = T[i] ? 3e7 : G.acc[i] * dx * dx, X = i % w, Y = (i / w) | 0; if (T[i] || A > (alto ? 1.2e6 : 3.2e5) && !G.base[i]) { const q = Math.pow(Math.min(A, 3e7) / 1e6, 0.33), l = Math.min(largo, (alto ? 130 : 205) * q) * (1 + 0.3 * nA(X / 26, Y / 26, 2)); const nasce = alto && !T[i] ? smooth(1.2e6, 5e6, A) : 1; cc.push({ i, z: G.z[i] - (alto && !T[i] ? 75 * nasce : 50 * Math.min(2.2, q)), r: l * 1.75, w: l, t: alto && !T[i] ? 24 + 40 * nasce : 62 + 18 * q, p: 2 }); } } scava(G, cc);
    frane(G, 1.25, 1); if (alto) liscia(G, 0.6, 3); else liscia(G, 0.35, 1); if (film) film('ice', G); const cx = []; for (let y = (h * 0.115) | 0; y < h * 0.885; y++) for (let x = (w * 0.115) | 0; x < w * 0.885; x++) cx.push(G.z[y * w + x]); cx.sort((a, b) => a - b); const mare = cx[Math.floor((1 - terra) * (cx.length - 1))]; for (let i = 0; i < N; i++) G.z[i] -= mare; if (film) film('sea', G);
    return rifinisci(G, w0, h0, W, H, cella, nK, nA, 6, 25, 14);
  }
  // ---------------------------------------------------------------- regioni: 100 km e 1000 km
  // Stesse leggi delle mappe piccole, ma la mappa contiene tutta la storia: i monti che danno l'acqua, le terre che il fiume attraversa, il mare.
  // Lunghezze in celle da 25 m "finte" (index.js allarga poi lunghezze e quote). gr: 1 = 100 km, 2 = 1000 km. Rende metri finti, mare <= 0
  function regione(seed, tipo, W, H, gr) {
    const r = caso(seed * 137 + tipo.length * 31 + gr), nA = rumore(seed + 81), nB = rumore(seed + 82), nK = rumore(seed + 83), w1 = Math.round(W * 1.12), h1 = Math.round(H * 1.12), LX = (w1 - 1) * 25, LY = (h1 - 1) * 25, big = gr === 2;
    const livello = m => { const w = Math.round((w1 - 1) / m) + 1, h = Math.round((h1 - 1) / m) + 1; return [w, h, LX / (w - 1)]; }, tra = (a, b) => a + (b - a) * r();
    const ang = (r() < 0.5 ? 0 : Math.PI) + (r() < 0.3 ? 1.57 : 0) + (r() - 0.5) * 0.9, c = Math.cos(ang), s = Math.sin(ang), lung = Math.abs(c) * LX + Math.abs(s) * LY, largh = Math.abs(s) * LX + Math.abs(c) * LY;
    // e: 0 = lato basso (mare o pianura), 1 = lato dei monti; t: di traverso, -0,5..0,5
    const am = LY * tra(0.05, 0.11), onda = LY * tra(0.4, 0.7), piega = (x, y) => [x + am * nB(x / onda, y / onda, 4), y + am * nB(x / onda + 9, y / onda + 4, 4)], assi = (x, y) => { const [X, Y] = piega(x, y); return [(X * c + Y * s) / lung + 0.5, (-X * s + Y * c) / largh]; };
    const catena = (e0, wi, f, curva, fase) => ({ e0, wi, f, curva, fase }), dorso = (k, e, t) => { const q = e - k.e0 - k.curva * (t * t - 0.08) - 0.045 * nA(t * 3.1 + k.fase, k.fase, 3), l = k.wi * (q < 0 ? 1 : 0.75); return k.f * Math.exp(-q * q / (l * l)) * (0.72 + 0.6 * nA(t * 4 + 11, k.fase + e * 2, 3)); };
    const lito = tra(0.7, 1.15) * (tipo === 'arcipelago' ? 0.6 : 1), pieghe = strati(seed, LY * 0.6), rocce = (x, y) => Math.exp(lito * nK(x / (LY * 0.16), y / (LY * 0.16), 4)) * pieghe(x, y);
    let ricetta, A0 = gr === 1 ? 900 : 300, taglio = 0.62, soglia = 0, sommerso = 0.03, ghiaccio = 0, gradini = 0, fondo = gr === 1 ? 40 : 16, lente = 0;
    const solco = [];   // letto da cui parte il fiume maestro: poi se lo scava da solo
    const fiumeMaestro = (e1, ansa, L) => { const p = e => { const t = (r() - 0.5) * 0.35; return [((e - 0.5) * lung) * c - t * largh * s, ((e - 0.5) * lung) * s + t * largh * c]; }; const q = corsoLibero(r, nA, nB, p(e1), p(-0.03), ansa, L, 25); solco.push(q); return q; };
    const liscio = (x, y) => tipo === 'costa' || tipo === 'colline' ? smooth(-0.12, 0.18, nA(x / (LY * 0.45) + 21, y / (LY * 0.45), 2)) : 0;   // 1: riva diritta con pianura, 0: riva rotta
    const mareE = (e, t, x, y, a, forza) => e - a - forza * nA(t * 2.2 + 3, a * 9, 3) - forza * 0.45 * (1 - 0.85 * liscio(x, y)) * nB(x / (LY * 0.12), y / (LY * 0.12) + 7, 4);

    // meandri: la direzione oscilla lungo il corso (curva di Langbein e Leopold, 1966) e il fiume resta attorno al tracciato p
    const meandri = (p, lam, forza, fase) => { const o = []; let [x, y] = p[0], k = 0, s = 0; for (let g = 0; g < 60000 && k < p.length - 2; g++) { o.push([x, y]); let b = 1e18; for (let j = k; j < Math.min(p.length, k + 60); j++) { const d = (p[j][0] - x) ** 2 + (p[j][1] - y) ** 2; if (d < b) { b = d; k = j; } } const q = p[Math.min(p.length - 1, k + 24)], v = p[k], a = Math.atan2(q[1] - v[1], q[0] - v[0]), lato = ((x - v[0]) * -Math.sin(a) + (y - v[1]) * Math.cos(a)) / lam, h = a - clamp(lato * 1.3, -0.9, 0.9) + forza * (0.75 + 0.6 * nA(s / lam / 3, fase, 2)) * Math.sin(6.283 * s / (lam * 1.75) + fase + 1.1 * nB(s / lam / 2, fase + 3, 2)); x += Math.cos(h) * 20; y += Math.sin(h) * 20; s += 20; } const f = p[p.length - 1], n = Math.ceil(Math.hypot(f[0] - x, f[1] - y) / 20); for (let g = 1; g <= n; g++) o.push([x + (f[0] - x) * g / n, y + (f[1] - y) * g / n]); return o; };
    if (tipo === 'costa' || tipo === 'fiordi') {
      const fj = tipo === 'fiordi', a = fj ? tra(0.24, 0.34) : tra(0.26, 0.4), cat = [catena(fj ? a + tra(0.16, 0.24) : tra(0.62, 0.85), fj ? 0.17 : tra(0.09, 0.16), 1, tra(-0.4, 0.4), r() * 40)]; if (!fj && r() < 0.65) cat.push(catena(tra(0.45, 0.58), tra(0.04, 0.07), tra(0.25, 0.55), tra(-0.3, 0.3), r() * 40));
      sommerso = fj ? 0 : tra(0.015, 0.05); if (fj) { ghiaccio = gr === 1 ? tra(330, 520) : tra(85, 130); taglio = 0.95; } if (!fj) fiumeMaestro(cat[0].e0, 0.7, LY * 0.25);
      ricetta = (x, y) => { const [e, t] = assi(x, y), m = mareE(e, t, x, y, a, fj ? 0.05 : 0.07), is = nB(x / (LY * 0.1) + 30, y / (LY * 0.1), 3); let u = fj ? 0.1 + 0.25 * smooth(0, 0.12, m) : 0.05 + 0.18 * smooth(0, 0.4, m) * (0.8 + 0.7 * nA(x / (LY * 0.2), y / (LY * 0.2), 3)); if (!fj) u *= 1 - 0.85 * liscio(x, y) * smooth(0.3, 0.08, m); for (const k of cat) u += dorso(k, e, t); const isola = m > -0.1 && is > (fj ? 0.12 : 0.36 + 0.3 * liscio(x, y)); return [m > 0 ? u : isola ? 0.12 : 0, m > 0 || isola ? 0 : 1, smooth(0, 0.6, m)]; };
    } else if (tipo === 'monti') {   // tutto montagna, tagliata da poche valli larghe e profonde
      const n = 3 + (r() * 2 | 0), cat = []; for (let k = 0; k < n; k++) cat.push(catena(0.12 + 0.8 * (k + 0.2 + 0.6 * r()) / n, tra(0.06, 0.12), tra(0.25, 0.7), tra(-0.6, 0.6), r() * 40)); const alto = tra(0.5, 0.95); sommerso = 0; taglio = 0.8; fondo *= 1.3; fiumeMaestro(tra(0.75, 0.92), 0.8, LY * 0.22); if (r() < 0.7) fiumeMaestro(tra(0.6, 0.85), 0.7, LY * 0.2);
      ricetta = (x, y) => { const [e, t] = assi(x, y); let u = alto * (0.55 + 0.5 * smooth(-0.05, 0.3, e)) * (0.9 + 0.5 * nA(x / (LY * 0.3), y / (LY * 0.3), 3)); for (const k of cat) u += dorso(k, e, t); return [Math.max(0.1, u), 0, 0.5 * smooth(0, 1, e)]; };
    } else if (tipo === 'colline') {
      const n = 2 + (r() * 2 | 0), cat = [catena(tra(0.93, 1.02), 0.13, 1, tra(-0.3, 0.3), r() * 40)], colli = []; for (let k = 0; k < n; k++) colli.push(catena(tra(0.2, 0.75), tra(0.05, 0.12), tra(0.12, 0.34), tra(-0.6, 0.6), r() * 40)); fiumeMaestro(0.88, 0.8, LY * 0.22); if (r() < 0.6) fiumeMaestro(0.84, 0.7, LY * 0.18); sommerso = 0.008;
      const mare = big || r() < 0.35 ? tra(0.05, 0.14) : -1; ricetta = (x, y) => { const [e, t] = assi(x, y); let u = 0.045 + 0.07 * smooth(-0.1, 0.5, nA(x / (LY * 0.35), y / (LY * 0.35), 3)) + 0.06 * smooth(-0.05, 0.5, nK(x / (LY * 0.085) + 31, y / (LY * 0.085), 3)); for (const k of colli) u += dorso(k, e, t); u += dorso(cat[0], e, t) * (big ? 1 : 0.8); return [u, mare > 0 && mareE(e, t, x, y, mare, 0.05) < 0 ? 1 : 0, 0.45 * smooth(0, 1, e)]; };
    } else if (tipo === 'canyon') {
      const cat = catena(tra(0.95, 1.02), 0.1, 1, tra(-0.2, 0.2), r() * 40), a = big ? tra(0.14, 0.24) : tra(0.02, 0.14), b = tra(0.78, 0.86), sal = [tra(0.3, 0.45), tra(0.5, 0.68)]; fiumeMaestro(0.9, 1.3, LY * 0.13); if (r() < 0.7) fiumeMaestro(0.86, 1, LY * 0.12); sommerso = 0; soglia = (gr === 1 ? 3e6 : 8e5) * tra(0.6, 1.8); taglio = 1.15; gradini = 1; fondo *= 0.6; const mare = big ? tra(0.04, 0.1) : -1;
      ricetta = (x, y) => { const [e, t] = assi(x, y), q = e + 0.05 * nA(t * 5, 2.2, 3); let u = 0.03 + (big ? 0.42 : 0.5) * smooth(a, a + 0.035, q) * (0.75 + 0.18 * smooth(sal[0], sal[0] + 0.02, q) + 0.16 * smooth(sal[1], sal[1] + 0.02, q) + 0.12 * nA(x / (LY * 0.5), y / (LY * 0.5), 2)) + dorso(cat, e, t) * (big ? 0.6 : 0.22); return [u, mare > 0 && mareE(e, t, x, y, mare, 0.04) < 0 ? 1 : 0, smooth(a, a + 0.05, q) * 0.8 + 0.2 * e, smooth(a, a + 0.06, q) * smooth(b + 0.1, b, q)]; };
    } else if (tipo === 'amazzonia') {
      const cat = [catena(big ? tra(0.88, 0.95) : 1.04, big ? 0.06 : 0.08, big ? 1 : 0.55, tra(-0.3, 0.3), r() * 40)]; if (big) cat.push(catena(cat[0].e0 - 0.1, 0.035, 0.3, cat[0].curva, r() * 40)); const mare = big ? tra(0.03, 0.08) : -1, scudi = big ? [[tra(0.25, 0.5), -0.42], [tra(0.2, 0.45), 0.44]] : [];
      lente = 1; sommerso = 0; fiumeMaestro(big ? 0.8 : 0.95, 0.6, LY * 0.4); const largo = solco[0]; const lam = LY * (big ? tra(0.06, 0.08) : tra(0.17, 0.23)); solco[0] = meandri(largo, lam, 1.75, r() * 6); const n = 3 + (r() * 3 | 0); for (let k = 0; k < n; k++) { const tr = solco[0], j = Math.floor(tr.length * (0.15 + 0.7 * (k + r() * 0.8) / n)), q = tr[j], su = k % 2 ? -1 : 1, e1 = clamp((q[0] * c + q[1] * s) / lung + 0.5 + tra(0.15, 0.45), 0, 0.93), t1 = su * tra(0.3, 0.52), p = [((e1 - 0.5) * lung) * c - t1 * largh * s, ((e1 - 0.5) * lung) * s + t1 * largh * c]; solco.push(meandri(corsoLibero(r, nB, nA, p, q, 0.5, LY * 0.3, 25), lam * tra(0.4, 0.6), 1.6, r() * 6)); solco[solco.length - 1].da = j / tr.length; } fondo *= 2;
      ricetta = (x, y) => { const [e, t] = assi(x, y); let u = 0.008 + 0.012 * smooth(-0.2, 0.5, nA(x / (LY * 0.2), y / (LY * 0.2), 3)); for (const k of cat) u += dorso(k, e, t); for (const [a, b] of scudi) u += 0.07 * Math.exp(-(((e - a) / 0.16) ** 2) - (((t - b) / 0.14) ** 2)); return [u, mare > 0 && mareE(e, t, x, y, mare, 0.03) < 0 ? 1 : 0, 0.25 * e]; };
    } else {   // isole e atolli: gruppi diversi fra loro e tanto mare
      const is = [], cx = () => (r() - 0.5) * LX * 0.78, cy = () => (r() - 0.5) * LY * 0.74, metti = (x, y, q, e, a, f, cal, viva, anello) => is.push({ x, y, q, e, c: Math.cos(a), s: Math.sin(a), f, cal, viva, anello, apre: r() * 6.283 });
      if (tipo === 'atollo') {   // punto caldo: a un capo il vulcano alto, poi isole sempre piu' consumate, poi solo anelli di corallo
        const file = gr === 1 ? 1 : 2 + (r() * 2 | 0); for (let f = 0; f < file; f++) { const a = ang + (r() - 0.5) * 0.7, n = gr === 1 ? 4 + (r() * 4 | 0) : 9 + (r() * 9 | 0), x0 = cx() * 0.35, y0 = gr === 1 ? cy() * 0.3 : (f - (file - 1) / 2) * LY * 0.36, cu = (r() - 0.5) * 0.9; for (let k = 0; k < n; k++) { const p = k / (n - 1) - 0.5, x = x0 + p * LX * 0.86 * Math.cos(a) + (r() - 0.5) * LY * 0.1, y = y0 + p * LX * 0.86 * Math.sin(a) + cu * LY * p * p + (r() - 0.5) * LY * 0.12, eta = k / (n - 1), q = LY * (gr === 1 ? tra(0.06, 0.13) : tra(0.018, 0.045)); metti(x, y, eta < 0.3 ? q * 0.9 : q, tra(1, 1.7), r() * 3.14, eta < 0.55 ? (1 - eta) * tra(0.7, 1) : 0, 0.1, 1, eta > 0.12 ? 1 : 0); } }
      } else { const gruppi = gr === 1 ? 3 + (r() * 3 | 0) : 5 + (r() * 5 | 0), modi = ['arco', 'monti', 'grande', 'basse', 'caldera'], g0 = r() * 5 | 0;
        for (let g = 0; g < gruppi; g++) { const m = g ? modi[(g0 + g) % 5] : 'grande', X = cx(), Y = cy(), a = r() * 3.14, m1 = LY * tra(0.85, 1.15) * (gr === 1 ? 1 : 0.8);
          if (m === 'arco') { const n = 5 + (r() * 6 | 0), cu = tra(-1.4, 1.4), L = m1 * tra(0.5, 0.85); for (let k = 0; k < n; k++) { const p = k / (n - 1) - 0.5, b = cu * p * p * L; metti(X + p * L * Math.cos(a) - b * Math.sin(a), Y + p * L * Math.sin(a) + b * Math.cos(a), m1 * tra(0.02, 0.05), tra(1, 1.4), a, tra(0.35, 0.9), 0.09, 1); } }
          else if (m === 'monti') { const n = 4 + (r() * 5 | 0); for (let k = 0; k < n; k++) metti(X + (r() - 0.5) * m1 * 0.45, Y + (r() - 0.5) * m1 * 0.4, m1 * tra(0.025, 0.07), tra(1.8, 3.2), a + (r() - 0.5) * 0.4, tra(0.3, 0.7), 0, 0); }
          else if (m === 'grande') { const n = 3 + (r() * 3 | 0), q = m1 * tra(0.09, 0.15); for (let k = 0; k < n; k++) metti(X * 0.7 + (k - n / 2) * q * 1.1 * Math.cos(a) + (r() - 0.5) * q, Y * 0.7 + (k - n / 2) * q * 1.1 * Math.sin(a) + (r() - 0.5) * q, q * tra(0.7, 1.2), tra(1.1, 1.8), a + (r() - 0.5) * 0.6, tra(0.6, 1), 0, 0); }
          else if (m === 'basse') { const n = 10 + (r() * 14 | 0); for (let k = 0; k < n; k++) metti(X + (r() - 0.5) * m1 * 0.42, Y + (r() - 0.5) * m1 * 0.36, m1 * tra(0.007, 0.028), tra(1, 2.2), r() * 3.14, tra(0.06, 0.2), 0, 0); }
          else metti(X, Y, m1 * tra(0.05, 0.09), 1.15, a, tra(0.7, 1), tra(0.3, 0.45), 1); } }
      sommerso = 0; const forma = (x, y) => { const q0 = LY * 0.02, px = x + q0 * nB(x / (LY * 0.07), y / (LY * 0.07), 4), py = y + q0 * nB(x / (LY * 0.07) + 9, y / (LY * 0.07), 4); let u = 0, cono = 0, giovane = 0, corallo = 0; for (const b of is) { const X = ((px - b.x) * b.c + (py - b.y) * b.s) / Math.sqrt(b.e), Y = (-(px - b.x) * b.s + (py - b.y) * b.c) * Math.sqrt(b.e), d = Math.hypot(X, Y) / b.q; if (d > 2.6) continue; const bo = d * (1 + 0.3 * nK(px / (b.q * 1.1), py / (b.q * 1.1), 3)); if (b.f && b.viva) { const R = b.anello ? 0.62 : 1; let v = bo < R ? b.f * Math.pow(1 - bo / R, 1.3) : 0; if (b.cal && d < b.cal * 1.5 * R) { const orlo = b.f * Math.pow(1 - b.cal, 1.3), rotto = b.cal > 0.2 ? smooth(0.4, 0.9, Math.cos(Math.atan2(Y, X) - b.apre)) : 0; v = Math.min(v, orlo * (b.cal > 0.2 ? -0.1 : 0.6) + orlo * 1.1 * smooth(b.cal * 0.75 * R, b.cal * 1.15 * R, d) * (1 - rotto)); } if (v > cono) { cono = v; giovane = 1; } } else if (b.f) u += b.f * Math.exp(-bo * bo * 1.4) * (bo < 1.35 ? 1 : 0);
          if (b.anello) { const sp = Math.max(0.08, 40 / b.q), g = Math.atan2(Y, X), vuoto = nK(Math.cos(g) * 1.7 + b.x * 0.01, Math.sin(g) * 1.7 + b.y * 0.01, 3); if (Math.abs(bo - 1) < sp * (0.8 + vuoto) && vuoto > -0.2) corallo = 1; } } return [u, cono, giovane, corallo]; };
      ricetta = (x, y) => { const [u, cono, gi, co] = forma(x, y), t = u > 0.1 || cono > 0.02; return [gi ? 0.05 : tipo !== 'arcipelago' ? u * 1.1 : (0.05 + 0.12 * Math.min(1.2, u)) * (1 + 0.9 * nA(x / (LY * 0.16), y / (LY * 0.16), 3)), t ? 0 : 1, 0, 0, gi ? cono : 0, co && !t ? 1 : 0]; };
    }
    // isole: ogni versante frana a una pendenza un po' diversa, o le montagne diventano piramidi dalle facce piatte
    let ripido = null; const frana = (Q, f) => { if (tipo !== 'arcipelago') return taglio * f; if (!ripido || ripido.length !== Q.N) { ripido = new Float32Array(Q.N); for (let i = 0; i < Q.N; i++) { const x = (i % Q.w) * Q.dx, y = ((i / Q.w) | 0) * Q.dx; ripido[i] = 1.0 + 0.45 * nB(x / 420, y / 420, 4) * 1.6; } } return f === 1 ? ripido : ripido.map(q => q * f); };
    // prima griglia: larga, molti passi
    let G, U, K, Z0, tavola, cono, corallo; const campi = Q => { U = new Float32Array(Q.N); K = new Float32Array(Q.N); Z0 = new Float32Array(Q.N); tavola = new Float32Array(Q.N); cono = new Float32Array(Q.N); corallo = new Uint8Array(Q.N); const bordo = tipo === 'arcipelago' || tipo === 'atollo';
      for (let i = 0; i < Q.N; i++) { const X = i % Q.w, Y = (i / Q.w) | 0, x = X * Q.dx - LX / 2, y = Y * Q.dx - LY / 2, v = ricetta(x, y), lato = !X || !Y || X === Q.w - 1 || Y === Q.h - 1, e = (x * c + y * s) / lung + 0.5; U[i] = Math.max(0.006, v[0]) * 0.5; K[i] = 0.02 * rocce(x, y) * (v[4] ? 0.12 : 1); Q.base[i] = v[1] || lato && (bordo || e < 0.12) ? 1 : 0; Z0[i] = v[2]; tavola[i] = v[3] || 0; cono[i] = v[4] || 0; corallo[i] = v[5] || 0; } };
    const letto = Q => { const T = new Uint8Array(Q.N); for (const p of solco) for (const q of p) { const X = Math.round((q[0] + LX / 2) / Q.dx), Y = Math.round((q[1] + LY / 2) / Q.dx); if (X >= 0 && Y >= 0 && X < Q.w && Y < Q.h) T[Y * Q.w + X] = 1; } return T; };
    const muro = Q => { for (let i = 0; i < Q.N; i++) { const X = i % Q.w, Y = (i / Q.w) | 0; if ((!X || !Y || X === Q.w - 1 || Y === Q.h - 1) && !Q.base[i]) { let v = 0; for (let d = 0; d < 8; d++) { const a = X + DX[d], b = Y + DY[d]; if (a > 0 && b > 0 && a < Q.w - 1 && b < Q.h - 1) v = Math.max(v, Q.z[b * Q.w + a]); } Q.z[i] = v + 6; } } };   // i lati della mappa sono spartiacque: l'acqua esce solo dal lato basso
    G = griglia(...livello(4)); campi(G); irregolare(G, seed + 5, 0.9); const T = letto(G), dT = solco.length ? distanza(T, G.w, G.h, G.dx) : null, dM = distanza(G.base, G.w, G.h, G.dx);
    for (let i = 0; i < G.N; i++) { const x = (i % G.w) * G.dx, y = ((i / G.w) | 0) * G.dx; G.z[i] = G.base[i] ? 0 : cono[i] ? cono[i] * 520 : Math.max(1, (20 + (tavola[i] ? 90 : 190) * Z0[i] + (tipo === 'colline' ? 55 : 26) * nB(x / (LY * 0.13), y / (LY * 0.13) + 3, 4)) * smooth(0, LY * 0.06, dM[i]) + 2) + (dT ? Math.min(60, dT[i] * 0.045) : 0); if (dT && T[i]) K[i] *= 2; }
    const passi = tipo === 'arcipelago' ? 70 : tipo === 'atollo' ? 22 : 50; for (let k = 0; k < passi; k++) { muro(G); erodi(G, 22, U, K, A0 * 1.3, soglia); frane(G, frana(G, 0.8), 1); if (k % 6 === 5) liscia(G, gradini ? 0.08 : 0.2, 1); }
    const v = Float32Array.from(G.z).sort(), k0 = (tipo === 'arcipelago' ? 470 : 620) / Math.max(1, v[(G.N * 0.9995) | 0]); for (let i = 0; i < G.N; i++) G.z[i] *= k0; if (film) film('scaled', G);
    G = passaA(G, ...livello(2)); campi(G); irregolare(G, seed + 6, 0.9); const mosso = (Q, a) => { for (let i = 0; i < Q.N; i++) { if (Q.base[i]) Q.z[i] = 0; else Q.z[i] = Math.max(0.5, Q.z[i] + a * (lente ? 0.25 : 1) * nB((i % Q.w) * Q.dx / 170, ((i / Q.w) | 0) * Q.dx / 170, 2) * smooth(0, 60, Q.z[i])); } }; mosso(G, 7);
    for (let i = 0; i < G.N; i++) U[i] *= k0; for (let k = 0; k < 12; k++) { muro(G); erodi(G, 10, U, K, A0, soglia); frane(G, frana(G, 1), 1); if (gradini) liscia(G, 0.25, 1); }
    const U2 = Object.assign(griglia(G.w, G.h, G.dx), { z: U }), K2 = Object.assign(griglia(G.w, G.h, G.dx), { z: K }), S2 = Object.assign(griglia(G.w, G.h, G.dx), { z: tavola }), B2 = Object.assign(griglia(G.w, G.h, G.dx), { z: Float32Array.from(G.base) }), C2 = Object.assign(griglia(G.w, G.h, G.dx), { z: Float32Array.from(corallo) });
    const F = livello(1); G = passaA(G, ...F); U = passaA(U2, ...F).z; K = passaA(K2, ...F).z; tavola = passaA(S2, ...F).z; const Bf = passaA(B2, ...F).z; corallo = passaA(C2, ...F).z; for (let i = 0; i < G.N; i++) { const X = i % G.w, Y = (i / G.w) | 0; G.base[i] = Bf[i] + 0.35 * nB(X / 7, Y / 7, 3) > 0.5 ? 1 : 0; K[i] = Math.max(1e-4, K[i]); U[i] = Math.max(0, U[i]); } irregolare(G, seed + 7, 0.8); mosso(G, 3);
    for (let k = 0; k < 4; k++) { muro(G); erodi(G, 5, U, K, A0, soglia); frane(G, frana(G, 1), 1); if (gradini) liscia(G, 0.35, 1); } acqua(G);
    tieni(G, K); const { z, N, w, h } = G;
    if (ghiaccio) {   // le valli grandi si allargano a U e scendono sotto il mare
      const cc = [], A1 = gr === 1 ? 1.2e6 : 5e5; for (let i = 0; i < N; i++) { const A = G.acc[i] * 625; if (G.base[i] || A < A1) continue; const q = Math.pow(Math.min(A, 2.5e7) / 1e6, 0.36), l = Math.min(ghiaccio, ghiaccio * 0.36 * q) * (1 + 0.3 * nA((i % w) / 40, ((i / w) | 0) / 40, 2)); cc.push({ i, z: z[i] * 0.72 - 34 * Math.min(2, q), r: l * 1.6, w: l, t: 46 + 14 * q, p: 2 }); } scava(G, cc); frane(G, 1.1, 1); liscia(G, 0.35, 1); if (film) film('ice', G);
    } else { const cc = []; for (let i = 0; i < N; i++) { const A = G.acc[i] * 625; if (!G.base[i] && A > 1e6) cc.push(culla(i, z[i], Math.min(fondo * 3, fondo * 0.7 * Math.pow(A / 1e6, 0.36)))); } scava(G, cc); if (film) film('floors', G); }
    if (gradini) { const st = [], tot = 640; let a = 0; while (a < tot) { const b = 16 + 30 * r(); st.push([a, b, 0.25 + 0.35 * r()]); a += b; } for (let i = 0; i < N; i++) { if (tavola[i] < 0.05 || G.base[i]) continue; const q = z[i] + 7 * nK((i % w) / 90, ((i / w) | 0) / 90, 3); let k = 0; while (k < st.length - 1 && q > st[k][0] + st[k][1]) k++; const p = clamp((q - st[k][0]) / st[k][1], 0, 1), g = st[k][2]; z[i] += (p < 1 - g ? p * 0.35 / (1 - g) : 0.35 + (p - 1 + g) / g * 0.65) * st[k][1] * tavola[i] * 0.85 - p * st[k][1] * tavola[i] * 0.85; } if (film) film('walls', G); }
    liscia(G, gradini ? 0.12 : 0.3, 1);
    if (sommerso) for (let i = 0; i < N; i++) if (!G.base[i]) { const x = (i % w) * 25 - LX / 2, y = ((i / w) | 0) * 25 - LY / 2; z[i] -= sommerso * 620 * smooth(1, 0, z[i] / 120) * (1 - 0.95 * liscio(x, y)); }
    if (tipo === 'costa') spiagge(G, gr === 1 ? 330 : 180, 5, (a, b) => 1.6 * (0.5 - liscio(a * 1300 - LX / 2, (b - 3) * 1300 - LY / 2)));
    if (corallo) for (let i = 0; i < N; i++) if (corallo[i] > 0.45 && z[i] < 2) { z[i] = 2 + 3 * corallo[i]; G.base[i] = 0; }
    for (let i = 0; i < N; i++) if (G.base[i]) z[i] = -2; else if (z[i] > 0) z[i] = Math.max(1.2, z[i]);
    if (tipo === 'amazzonia') {   // i letti si mettono dove li vogliono i meandri (l'erosione da sola li raddrizzerebbe): in basso acqua larga quasi al livello del mare, a monte un letto che sale piano, con la pianura attorno
      const f0 = big ? 0.5 : 0, letti = [], visto = new Set(), fondi = [], terra = Float32Array.from(z);
      // il letto segue la pianura vera, qualche metro sotto, e scende sempre verso valle: cosi' le anse non trovano scorciatoie
      solco.forEach((p, n) => { visto.clear(); const foce = n ? fondi[Math.min(fondi.length - 1, Math.floor(p.da * fondi.length))] : 0; let b = 1e9; p.forEach((q, k) => { const X = (q[0] + LX / 2) / 25, Y = (q[1] + LY / 2) / 25, x0 = clamp(Math.round(X), 0, w - 1), y0 = clamp(Math.round(Y), 0, h - 1), f = k / p.length; let v = terra[y0 * w + x0] - 7; if (!n) v *= f >= f0 ? 0 : smooth(f0, f0 - 0.2, f); else v = foce + Math.max(0, v - foce) * smooth(1, 0.85, f); b = Math.max(0, Math.min(b, v)); if (!n) fondi[k] = b; const c = y0 * 4096 + x0; if (visto.has(c)) return; visto.add(c); letti.push([X, Y, b + (1 - f) * 0.4, n ? 0 : f, n]); }); });
      const V = new Float32Array(N).fill(1e9); for (const [X, Y, B, f, n] of letti) { const R = n ? 7 : 13; for (let y = Math.max(0, Math.ceil(Y - R)); y <= Math.min(h - 1, Y + R); y++) for (let x = Math.max(0, Math.ceil(X - R)); x <= Math.min(w - 1, X + R); x++) { const d = Math.hypot(x - X, y - Y), v = B + 3 + 0.8 * d + 1.2 * Math.max(0, d - R * 0.45); if (v < V[y * w + x]) V[y * w + x] = v; } }
      for (let i = 0; i < N; i++) if (z[i] > V[i]) z[i] = V[i];
      for (const [X, Y, B, f, n] of letti) { const x0 = Math.round(X), y0 = Math.round(Y), i = y0 * w + x0; if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h) continue; if (n || f < f0) { z[i] = Math.min(z[i], B + 1.2); continue; } const R = big ? 0.6 + 1.3 * f : 1.4 + 3.6 * f; for (let y = Math.max(0, Math.ceil(Y - R)); y <= Math.min(h - 1, Y + R); y++) for (let x = Math.max(0, Math.ceil(X - R)); x <= Math.min(w - 1, X + R); x++) if (Math.hypot(x - X, y - Y) <= R) z[y * w + x] = -2; }
    }
    pulisci(G, tipo === 'atollo' || tipo === 'amazzonia' ? 2 : 4, 20); if (film) film('sea', G); return ritagliaMare(G, W, H, 25);
  }
  const scritta = (seed, W, H, cella, parola, opz) => creaRilievo(seed, 'isole', W, H, cella, Object.assign({}, opz, { parola }));
  // Fiumi: dove scorre l'acqua. z in metri (mare <= 0). Un fiume nasce dove l'area a monte supera areaMin km2.
  // Ogni fiume: { punti: [[x, y, areaKm2, quota], ...] dalla sorgente alla foce o alla confluenza, ordine: 1 = ruscello (Strahler) }
  function fiumi(z, W, H, cella, areaMin, fusione) {   // fusione: acqua dei ghiacciai, in km2 equivalenti di pioggia, dove il ghiaccio finisce
    const G = griglia(W, H, cella), N = G.N, km = cella * cella / 1e6, min = areaMin || 0.4; G.z.set(z); for (let i = 0; i < N; i++) G.base[i] = z[i] <= 0 ? 1 : 0; acqua(G);
    const { dir, acc, ord } = G, canale = new Uint8Array(N), piu = new Uint8Array(N), quanti = new Uint8Array(N), ordine = new Uint8Array(N), area = new Float32Array(N), fatto = new Uint8Array(N), out = [];
    for (let i = 0; i < N; i++) area[i] = z[i] > 0 ? acc[i] * km : 0; if (fusione) { const m = Float32Array.from(fusione); for (let j = N - 1; j >= 0; j--) { const i = ord[j]; if (!m[i]) continue; if (z[i] > 0) area[i] += m[i]; if (dir[i] >= 0) m[dir[i]] += m[i]; } }
    for (let i = 0; i < N; i++) if (z[i] > 0 && area[i] >= min) canale[i] = 1;
    for (let j = N - 1; j >= 0; j--) { const i = ord[j]; if (!canale[i]) continue; ordine[i] = piu[i] ? piu[i] + (quanti[i] > 1 ? 1 : 0) : 1; const r = dir[i]; if (r < 0) continue; if (ordine[i] > piu[r]) { piu[r] = ordine[i]; quanti[r] = 1; } else if (ordine[i] === piu[r]) quanti[r]++; }
    const lung = new Float32Array(N), sorg = new Int32Array(N).fill(-1); for (let j = N - 1; j >= 0; j--) { const i = ord[j]; if (!canale[i]) continue; if (sorg[i] < 0) sorg[i] = i; const r = dir[i]; if (r >= 0 && canale[r] && lung[i] + 1 > lung[r]) { lung[r] = lung[i] + 1; sorg[r] = sorg[i]; } }
    const S = [], ha = new Uint8Array(N); for (let i = 0; i < N; i++) if (canale[i] && dir[i] >= 0) ha[dir[i]] = 1; for (let i = 0; i < N; i++) if (canale[i] && !ha[i]) S.push(i);
    const lungo = s => { let n = 0, c = s; while (c >= 0 && canale[c] && sorg[c] === s) { n++; c = dir[c]; } return n; }; const L = new Map(S.map(s => [s, lungo(s)])); S.sort((a, b) => L.get(b) - L.get(a) || a - b);
    for (const s of S) { const p = []; let c = s, o = 1; while (c >= 0) { p.push([c % W, (c / W) | 0, +area[c].toFixed(3), +Math.max(0, z[c]).toFixed(1)]); if (!canale[c] || fatto[c]) break; o = Math.max(o, ordine[c]); fatto[c] = 1; c = dir[c]; } if (p.length > 3) out.push({ ordine: o, punti: p }); }
    return { fiumi: out, area };
  }
  creaRilievo.registra = f => { film = f; };
  creaRilievo.fiumi = fiumi; creaRilievo.roccia = () => roccia_; creaRilievo.scorda = () => { roccia_ = null; };
  creaRilievo.prova = { scritta, catena: catenaMontuosa, amazzonia, canyon: altopiano, colline, costa, arcipelago, fiordi: fiordoVero, regione };
  creaRilievo.TIPI = TIPI; creaRilievo.TAGLIE = { S: [201, 133], M: [401, 265], L: [601, 397] };
  return creaRilievo;
})();

export default realisticTerrain;
