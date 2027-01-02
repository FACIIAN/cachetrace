'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const V = require('../src/vmmodel.js');
const X = require('../src/vmexcel.js');

const CFG = { vaBits: 16, pageBytes: 4096, ppnBits: 4, physPages: 10, tlbSize: 4 };
const PTE = '0x0 0x4 1\n0x1 - 0\n0x2 0x3 1\n0x5 0x0 1\n0x9 0x7 1\n0xB 0x1 1\n0xC 0x2 1\n0xE 0x9 1';
const TLB = '0x2 0x3 1\n0x9 0x7 2\n0x5 0x0 3\n0xC 0x2 4';
const ACC = '0x2A10\n0x7BCD\n0xB004\n0x2FFF\n0xE123';

function translation(grid = true) {
  const T = V.parseTLB(TLB, CFG), P = V.parsePTE(PTE, CFG), A = V.parseAccesses(ACC, CFG);
  const res = V.translate(CFG, T.entries, P.rows, A.accesses);
  return { cfg: CFG, geo: res.geo, res, tlbInit: res.tlbInit, pteInit: P.rows, accesses: A.accesses, explain: V.explain, tlbGrid: grid };
}
const reload = async (wb) => { const out = new ExcelJS.Workbook(); await out.xlsx.load(await wb.xlsx.writeBuffer()); return out; };
const text = (c) => (c.value && typeof c.value === 'object' && 'result' in c.value ? c.value.result : c.value);

test('el libro de la traducción tiene las hojas del enunciado, los accesos, la TLB y la PTE', async () => {
  const wb = await reload(X.build(ExcelJS, { translation: translation() }));
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Enunciado', 'Accesos', 'TLB por acceso', 'PTE y TLB final']);
  const st = wb.getWorksheet('Enunciado');
  assert.equal(st.getCell('A2').value, 'Bits de la dirección virtual');
  assert.equal(st.getCell('B2').value, 16);
  assert.equal(st.getCell('B9').value, 4); // TLB entries
});

test('la hoja de accesos lleva fórmulas con su resultado y los colores del reparto de bits', async () => {
  const wb = await reload(X.build(ExcelJS, { translation: translation() }));
  const ws = wb.getWorksheet('Accesos');
  const head = ws.getRow(1).values.slice(1);
  assert.equal(head[0], 'N.º'); assert.equal(head[2], 15); assert.equal(head[17], 0); assert.equal(head[18], 'VPN');
  const r = ws.getRow(3); // second access 0x7BCD -> PFE in page 0x5
  assert.equal(r.getCell(2).value, '0x7BCD');
  const vpn = r.getCell(19), off = r.getCell(20), res = r.getCell(21), ppn = r.getCell(22), pa = r.getCell(23);
  assert.match(vpn.value.formula, /DEC2HEX\(INT\(HEX2DEC\(MID\(\$B3,3,12\)\)\/4096\)\)/);
  assert.equal(vpn.value.result, '0x7'); assert.equal(off.value.result, '0xBCD');
  assert.equal(res.value, 'PFE'); assert.equal(ppn.value, '0x5');
  assert.equal(pa.value.result, '0x5BCD');
  assert.match(pa.value.formula, /HEX2DEC\(MID\(V3,3,12\)\)\*4096\+HEX2DEC\(MID\(T3,3,12\)\)/);
  // bit 15 (VPN) blue, bit 0 (offset) green
  assert.equal(ws.getRow(1).getCell(3).fill.fgColor.argb, X.COLORS.vpn);
  assert.equal(ws.getRow(1).getCell(18 - 1).fill.fgColor.argb, X.COLORS.off);
  assert.equal(r.getCell(21).fill.fgColor.argb, X.COLORS.pfe);
});

test('la hoja de la TLB por acceso sigue el formato del examen y marca los cambios', async () => {
  const t = translation();
  const wb = await reload(X.build(ExcelJS, { translation: t }));
  const ws = wb.getWorksheet('TLB por acceso');
  const N = t.res.tlbStates.length; // initial state + 5 accesses
  assert.equal(ws.getCell(1, 2).value, 'VPN');
  assert.equal(ws.getCell(1, 2 + (N + 1)).value, 'PPN');
  assert.equal(ws.getCell(1, 2 + 2 * (N + 1)).value, 'LRU');
  assert.equal(ws.getCell(3, 2).value, '0x2'); // row 1, column 0
  assert.equal(ws.getCell(3, 2 + 1).fill.fgColor.argb, X.COLORS.chg); // access 1 hits row 1
  const other = ws.getCell(4, 2 + 1).fill; // the other rows are not touched
  assert.notEqual(other && other.fgColor && other.fgColor.argb, X.COLORS.chg);
  // access 2 (PFE in page 7) replaces row 4 and changes its cell
  assert.equal(ws.getCell(6, 2 + 2).value, '0x7');
  assert.equal(ws.getCell(6, 2 + 2).fill.fgColor.argb, X.COLORS.chg);
  assert.equal(ws.getCell(3 + 4 + 1, 1).value, 'Resultado');
});

test('se puede omitir la hoja de la TLB por acceso', async () => {
  const wb = await reload(X.build(ExcelJS, { translation: translation(false) }));
  assert.equal(wb.getWorksheet('TLB por acceso'), undefined);
});

test('la hoja de la PTE marca las filas que cambian', async () => {
  const wb = await reload(X.build(ExcelJS, { translation: translation() }));
  const ws = wb.getWorksheet('PTE y TLB final');
  const rows = ws.getSheetValues().slice(2).filter((r) => r && String(r[1]).startsWith('0x'));
  const r7 = rows.find((r) => r[1] === '0x7');
  assert.deepEqual([r7[2], r7[3], r7[4], r7[5], r7[6]], ['—', 0, '0x5', 1, '(vacío) → 0x5']);
});

test('los tamaños se exportan con fórmulas que dan los mismos valores', async () => {
  const d = V.dimension({ vaBits: 32, pageBytes: 8192, ramBytes: Math.pow(2, 31) });
  const m = V.multilevel({ vaBits: 32, pageBytes: 8192, pteBytes: 4 });
  const wb = await reload(X.build(ExcelJS, { sizes: { dim: d, multi: m, pageBytes: 8192, pteBytes: 4, singleText: V.sizeText(m.singleBytes), topText: V.sizeText(m.topBytes) } }));
  const ws = wb.getWorksheet('Tamaños');
  const val = (row) => text(ws.getCell(row, 2));
  assert.deepEqual([val(6), val(7), val(8)], [d.offBits, d.vpnBits, d.ppnBits]);
  assert.equal(val(9), 4294967296); assert.equal(val(15), Number(d.pteBits) / 8);
  assert.equal(ws.getCell(7, 2).value.formula, 'B2-B6');
  const ml = wb.getWorksheet('Multinivel');
  assert.equal(ml.getCell(6, 2).value, 2); assert.equal(ml.getCell(7, 2).value, '10 + 9 + 13 (offset)');
});

test('el reemplazo genera una hoja por algoritmo con totales', async () => {
  const seq = V.parseSequence('1 2 3 4 2 1 5 6 2 1 2 3 7 6 3 2 1 2 3 6').seq;
  const results = ['FIFO', 'LRU', 'OPT'].map((a) => V.replacement(seq, 4, a));
  const wb = await reload(X.build(ExcelJS, { replacement: { results } }));
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['FIFO', 'LRU', 'Óptimo']);
  const fifo = wb.getWorksheet('FIFO');
  assert.equal(fifo.getCell(1, 2).value, 1); assert.equal(fifo.getCell(2, 2).value, 1);
  const base = 3 + 4;
  assert.equal(fifo.getCell(base + 3, 2).value, results[0].misses);
  assert.equal(text(fifo.getCell(base + 5, 2)), results[0].hits / seq.length);
});

test('sin datos no se genera un libro vacío', () => {
  assert.throws(() => X.build(ExcelJS, {}), /nada que exportar/);
});

test('con direcciones de más de 40 bits se escriben valores en lugar de fórmulas (HEX2DEC admite 10 cifras)', async () => {
  const cfg = { vaBits: 48, pageBytes: 4096, ppnBits: 20, physPages: 1000, tlbSize: 2 };
  const T = V.parseTLB('', cfg), P = V.parsePTE('', cfg), A = V.parseAccesses('0x123456789ABC', cfg);
  const res = V.translate(cfg, T.entries, P.rows, A.accesses);
  const wb = await reload(X.build(ExcelJS, { translation: { cfg, geo: res.geo, res, tlbInit: res.tlbInit, pteInit: P.rows, accesses: A.accesses, explain: V.explain } }));
  const ws = wb.getWorksheet('Accesos');
  const vpnCell = ws.getRow(2).getCell(3 + 48);
  assert.equal(typeof vpnCell.value, 'string'); assert.equal(vpnCell.value, '0x123456789');
});
