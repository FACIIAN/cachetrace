'use strict';
/*
 * Excel workbook of the virtual memory tool. ExcelJS is passed in so this file works in the browser and in Node.
 * data = { translation?, sizes?, replacement? } (see build()).
 */
const VMExcel = (function () {
  const COLORS = { gray: 'FFE7E6E6', vpn: 'FFC9DAF8', ppn: 'FFEA9999', off: 'FFB6D7A8', chg: 'FFFFF2CC', hitTlb: 'FFB6D7A8', hitPte: 'FFFFE599', pfe: 'FFF4B6B6' };
  const KIND_FILL = { HIT_TLB: COLORS.hitTlb, HIT_PTE: COLORS.hitPte, PFE: COLORS.pfe };
  const font = { name: 'Arial', size: 10 };
  const thin = { style: 'thin', color: { argb: 'FF000000' } };
  const med = { style: 'medium', color: { argb: 'FF000000' } };
  const box = { top: thin, bottom: thin, left: thin, right: thin };
  const fillOf = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
  const hexs = (n, w) => Math.floor(n).toString(16).toUpperCase().padStart(w || 0, '0');
  const H = (n, w) => '0x' + hexs(n, w);
  const colName = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

  function put(ws, r, c, value, o) {
    o = o || {};
    const cell = ws.getCell(r, c);
    cell.value = value === undefined ? null : value;
    cell.font = { ...font, bold: !!o.bold };
    cell.alignment = { horizontal: o.left ? 'left' : 'center', vertical: 'middle', wrapText: !!o.wrap };
    if (o.fill) cell.fill = fillOf(o.fill);
    cell.border = o.noBorder ? {} : (o.border || box);
    if (o.numFmt) cell.numFmt = o.numFmt;
    return cell;
  }
  const head = (ws, r, c, v, fill) => put(ws, r, c, v, { bold: true, fill: fill || COLORS.gray });

  /* ------------------------------------------------------------ statement */
  function addStatement(wb, t) {
    const ws = wb.addWorksheet('Enunciado');
    const { cfg, geo } = t;
    ws.getColumn(1).width = 34; ws.getColumn(2).width = 18; ws.getColumn(3).width = 14; ws.getColumn(4).width = 14;
    let r = 1;
    head(ws, r, 1, 'Parámetro'); head(ws, r, 2, 'Valor'); r++;
    [['Bits de la dirección virtual', cfg.vaBits], ['Tamaño de página (bytes)', cfg.pageBytes], ['Bits del offset', geo.offBits], ['Bits del VPN', geo.vpnBits], ['Bits del PPN', geo.ppnBits],
      ['Bits de la dirección física', geo.paBits], ['Páginas físicas disponibles', cfg.physPages], ['Entradas de la TLB', cfg.tlbSize]].forEach(([k, v]) => { put(ws, r, 1, k, { left: true }); put(ws, r, 2, v); r++; });
    r += 1;
    ws.getCell(r, 1).value = 'TLB inicial'; ws.getCell(r, 1).font = { ...font, bold: true }; r++;
    ['Fila', 'VPN', 'PPN', 'LRU'].forEach((h, i) => head(ws, r, 1 + i, h)); r++;
    t.tlbInit.forEach((e, i) => { put(ws, r, 1, i + 1); put(ws, r, 2, e.v ? H(e.vpn) : '—'); put(ws, r, 3, e.v ? H(e.ppn) : '—'); put(ws, r, 4, e.v ? e.lru : '—'); r++; });
    r += 1;
    ws.getCell(r, 1).value = 'PTE inicial'; ws.getCell(r, 1).font = { ...font, bold: true }; r++;
    ['VPN', 'PPN', 'V'].forEach((h, i) => head(ws, r, 1 + i, h)); r++;
    t.pteInit.forEach((e) => { put(ws, r, 1, H(e.vpn)); put(ws, r, 2, e.v ? H(e.ppn) : '—'); put(ws, r, 3, e.v); r++; });
    r += 1;
    ws.getCell(r, 1).value = 'Accesos'; ws.getCell(r, 1).font = { ...font, bold: true }; r++;
    head(ws, r, 1, 'N.º'); head(ws, r, 2, 'Dirección virtual'); r++;
    t.accesses.forEach((a, i) => { put(ws, r, 1, i + 1); put(ws, r, 2, H(a.va, geo.vaHex) + (a.victim !== undefined ? ` (expulsar ${H(a.victim)})` : '')); r++; });
  }

  /* ------------------------------------------------------------ accesses (with formulas) */
  function addAccesses(wb, t, explain) {
    const { cfg, geo, res } = t;
    const ws = wb.addWorksheet('Accesos', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
    const nb = cfg.vaBits, formulas = cfg.vaBits <= 40 && geo.paBits <= 40;
    const bitCol = (k) => 3 + (nb - 1 - k);
    let c = 3 + nb;
    const cVpn = c++, cOff = c++, cRes = c++, cPpn = c++, cPa = c++, cUt = c++, cUp = c++, cEv = c++, cCom = c++;
    head(ws, 1, 1, 'N.º'); head(ws, 1, 2, 'DIR. VIRTUAL');
    for (let k = nb - 1; k >= 0; k--) head(ws, 1, bitCol(k), k, k >= geo.offBits ? COLORS.vpn : COLORS.off);
    [[cVpn, 'VPN'], [cOff, 'OFFSET'], [cRes, 'RESULTADO'], [cPpn, 'PPN'], [cPa, 'DIR. FÍSICA'], [cUt, 'ACT. TLB'], [cUp, 'ACT. PTE'], [cEv, 'EXPULSADA'], [cCom, 'COMENTARIO']].forEach(([cc, h]) => head(ws, 1, cc, h));
    ws.getColumn(1).width = 6; ws.getColumn(2).width = Math.max(14, geo.vaHex + 6);
    for (let k = 0; k < nb; k++) ws.getColumn(bitCol(k)).width = 4.3;
    ws.getColumn(cVpn).width = Math.max(9, geo.vpnHex + 5); ws.getColumn(cOff).width = Math.max(9, geo.offHex + 5); ws.getColumn(cRes).width = 12; ws.getColumn(cPpn).width = Math.max(8, geo.ppnHex + 5);
    ws.getColumn(cPa).width = Math.max(13, geo.paHex + 6); ws.getColumn(cUt).width = 10; ws.getColumn(cUp).width = 10; ws.getColumn(cEv).width = 16; ws.getColumn(cCom).width = 110;
    res.rows.forEach((row, i) => {
      const r = i + 2;
      put(ws, r, 1, row.n);
      put(ws, r, 2, H(row.va, geo.vaHex));
      const ref = `MID($B${r},3,12)`;
      for (let k = 0; k < nb; k++) {
        const bit = Math.floor(row.va / Math.pow(2, k)) % 2;
        put(ws, r, bitCol(k), formulas ? { formula: `MOD(INT(HEX2DEC(${ref})/${Math.pow(2, k)}),2)`, result: bit } : bit, { fill: k >= geo.offBits ? COLORS.vpn : COLORS.off });
      }
      put(ws, r, cVpn, formulas ? { formula: `"0x"&DEC2HEX(INT(HEX2DEC(${ref})/${cfg.pageBytes}))`, result: H(row.vpn) } : H(row.vpn));
      put(ws, r, cOff, formulas ? { formula: `"0x"&DEC2HEX(MOD(HEX2DEC(${ref}),${cfg.pageBytes}))`, result: H(row.offset) } : H(row.offset));
      put(ws, r, cRes, { HIT_TLB: 'HIT TLB', HIT_PTE: 'HIT PTE', PFE: 'PFE' }[row.kind], { bold: true, fill: KIND_FILL[row.kind] });
      put(ws, r, cPpn, H(row.ppn), { fill: COLORS.ppn });
      const pr = `MID(${colName(cPpn)}${r},3,12)`, orf = `MID(${colName(cOff)}${r},3,12)`;
      put(ws, r, cPa, formulas ? { formula: `"0x"&DEC2HEX(HEX2DEC(${pr})*${cfg.pageBytes}+HEX2DEC(${orf}),${geo.paHex})`, result: H(row.pa, geo.paHex) } : H(row.pa, geo.paHex));
      put(ws, r, cUt, row.updTLB ? 'X' : ''); put(ws, r, cUp, row.updPTE ? 'X' : '');
      put(ws, r, cEv, row.evicted ? `${H(row.evicted.vpn)} (PPN ${H(row.evicted.ppn)})` : '');
      put(ws, r, cCom, explain(row, cfg) + row.notes.map((n) => ' ' + n).join(''), { left: true });
    });
    const last = res.rows.length + 1;
    const t0 = last + 2;
    put(ws, t0, 1, 'Totales', { bold: true, left: true, noBorder: true });
    [['HIT TLB', res.totals.hitsTLB], ['HIT PTE', res.totals.hitsPTE], ['PFE', res.totals.pfe], ['Accesos', res.totals.accesses]].forEach(([k, v], i) => { put(ws, t0 + 1 + i, 2, k, { left: true, bold: true }); put(ws, t0 + 1 + i, 3, v); });
    ws.mergeCells(t0 + 1, 3, t0 + 1, 4); ws.mergeCells(t0 + 2, 3, t0 + 2, 4); ws.mergeCells(t0 + 3, 3, t0 + 3, 4); ws.mergeCells(t0 + 4, 3, t0 + 4, 4);
    // thick left edge on the first data column, like in the cache workbook
    for (let r = 2; r <= last; r++) ws.getCell(r, 1).border = { ...box, left: med };
  }

  /* ------------------------------------------------------------ TLB per access (exam layout) */
  function addTlbGrid(wb, t) {
    const { cfg, res } = t;
    const ws = wb.addWorksheet('TLB por acceso');
    const N = res.tlbStates.length, T = cfg.tlbSize;
    head(ws, 1, 1, 'Fila'); ws.mergeCells(1, 1, 2, 1);
    ws.getColumn(1).width = 6;
    ['VPN', 'PPN', 'LRU'].forEach((name, b) => {
      const c1 = 2 + b * (N + 1), c2 = c1 + N - 1;
      ws.mergeCells(1, c1, 1, c2); head(ws, 1, c1, name);
      for (let c = c1 + 1; c <= c2; c++) ws.getCell(1, c).border = box;
      for (let i = 0; i < N; i++) { head(ws, 2, c1 + i, i); ws.getColumn(c1 + i).width = name === 'LRU' ? 4.5 : 6.5; }
      if (b < 2) ws.getColumn(c2 + 1).width = 2;
      for (let r = 0; r < T; r++) {
        for (let i = 0; i < N; i++) {
          const e = res.tlbStates[i][r];
          const v = e.v ? (name === 'LRU' ? e.lru : H(e[name.toLowerCase()])) : '—';
          put(ws, 3 + r, c1 + i, v, { fill: e.changed ? COLORS.chg : undefined });
        }
      }
    });
    for (let r = 0; r < T; r++) put(ws, 3 + r, 1, r + 1, { bold: true });
    // result of every access under the VPN block
    const rr = 3 + T + 1;
    put(ws, rr, 1, 'Resultado', { bold: true, noBorder: true, left: true });
    ws.getColumn(1).width = 10;
    res.rows.forEach((row, i) => put(ws, rr, 2 + i + 1, { HIT_TLB: 'HIT TLB', HIT_PTE: 'HIT PTE', PFE: 'PFE' }[row.kind], { fill: KIND_FILL[row.kind], bold: true }));
    ws.getRow(rr).height = 15;
    put(ws, rr + 1, 1, 'Dirección', { bold: true, noBorder: true, left: true });
    res.rows.forEach((row, i) => put(ws, rr + 1, 2 + i + 1, H(row.va, t.geo.vaHex)));
    for (let i = 0; i < res.rows.length; i++) ws.getColumn(3 + i).width = Math.max(ws.getColumn(3 + i).width, 9);
    ws.getCell(rr + 3, 1).value = 'Columna 0: estado inicial. Las celdas amarillas son las de la fila que se usa o se sustituye en ese acceso. LRU 1 = entrada más reciente.';
    ws.getCell(rr + 3, 1).font = { ...font, italic: true };
  }

  /* ------------------------------------------------------------ PTE and final TLB */
  function addPte(wb, t) {
    const { res } = t;
    const ws = wb.addWorksheet('PTE y TLB final');
    ['VPN', 'PPN inicial', 'V inicial', 'PPN final', 'V final', 'Cambio'].forEach((h, i) => { head(ws, 1, 1 + i, h); ws.getColumn(1 + i).width = i === 5 ? 18 : 12; });
    res.pteFinal.forEach((r, i) => {
      const row = i + 2, f = r.changed ? COLORS.chg : undefined;
      put(ws, row, 1, H(r.vpn), { fill: f }); put(ws, row, 2, r.before.v ? H(r.before.ppn) : '—', { fill: f }); put(ws, row, 3, r.before.v, { fill: f });
      put(ws, row, 4, r.after.v ? H(r.after.ppn) : '—', { fill: f }); put(ws, row, 5, r.after.v, { fill: f });
      put(ws, row, 6, r.changed ? `${r.before.v ? H(r.before.ppn) : '(vacío)'} → ${r.after.v ? H(r.after.ppn) : '(vacío)'}` : '', { fill: f });
    });
    let r = res.pteFinal.length + 4;
    ws.getCell(r, 1).value = 'TLB final'; ws.getCell(r, 1).font = { ...font, bold: true }; r++;
    ['Fila', 'VPN', 'PPN', 'LRU'].forEach((h, i) => head(ws, r, 1 + i, h)); r++;
    res.tlbFinal.forEach((e, i) => { put(ws, r, 1, i + 1); put(ws, r, 2, e.v ? H(e.vpn) : '—'); put(ws, r, 3, e.v ? H(e.ppn) : '—'); put(ws, r, 4, e.v ? e.lru : '—'); r++; });
  }

  /* ------------------------------------------------------------ sizes and multilevel (with formulas) */
  function addSizes(wb, s) {
    const d = s.dim;
    const ws = wb.addWorksheet('Tamaños');
    ws.getColumn(1).width = 46; ws.getColumn(2).width = 22; ws.getColumn(3).width = 16; ws.getColumn(4).width = 52;
    ['Concepto', 'Valor', 'Equivale a', 'Cálculo'].forEach((h, i) => head(ws, 1, 1 + i, h));
    const num = (x) => Number(x);
    const rows = [
      ['Bits de la dirección virtual', d.vaBits, '', 'Dato'],
      ['Tamaño de página (bytes)', s.pageBytes, '', 'Dato'],
      ['Bits de la dirección física', d.paBits, '', 'Dato (o log2 de la memoria física)'],
      ['Bits extra por fila de la PTE', d.extraBits, '', 'Dato (permisos, dirty…)'],
      ['Bits del offset', { formula: 'ROUND(LOG(B3,2),0)', result: d.offBits }, '', 'log2(tamaño de página)'],
      ['Bits del VPN', { formula: 'B2-B6', result: d.vpnBits }, '', 'Bits de la dirección virtual − offset'],
      ['Bits del PPN', { formula: 'B4-B6', result: d.ppnBits }, '', 'Bits de la dirección física − offset'],
      ['Capacidad de la memoria virtual (bytes)', { formula: '2^B2', result: num(d.vmBytes) }, d.vmText, '2^(bits de la dirección virtual)'],
      ['Memoria física (bytes)', { formula: '2^B4', result: num(d.ramBytes) }, d.ramText, '2^(bits de la dirección física)'],
      ['Páginas virtuales (filas de la PTE)', { formula: '2^B7', result: num(d.virtualPages) }, '', '2^VPN'],
      ['Páginas físicas', { formula: '2^B8', result: num(d.physicalPages) }, '', '2^PPN'],
      ['Bits por fila de la PTE', { formula: 'B8+1+B5', result: d.pteRowBits }, '', 'PPN + 1 bit de validez + bits extra'],
      ['Tamaño de la PTE (bits)', { formula: 'B11*B13', result: num(d.pteBits) }, '', 'Filas × bits por fila'],
      ['Tamaño de la PTE (bytes)', { formula: 'B14/8', result: num(d.pteBits) / 8 }, d.pteText, 'Bits ÷ 8'],
    ];
    rows.forEach((r, i) => {
      put(ws, 2 + i, 1, r[0], { left: true }); put(ws, 2 + i, 2, r[1], { numFmt: '#,##0.###' }); put(ws, 2 + i, 3, r[2]); put(ws, 2 + i, 4, r[3], { left: true });
    });
    const m = s.multi;
    if (m && !m.errors.length) {
      const wm = wb.addWorksheet('Multinivel');
      wm.getColumn(1).width = 50; wm.getColumn(2).width = 20; wm.getColumn(3).width = 16;
      ['Concepto', 'Valor', 'Equivale a'].forEach((h, i) => head(wm, 1, 1 + i, h));
      [['Bits del VPN', m.vpnBits, ''], ['Bytes por entrada', s.pteBytes, ''], ['Entradas por página', m.entriesPerPage, ''], ['Bits por nivel (máximo)', m.bitsPerLevel, ''], ['Niveles necesarios', m.levels, ''],
        ['Reparto de la dirección virtual', `${m.split.join(' + ')} + ${m.offBits} (offset)`, ''], ['Tabla única (bytes)', Number(m.singleBytes), s.singleText], ['Tabla del primer nivel (bytes)', Number(m.topBytes), s.topText],
        ['Accesos a memoria con miss en la TLB (niveles + dato)', m.accessesOnTLBMiss, '']].forEach((r, i) => { put(wm, 2 + i, 1, r[0], { left: true }); put(wm, 2 + i, 2, r[1], { numFmt: '#,##0' }); put(wm, 2 + i, 3, r[2]); });
    }
  }

  /* ------------------------------------------------------------ replacement */
  function addReplacement(wb, rp) {
    const names = { FIFO: 'FIFO', LRU: 'LRU', OPT: 'Óptimo' };
    rp.results.forEach((r) => {
      const ws = wb.addWorksheet(names[r.algo]);
      const N = r.steps.length;
      ws.getColumn(1).width = 12;
      head(ws, 1, 1, 'Acceso');
      r.steps.forEach((s, i) => { head(ws, 1, 2 + i, s.n); ws.getColumn(2 + i).width = 5; });
      put(ws, 2, 1, 'Página', { bold: true, left: true });
      r.steps.forEach((s, i) => put(ws, 2, 2 + i, s.page, { bold: true }));
      for (let k = 0; k < r.size; k++) {
        put(ws, 3 + k, 1, `Hueco ${k + 1}`, { bold: true, left: true });
        r.steps.forEach((s, i) => put(ws, 3 + k, 2 + i, s.slots[k] === null ? '' : s.slots[k], { fill: !s.hit && s.slot === k ? COLORS.chg : undefined }));
      }
      const rr = 3 + r.size;
      put(ws, rr, 1, 'Resultado', { bold: true, left: true });
      r.steps.forEach((s, i) => put(ws, rr, 2 + i, s.hit ? 'hit' : 'fallo', { fill: s.hit ? COLORS.hitTlb : COLORS.pfe }));
      put(ws, rr + 1, 1, 'Sale', { bold: true, left: true });
      r.steps.forEach((s, i) => put(ws, rr + 1, 2 + i, s.victim === null ? '' : s.victim));
      put(ws, rr + 3, 1, 'Fallos', { bold: true, left: true }); put(ws, rr + 3, 2, r.misses);
      put(ws, rr + 4, 1, 'Hits', { bold: true, left: true }); put(ws, rr + 4, 2, r.hits);
      put(ws, rr + 5, 1, 'Tasa de aciertos', { bold: true, left: true }); put(ws, rr + 5, 2, { formula: `B${rr + 4}/${N}`, result: r.hits / N }, { numFmt: '0.0%' });
      ws.mergeCells(rr + 3, 2, rr + 3, 3); ws.mergeCells(rr + 4, 2, rr + 4, 3); ws.mergeCells(rr + 5, 2, rr + 5, 3);
    });
  }

  /**
   * data.translation: { cfg, geo, res, tlbInit, pteInit, accesses, explain, tlbGrid }
   * data.sizes: { dim, multi, pageBytes, pteBytes, singleText, topText }
   * data.replacement: { results }
   */
  function build(ExcelJS, data) {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'CacheTrace'; wb.lastModifiedBy = 'CacheTrace';
    let n = 0;
    if (data.translation) {
      const t = data.translation;
      addStatement(wb, t); addAccesses(wb, t, t.explain);
      if (t.tlbGrid !== false) addTlbGrid(wb, t);
      addPte(wb, t); n++;
    }
    if (data.sizes) { addSizes(wb, data.sizes); n++; }
    if (data.replacement) { addReplacement(wb, data.replacement); n++; }
    if (!n) throw new Error('No hay nada que exportar: calcula primero.');
    return wb;
  }

  return { build, COLORS };
})();
if (typeof module !== 'undefined') module.exports = VMExcel;
