'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../src/vmmodel.js');
const { makeRng } = require('./reference.js');

const CFG = { vaBits: 16, pageBytes: 4096, ppnBits: 4, physPages: 10, tlbSize: 4 };
const run = (cfg, tlb, pte, acc) => {
  const T = V.parseTLB(tlb, cfg), P = V.parsePTE(pte, cfg), A = V.parseAccesses(acc, cfg);
  assert.deepEqual([...T.errors, ...P.errors, ...A.errors], []);
  return V.translate(cfg, T.entries, P.rows, A.accesses);
};
const PTE = '0x0 0x4 1\n0x1 - 0\n0x2 0x3 1\n0x5 0x0 1\n0x7 -\n0x9 0x7 1\n0xB 0x1 1\n0xC 0x2 1\n0xE 0x9 1';
const TLB = '0x2 0x3 1\n0x9 0x7 2\n0x5 0x0 3\n0xC 0x2 4';

test('traducción: hit TLB, hit PTE y fallo de página con su dirección física', () => {
  const r = run(CFG, TLB, PTE, '0x2A10\n0x7BCD\n0xB004\n0x2FFF\n0xE123\n0x7001\n0x1F00');
  assert.deepEqual(r.rows.map((x) => V.KIND[x.kind]), ['HIT TLB', 'PFE', 'HIT PTE', 'HIT TLB', 'HIT PTE', 'HIT TLB', 'PFE']);
  assert.deepEqual(r.rows.map((x) => x.ppn), [3, 5, 1, 3, 9, 5, 6]);
  assert.deepEqual(r.rows.map((x) => V.H(x.pa, 4)), ['0x3A10', '0x5BCD', '0x1004', '0x3FFF', '0x9123', '0x5001', '0x6F00']);
  assert.deepEqual([r.totals.hitsTLB, r.totals.hitsPTE, r.totals.pfe], [3, 2, 2]);
  assert.deepEqual(r.rows.map((x) => [x.updTLB, x.updPTE]), [[false, false], [true, true], [true, false], [false, false], [true, false], [false, false], [true, true]]);
});

test('la TLB se actualiza con LRU: 1 es la más reciente y las filas no cambian de sitio', () => {
  const r = run(CFG, TLB, PTE, '0x2A10\n0x7BCD\n0xB004\n0x2FFF');
  const state = (i) => r.tlbStates[i].map((e) => `${V.H(e.vpn)}:${e.lru}`).join(' ');
  assert.equal(state(0), '0x2:1 0x9:2 0x5:3 0xC:4');
  assert.equal(state(1), '0x2:1 0x9:2 0x5:3 0xC:4'); // hit on the most recent entry changes nothing
  assert.equal(state(2), '0x2:2 0x9:3 0x5:4 0x7:1'); // 0x7 replaces the oldest entry (row 4)
  assert.equal(state(3), '0x2:3 0x9:4 0xB:1 0x7:2'); // 0xB replaces 0x5 (LRU 4), in its row
  assert.equal(state(4), '0x2:1 0x9:4 0xB:2 0x7:3'); // hit on 0x2 (LRU 3): the more recent ones age
  assert.deepEqual([r.rows[1].replaced.vpn, r.rows[1].replaced.lru], [0xC, 4]);
  assert.deepEqual([r.rows[2].replaced.vpn, r.rows[2].replaced.lru], [0x5, 4]);
});

test('la PTE final recoge las páginas traídas del disco', () => {
  const r = run(CFG, TLB, PTE, '0x7BCD\n0x1F00');
  const m = new Map(r.pteFinal.map((x) => [x.vpn, x]));
  assert.deepEqual(m.get(7).after, { ppn: 5, v: 1 }); assert.equal(m.get(7).changed, true);
  assert.deepEqual(m.get(1).after, { ppn: 6, v: 1 });
  assert.equal(m.get(2).changed, false);
});

test('sin páginas físicas libres se expulsa la indicada o la menos reciente con historial', () => {
  const cfg = { ...CFG, physPages: 4, tlbSize: 2 };
  const pte = '0x0 0x0 1\n0x1 0x1 1\n0x2 0x2 1\n0x3 0x3 1';
  const tlb = '0x1 0x1 1\n0x0 0x0 2';
  const auto = run(cfg, tlb, pte, '0x2000\n0x4000');
  // 0x2 is valid in the PTE and not in the TLB (hit PTE); 0x4 needs a page: LRU among known pages is 0x0 (initial LRU 2)
  assert.equal(V.KIND[auto.rows[1].kind], 'PFE');
  assert.deepEqual([auto.rows[1].evicted.vpn, auto.rows[1].ppn], [0x0, 0]);
  const manual = run(cfg, tlb, pte, '0x2000\n0x4000 0x3');
  assert.deepEqual([manual.rows[1].evicted.vpn, manual.rows[1].ppn, manual.rows[1].assigned], [0x3, 3, 'manual']);
  const m = new Map(manual.pteFinal.map((x) => [x.vpn, x.after]));
  assert.deepEqual([m.get(3), m.get(4)], [{ ppn: null, v: 0 }, { ppn: 3, v: 1 }]);
  assert.equal(manual.totals.evictions, 1);
});

test('si la página expulsada estaba en la TLB, su entrada se invalida', () => {
  const cfg = { ...CFG, physPages: 2, tlbSize: 2 };
  const r = run(cfg, '0x0 0x0 1\n0x1 0x1 2', '0x0 0x0 1\n0x1 0x1 1', '0x5000 0x1');
  assert.equal(r.rows[0].evicted.fromTLB, true);
  assert.deepEqual(r.tlbFinal.filter((e) => e.v).map((e) => V.H(e.vpn)).sort(), ['0x0', '0x5']);
});

test('las entradas de la TLB que no coinciden con la PTE generan avisos', () => {
  const r = run(CFG, '0x2 0x3 1\n0x9 0x6 2', '0x2 0x3 1\n0x9 0x7 1', '0x2000');
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /0x9.*PPN 0x6.*PPN 0x7/);
  assert.equal(run(CFG, '0x4 0x1 1', '0x2 0x3 1', '0x2000').warnings.length, 1);
});

test('la traducción coincide con un modelo de referencia independiente en secuencias aleatorias', () => {
  const rng = makeRng(2027);
  let n = 0;
  for (let t = 0; t < 200; t++) {
    const tlbSize = 2 + rng(4), cfg = { vaBits: 16, pageBytes: 4096, ppnBits: 5, physPages: 32, tlbSize };
    // random PTE (a valid page needs a distinct PPN) and a TLB that is a subset of it
    const vpns = Array.from({ length: 16 }, (_, i) => i).sort(() => rng(3) - 1);
    const valid = vpns.slice(0, 3 + rng(8));
    const ppns = Array.from({ length: 32 }, (_, i) => i).sort(() => rng(3) - 1).slice(0, valid.length);
    const pte = new Map(valid.map((v, i) => [v, ppns[i]]));
    const inTlb = valid.slice(0, Math.min(tlbSize, valid.length));
    const text = { pte: valid.map((v) => `${V.H(v)} ${V.H(pte.get(v))} 1`).join('\n'), tlb: inTlb.map((v, i) => `${V.H(v)} ${V.H(pte.get(v))} ${i + 1}`).join('\n') };
    const addrs = Array.from({ length: 6 + rng(10) }, () => rng(16) * 4096 + rng(4096));
    const r = run(cfg, text.tlb, text.pte, addrs.map((a) => V.H(a, 4)).join('\n'));
    let tlb = inTlb.map((v) => ({ vpn: v, ppn: pte.get(v) })); // MRU first
    addrs.forEach((a, i) => {
      const vpn = Math.floor(a / 4096), row = r.rows[i];
      const idx = tlb.findIndex((e) => e.vpn === vpn);
      let kind;
      if (idx >= 0) { kind = 'HIT_TLB'; const e = tlb.splice(idx, 1)[0]; tlb.unshift(e); }
      else {
        if (pte.has(vpn)) kind = 'HIT_PTE';
        else {
          kind = 'PFE';
          const used = new Set(pte.values());
          let p = 0; while (used.has(p)) p++;
          pte.set(vpn, p);
        }
        tlb.unshift({ vpn, ppn: pte.get(vpn) });
        if (tlb.length > tlbSize) tlb.pop();
      }
      n++;
      assert.equal(row.kind, kind, `acceso ${i + 1}`);
      assert.equal(row.ppn, pte.get(vpn), `PPN del acceso ${i + 1}`);
      assert.equal(row.pa, pte.get(vpn) * 4096 + (a % 4096));
      const got = row.tlb.filter((e) => e.v).sort((x, y) => x.lru - y.lru).map((e) => [e.vpn, e.ppn, e.lru]);
      assert.deepEqual(got, tlb.map((e, k) => [e.vpn, e.ppn, k + 1]), `TLB tras el acceso ${i + 1}`);
    });
  }
  assert.ok(n > 1000);
});

test('reemplazo FIFO, LRU y óptimo en ejemplos conocidos', () => {
  const textbook = V.parseSequence('7 0 1 2 0 3 0 4 2 3 0 3 2 1 2 0 1 7 0 1').seq;
  const f = (seq, k, a) => V.replacement(seq, k, a).misses;
  assert.deepEqual(['FIFO', 'LRU', 'OPT'].map((a) => f(textbook, 3, a)), [15, 12, 9]);
  const belady = V.parseSequence('1 2 3 4 1 2 5 1 2 3 4 5').seq;
  assert.deepEqual([f(belady, 3, 'FIFO'), f(belady, 4, 'FIFO')], [9, 10]); // Belady's anomaly
  assert.deepEqual([f(belady, 3, 'LRU'), f(belady, 4, 'LRU')], [10, 8]);
});

test('el reemplazo sustituye en el hueco de la víctima y registra quién sale', () => {
  const r = V.replacement([1, 2, 3, 1, 4], 3, 'LRU');
  assert.deepEqual(r.steps.map((s) => s.slots.join(',')), ['1,,', '1,2,', '1,2,3', '1,2,3', '1,4,3']);
  assert.deepEqual(r.steps.map((s) => s.victim), [null, null, null, null, 2]);
  assert.deepEqual(r.steps.map((s) => s.hit), [false, false, false, true, false]);
});

test('tamaños de la PTE y capacidad de la memoria virtual', () => {
  const d = V.dimension({ vaBits: 32, pageBytes: 4096, ramBytes: Math.pow(2, 30) });
  assert.deepEqual([d.offBits, d.vpnBits, d.ppnBits, d.paBits, d.pteRowBits], [12, 20, 18, 30, 19]);
  assert.equal(d.pteRows, 1048576n); assert.equal(d.pteBits, 19n * 1048576n);
  assert.deepEqual([d.vmText, d.pteText], ['4 GB', '2.375 MB']);
  const wide = V.dimension({ vaBits: 64, pageBytes: 16384, ramBytes: Math.pow(2, 34), extraBits: 3 });
  assert.deepEqual([wide.vpnBits, wide.ppnBits, wide.pteRowBits, wide.vmText], [50, 20, 24, '16 EB']);
  assert.match(V.dimension({ vaBits: 32, pageBytes: 3000, ramBytes: 1024 }).errors[0], /potencia de 2/);
});

test('tabla multinivel: niveles, reparto de bits y accesos con miss en la TLB', () => {
  const m = V.multilevel({ vaBits: 32, pageBytes: 4096, pteBytes: 4 });
  assert.deepEqual([m.vpnBits, m.entriesPerPage, m.bitsPerLevel, m.levels, m.split, m.accessesOnTLBMiss], [20, 1024, 10, 2, [10, 10], 3]);
  const x86 = V.multilevel({ vaBits: 48, pageBytes: 4096, pteBytes: 8 });
  assert.deepEqual([x86.levels, x86.split, x86.accessesOnTLBMiss], [4, [9, 9, 9, 9], 5]);
  assert.deepEqual(V.multilevel({ vaBits: 32, pageBytes: 8192, pteBytes: 4 }).split, [10, 9]);
});

test('errores de entrada con su línea', () => {
  const bad = (f) => f().errors.join(' ');
  assert.match(bad(() => V.parseTLB('0x2 0x3 1\n0x1 0x1 2', { ...CFG, tlbSize: 1 })), /1 entrada y has escrito 2/);
  assert.match(bad(() => V.parseTLB('0x2 0x3 1\n0x9 0x7 1', CFG)), /mismo número LRU/);
  assert.match(bad(() => V.parseTLB('0x2 0x3 1\n0x2 0x4 2', CFG)), /mismo VPN/);
  assert.match(bad(() => V.parsePTE('0x1 0x3 1\n0x2 0x3 1', CFG)), /misma página física/);
  assert.match(bad(() => V.parsePTE('0x1 0x30 1', CFG)), /no cabe en 4 bits/);
  assert.match(bad(() => V.parseAccesses('0x1FFFF', CFG)), /no cabe en 16 bits/);
  assert.match(V.validate({ ...CFG, pageBytes: 3000 }).join(' '), /potencia de 2/);
  assert.match(V.validate({ ...CFG, physPages: 99 }).join(' '), /entre 1 y 16/);
});
