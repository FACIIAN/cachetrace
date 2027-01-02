'use strict';
/*
 * Virtual memory model used by the virtual memory tool. No DOM access.
 *
 * Conventions (the ones used in the exercises):
 *  - Paging with a single-level page table (PTE) and a fully associative TLB with LRU replacement.
 *  - TLB LRU numbers: 1 is the most recently used entry and N (the TLB size) the oldest one.
 *  - TLB hit: the entry becomes 1 and the entries that were more recent than it are aged by one.
 *  - TLB miss with a valid PTE: the page is "hit PTE"; the translation is loaded into the TLB, replacing a free row
 *    or the entry with the highest LRU number.
 *  - Page fault (PFE): the page is not in main memory. The first free physical page (lowest PPN not used by a valid PTE)
 *    is assigned, the PTE becomes valid and the translation is loaded into the TLB.
 *  - If no physical page is free, a victim page is evicted: the one given in the access, or the least recently used
 *    among the pages with known recency (initial TLB and accessed pages).
 */
const VMModel = (function () {
  const hexs = (n, w) => Math.floor(n).toString(16).toUpperCase().padStart(w || 0, '0');
  const H = (n, w) => '0x' + hexs(n, w);
  const isPow2 = (n) => Number.isInteger(n) && n > 0 && Math.log2(n) % 1 === 0;
  const log2i = (n) => Math.round(Math.log2(n));

  function parseHex(s) {
    const t = String(s).trim().toLowerCase().replace(/^0x/, '');
    return /^[0-9a-f]+$/.test(t) ? parseInt(t, 16) : undefined;
  }
  const NONE = /^(-+|—|–|\?|vac[ií]o|vac[ií]a|libre|disco|disk|ninguna|ninguno|n\/a)$/i;
  const tokens = (line) => line.replace(/(#|\/\/).*$/, '').replace(/->|→|=>/g, ' ').trim().split(/[\s,;|]+/).filter(Boolean);

  /* ---------------------------------------------------------------- configuration */
  function validate(cfg) {
    const e = [];
    if (!Number.isInteger(cfg.vaBits) || cfg.vaBits < 8 || cfg.vaBits > 48) e.push('Las direcciones virtuales deben tener entre 8 y 48 bits.');
    if (!isPow2(cfg.pageBytes) || cfg.pageBytes < 2) e.push('El tamaño de página debe ser una potencia de 2.');
    else if (Number.isInteger(cfg.vaBits) && cfg.pageBytes >= Math.pow(2, cfg.vaBits)) e.push(`Con direcciones de ${cfg.vaBits} bits la página (${cfg.pageBytes} bytes) no puede ocupar todo el espacio virtual.`);
    if (!Number.isInteger(cfg.ppnBits) || cfg.ppnBits < 1 || cfg.ppnBits > 32) e.push('Los bits del PPN deben estar entre 1 y 32.');
    else if (!Number.isInteger(cfg.physPages) || cfg.physPages < 1 || cfg.physPages > Math.pow(2, cfg.ppnBits)) e.push(`Las páginas físicas disponibles deben estar entre 1 y ${Math.pow(2, cfg.ppnBits)} (2^${cfg.ppnBits}).`);
    if (!Number.isInteger(cfg.tlbSize) || cfg.tlbSize < 1 || cfg.tlbSize > 64) e.push('La TLB debe tener entre 1 y 64 entradas.');
    return e;
  }

  function geometry(cfg) {
    const offBits = log2i(cfg.pageBytes), vpnBits = cfg.vaBits - offBits;
    return {
      offBits, vpnBits, ppnBits: cfg.ppnBits, paBits: offBits + cfg.ppnBits,
      vaHex: Math.ceil(cfg.vaBits / 4), vpnHex: Math.ceil(vpnBits / 4), ppnHex: Math.ceil(cfg.ppnBits / 4), paHex: Math.ceil((offBits + cfg.ppnBits) / 4), offHex: Math.ceil(offBits / 4),
    };
  }

  /* ---------------------------------------------------------------- input parsers */
  /** Lines "VPN PPN LRU" (LRU 1 = most recent). "-" is an empty row. Without LRU numbers the order of the lines is used. */
  function parseTLB(text, cfg) {
    const g = geometry(cfg), errors = [];
    const entries = [];
    String(text).split(/\r?\n/).forEach((raw, ln) => {
      const t = tokens(raw);
      if (!t.length) return;
      if (NONE.test(t[0])) { entries.push({ v: 0, vpn: 0, ppn: 0, lru: 0 }); return; }
      const vpn = parseHex(t[0]), ppn = t[1] === undefined || NONE.test(t[1]) ? undefined : parseHex(t[1]);
      if (vpn === undefined || ppn === undefined) { errors.push(`TLB, línea ${ln + 1}: escribe "VPN PPN LRU" en hexadecimal, por ejemplo "0xA 0x3 2".`); return; }
      let lru = null;
      if (t[2] !== undefined) { lru = parseInt(t[2], 10); if (!(lru >= 1)) { errors.push(`TLB, línea ${ln + 1}: el número LRU debe ser 1 o mayor (1 = la entrada más reciente).`); return; } }
      if (vpn >= Math.pow(2, g.vpnBits)) { errors.push(`TLB, línea ${ln + 1}: el VPN ${H(vpn)} no cabe en ${g.vpnBits} bits.`); return; }
      if (ppn >= Math.pow(2, cfg.ppnBits)) { errors.push(`TLB, línea ${ln + 1}: el PPN ${H(ppn)} no cabe en ${cfg.ppnBits} bits.`); return; }
      entries.push({ v: 1, vpn, ppn, lru });
    });
    if (entries.length > cfg.tlbSize) errors.push(`La TLB tiene ${cfg.tlbSize} ${cfg.tlbSize === 1 ? 'entrada' : 'entradas'} y has escrito ${entries.length}.`);
    const valid = entries.filter((x) => x.v);
    if (new Set(valid.map((x) => x.vpn)).size !== valid.length) errors.push('Hay dos entradas de la TLB con el mismo VPN.');
    const given = valid.filter((x) => x.lru !== null);
    if (given.length && given.length !== valid.length) errors.push('Pon el número LRU en todas las entradas de la TLB o en ninguna.');
    if (!errors.length) {
      if (!given.length) valid.forEach((x, i) => { x.lru = i + 1; });
      else {
        const ranks = valid.map((x) => x.lru).sort((a, b) => a - b);
        if (new Set(ranks).size !== ranks.length) errors.push('Dos entradas de la TLB tienen el mismo número LRU.');
        else if (ranks[ranks.length - 1] > cfg.tlbSize) errors.push(`Los números LRU llegan hasta el tamaño de la TLB (${cfg.tlbSize}).`);
      }
    }
    while (entries.length < cfg.tlbSize) entries.push({ v: 0, vpn: 0, ppn: 0, lru: 0 });
    return { entries, errors };
  }

  /** Lines "VPN PPN V" or "VPN -" for a page that is not in memory. */
  function parsePTE(text, cfg) {
    const g = geometry(cfg), errors = [], rows = [];
    String(text).split(/\r?\n/).forEach((raw, ln) => {
      const t = tokens(raw);
      if (!t.length) return;
      const vpn = parseHex(t[0]);
      if (vpn === undefined) { errors.push(`PTE, línea ${ln + 1}: "${t[0]}" no es un VPN hexadecimal.`); return; }
      if (vpn >= Math.pow(2, g.vpnBits)) { errors.push(`PTE, línea ${ln + 1}: el VPN ${H(vpn)} no cabe en ${g.vpnBits} bits.`); return; }
      const hasPPN = t[1] !== undefined && !NONE.test(t[1]);
      const ppn = hasPPN ? parseHex(t[1]) : null;
      if (hasPPN && ppn === undefined) { errors.push(`PTE, línea ${ln + 1}: "${t[1]}" no es un PPN hexadecimal.`); return; }
      let v = hasPPN ? 1 : 0;
      if (t[2] !== undefined) { if (t[2] !== '0' && t[2] !== '1') { errors.push(`PTE, línea ${ln + 1}: V debe ser 0 o 1.`); return; } v = Number(t[2]); }
      if (v && ppn === null) { errors.push(`PTE, línea ${ln + 1}: una página válida (V = 1) necesita PPN.`); return; }
      if (ppn !== null && ppn >= Math.pow(2, cfg.ppnBits)) { errors.push(`PTE, línea ${ln + 1}: el PPN ${H(ppn)} no cabe en ${cfg.ppnBits} bits.`); return; }
      rows.push({ vpn, ppn: v ? ppn : null, v });
    });
    if (new Set(rows.map((r) => r.vpn)).size !== rows.length) errors.push('Hay dos filas de la PTE con el mismo VPN.');
    const used = rows.filter((r) => r.v).map((r) => r.ppn);
    if (new Set(used).size !== used.length) errors.push('Dos páginas virtuales válidas de la PTE apuntan a la misma página física.');
    return { rows, errors };
  }

  /** One virtual address per line; an optional second hexadecimal value is the VPN to evict if the page fault finds no free page. */
  function parseAccesses(text, cfg) {
    const errors = [], list = [];
    const max = Math.pow(2, cfg.vaBits);
    String(text).split(/\r?\n/).forEach((raw, ln) => {
      const t = tokens(raw);
      if (!t.length) return;
      const va = parseHex(t[0]);
      if (va === undefined) { errors.push(`Línea ${ln + 1}: "${t[0]}" no es una dirección hexadecimal.`); return; }
      if (va >= max) { errors.push(`Línea ${ln + 1}: la dirección ${H(va)} no cabe en ${cfg.vaBits} bits.`); return; }
      const victim = t[1] !== undefined ? parseHex(t[1]) : undefined;
      if (t[1] !== undefined && victim === undefined) { errors.push(`Línea ${ln + 1}: la página a expulsar debe ser un VPN hexadecimal.`); return; }
      list.push({ va, victim });
    });
    return { accesses: list, errors };
  }

  /* ---------------------------------------------------------------- translation */
  const snapshot = (tlb, changed) => tlb.map((e, i) => ({ ...e, changed: i === changed }));

  function hitUpdate(tlb, slot) {
    const r = tlb[slot].lru;
    tlb.forEach((e, i) => { if (i !== slot && e.v && e.lru < r) e.lru++; });
    tlb[slot].lru = 1;
  }

  function insert(tlb, vpn, ppn) {
    let slot = tlb.findIndex((e) => !e.v), replaced = null;
    if (slot >= 0) tlb.forEach((e) => { if (e.v) e.lru++; });
    else {
      let best = -1;
      tlb.forEach((e, i) => { if (e.lru > best) { best = e.lru; slot = i; } });
      replaced = { ...tlb[slot] };
      tlb.forEach((e, i) => { if (i !== slot && e.lru < replaced.lru) e.lru++; });
    }
    tlb[slot] = { v: 1, vpn, ppn, lru: 1 };
    return { slot, replaced };
  }

  /**
   * Runs the accesses. tlbInit: entries from parseTLB, pteInit: rows from parsePTE, accesses: from parseAccesses.
   */
  function translate(cfg, tlbInit, pteInit, accesses) {
    const g = geometry(cfg);
    const tlb = tlbInit.map((e) => ({ ...e }));
    const pte = new Map(pteInit.map((r) => [r.vpn, { ppn: r.ppn, v: r.v }]));
    const initial = new Map(pteInit.map((r) => [r.vpn, { ppn: r.ppn, v: r.v }]));
    const lastUse = new Map();
    tlbInit.forEach((e) => { if (e.v) lastUse.set(e.vpn, -e.lru); });
    const warnings = [];
    tlbInit.forEach((e) => {
      if (!e.v) return;
      const p = pte.get(e.vpn);
      if (!p || !p.v) warnings.push(`La entrada ${H(e.vpn)} de la TLB no tiene fila válida en la PTE. Se usa tal cual, pero un enunciado coherente tendría esa página en memoria.`);
      else if (p.ppn !== e.ppn) warnings.push(`El VPN ${H(e.vpn)} está en la TLB con PPN ${H(e.ppn)} y en la PTE con PPN ${H(p.ppn)}.`);
    });

    const rows = [], totals = { hitsTLB: 0, hitsPTE: 0, pfe: 0, accesses: accesses.length, evictions: 0 };
    const tlbStates = [snapshot(tlb, -1)];

    accesses.forEach((a, i) => {
      const n = i + 1;
      const vpn = Math.floor(a.va / cfg.pageBytes), offset = a.va % cfg.pageBytes;
      const row = { n, va: a.va, vpn, offset, kind: null, ppn: null, pa: null, updTLB: false, updPTE: false, tlbSlot: -1, replaced: null, evicted: null, pteBefore: null, pteAfter: null, notes: [] };
      const slot = tlb.findIndex((e) => e.v && e.vpn === vpn);
      if (slot >= 0) {
        row.kind = 'HIT_TLB'; row.ppn = tlb[slot].ppn; row.oldLru = tlb[slot].lru;
        hitUpdate(tlb, slot); row.tlbSlot = slot; totals.hitsTLB++;
      } else {
        const p = pte.get(vpn);
        if (p && p.v) {
          row.kind = 'HIT_PTE'; row.ppn = p.ppn; totals.hitsPTE++;
        } else {
          row.kind = 'PFE'; totals.pfe++; row.updPTE = true;
          row.pteBefore = p ? { ...p } : null;
          const used = new Set(Array.from(pte.values()).filter((x) => x.v).map((x) => x.ppn));
          let free = -1;
          for (let k = 0; k < cfg.physPages; k++) if (!used.has(k)) { free = k; break; }
          if (free >= 0) { row.ppn = free; row.assigned = 'free'; }
          else {
            // no free physical page: evict one
            const valid = Array.from(pte.entries()).filter(([, x]) => x.v);
            let victim;
            if (a.victim !== undefined) {
              const m = pte.get(a.victim);
              if (!m || !m.v) row.notes.push(`La página ${H(a.victim)} que has indicado para expulsar no está en memoria; se aplica LRU.`);
              else victim = a.victim;
            }
            if (victim === undefined) {
              const known = valid.filter(([v]) => lastUse.has(v));
              const pool = known.length ? known : valid;
              pool.sort((x, y) => (lastUse.has(x[0]) ? lastUse.get(x[0]) : -Infinity) - (lastUse.has(y[0]) ? lastUse.get(y[0]) : -Infinity) || x[1].ppn - y[1].ppn);
              victim = pool[0][0];
              row.assigned = 'lru';
            } else row.assigned = 'manual';
            const vp = pte.get(victim);
            row.evicted = { vpn: victim, ppn: vp.ppn };
            row.ppn = vp.ppn; totals.evictions++;
            pte.set(victim, { ppn: null, v: 0 });
            const ts = tlb.findIndex((e) => e.v && e.vpn === victim);
            if (ts >= 0) { tlb[ts] = { v: 0, vpn: 0, ppn: 0, lru: 0 }; row.evicted.fromTLB = true; }
          }
          pte.set(vpn, { ppn: row.ppn, v: 1 });
          row.pteAfter = { ppn: row.ppn, v: 1 };
        }
        const ins = insert(tlb, vpn, row.ppn);
        row.updTLB = true; row.tlbSlot = ins.slot; row.replaced = ins.replaced;
      }
      lastUse.set(vpn, n);
      row.pa = row.ppn * cfg.pageBytes + offset;
      row.tlb = snapshot(tlb, row.tlbSlot);
      tlbStates.push(row.tlb);
      rows.push(row);
    });

    // final PTE: every row given plus every row touched, sorted by VPN
    const vpns = Array.from(new Set([...initial.keys(), ...pte.keys()])).sort((x, y) => x - y);
    const pteFinal = vpns.map((v) => {
      const before = initial.get(v) || { ppn: null, v: 0 }, after = pte.get(v) || before;
      return { vpn: v, before, after, changed: before.v !== after.v || before.ppn !== after.ppn };
    });
    return { cfg, geo: g, rows, totals, tlbStates, tlbInit: snapshot(tlbInit.map((e) => ({ ...e })), -1), tlbFinal: tlbStates[tlbStates.length - 1], pteInit: pteInit.map((r) => ({ ...r })), pteFinal, warnings };
  }

  const KIND = { HIT_TLB: 'HIT TLB', HIT_PTE: 'HIT PTE', PFE: 'PFE' };

  /** Plain-text explanation of one access. */
  function explain(row, cfg) {
    const g = geometry(cfg);
    const va = H(row.va, g.vaHex), vpn = H(row.vpn), off = H(row.offset);
    let s = `La dirección ${va} es el VPN ${vpn} y el offset ${off}. `;
    if (row.kind === 'HIT_TLB') s += `El VPN ${vpn} está en la TLB (HIT TLB) con PPN ${H(row.ppn)}: no hace falta consultar la PTE. ${row.oldLru === 1 ? 'Ya era la entrada más reciente (LRU 1), así que la TLB no cambia.' : `Su LRU pasa de ${row.oldLru} a 1 y las entradas más recientes que ella envejecen una posición.`}`;
    else if (row.kind === 'HIT_PTE') s += `El VPN ${vpn} no está en la TLB (miss TLB); en la PTE es válido con PPN ${H(row.ppn)} (HIT PTE). Se carga en la TLB${row.replaced ? ` sustituyendo la entrada con LRU ${row.replaced.lru} (VPN ${H(row.replaced.vpn)})` : ' en una fila libre'} con LRU 1.`;
    else {
      s += `El VPN ${vpn} no está en la TLB y su fila de la PTE no es válida: fallo de página (PFE). `;
      if (row.assigned === 'free') s += `Se trae la página de disco a la primera página física libre, la ${H(row.ppn)}, y la PTE pasa a V = 1.`;
      else s += `No quedan páginas físicas libres: se expulsa la página ${H(row.evicted.vpn)} (PPN ${H(row.evicted.ppn)}${row.assigned === 'manual' ? ', la que indica el enunciado' : ', la menos recientemente usada'}) y su PPN pasa a la página ${vpn}.`;
      s += ` Después se carga en la TLB${row.replaced ? ` sustituyendo la entrada con LRU ${row.replaced.lru} (VPN ${H(row.replaced.vpn)})` : ' en una fila libre'}.`;
    }
    return s + ` Dirección física: PPN ${H(row.ppn)} y offset ${off} = ${H(row.pa, g.paHex)}.`;
  }

  /** Short comment of one access for the trace table. */
  function brief(row) {
    const rep = row.replaced ? `sustituye ${H(row.replaced.vpn)} (LRU ${row.replaced.lru})` : 'fila libre de la TLB';
    if (row.kind === 'HIT_TLB') return row.oldLru === 1 ? 'LRU 1: la TLB no cambia' : `LRU ${row.oldLru} → 1`;
    if (row.kind === 'HIT_PTE') return `miss TLB, PTE V = 1; ${rep}`;
    const page = row.assigned === 'free' ? `página física ${H(row.ppn)} libre` : `expulsa ${H(row.evicted.vpn)} (PPN ${H(row.evicted.ppn)})`;
    return `fallo de página: ${page}; ${rep}`;
  }

  /** PTE after the first p accesses, with the rows changed by access p marked. Rows: every one given plus every one touched. */
  function pteAt(res, p) {
    const map = new Map(res.pteInit.map((r) => [r.vpn, { ppn: r.v ? r.ppn : null, v: r.v }]));
    let changed = new Set();
    for (let i = 0; i < p; i++) {
      const r = res.rows[i];
      changed = new Set();
      if (r.updPTE) {
        if (r.evicted) { map.set(r.evicted.vpn, { ppn: null, v: 0 }); changed.add(r.evicted.vpn); }
        map.set(r.vpn, { ppn: r.ppn, v: 1 }); changed.add(r.vpn);
      }
    }
    return Array.from(map.entries()).sort((x, y) => x[0] - y[0]).map(([vpn, x]) => ({ vpn, ppn: x.ppn, v: x.v, changed: changed.has(vpn) }));
  }

  /* ---------------------------------------------------------------- sizing */
  /** Human size of a byte count (Number or BigInt) with binary prefixes. */
  const bigText = (bytes) => {
    const b = BigInt(bytes);
    const units = [['EB', 60], ['PB', 50], ['TB', 40], ['GB', 30], ['MB', 20], ['KB', 10]];
    for (const [u, sh] of units) {
      const m = 1n << BigInt(sh);
      if (b >= m) { const q = Number((b * 1000n + m / 2n) / m) / 1000; return `${+q.toFixed(3)} ${u}`; }
    }
    return `${b} B`;
  };
  const sizeText = bigText;

  /**
   * Sizes of a single-level scheme. o: { vaBits, pageBytes, paBits | ppnBits | ramBytes, extraBits }.
   * The PTE row has the PPN, the valid bit and the extra bits (permissions, dirty...). Large values are BigInt.
   */
  function dimension(o) {
    if (!Number.isInteger(o.vaBits) || o.vaBits < 8 || o.vaBits > 64) return { errors: ['Las direcciones virtuales deben tener entre 8 y 64 bits.'] };
    if (!isPow2(o.pageBytes)) return { errors: ['El tamaño de página debe ser una potencia de 2.'] };
    const offBits = log2i(o.pageBytes), vpnBits = o.vaBits - offBits;
    if (vpnBits < 1) return { errors: ['La página no puede ocupar todo el espacio virtual.'] };
    let paBits;
    if (o.paBits !== undefined) paBits = o.paBits;
    else if (o.ppnBits !== undefined) paBits = offBits + o.ppnBits;
    else if (o.ramBytes !== undefined) { if (!isPow2(o.ramBytes)) return { errors: ['La memoria física debe ser una potencia de 2.'] }; paBits = log2i(o.ramBytes); }
    else return { errors: ['Indica la memoria física, los bits de la dirección física o los bits del PPN.'] };
    if (!Number.isInteger(paBits) || paBits <= offBits || paBits > 64) return { errors: [`La dirección física debe tener más de ${offBits} bits (el offset) y como máximo 64.`] };
    const ppnBits = paBits - offBits, extra = o.extraBits || 0;
    const pteRowBits = ppnBits + 1 + extra;
    const pteRows = 1n << BigInt(vpnBits), pteBits = pteRows * BigInt(pteRowBits);
    const vmBytes = 1n << BigInt(o.vaBits), ramBytes = 1n << BigInt(paBits);
    const pteBytes = pteBits / 8n + (pteBits % 8n ? 1n : 0n);
    return {
      errors: [], vaBits: o.vaBits, paBits, offBits, vpnBits, ppnBits, extraBits: extra,
      vmBytes, ramBytes, virtualPages: pteRows, physicalPages: 1n << BigInt(ppnBits),
      pteRowBits, pteRows, pteBits, pteBytes, vmText: bigText(vmBytes), ramText: bigText(ramBytes), pteText: bigText(pteBytes),
    };
  }

  /** Multi-level page table: each level is a table that fills exactly one page. o: { vaBits, pageBytes, pteBytes }. */
  function multilevel(o) {
    if (!Number.isInteger(o.vaBits) || o.vaBits < 8 || o.vaBits > 64) return { errors: ['Las direcciones virtuales deben tener entre 8 y 64 bits.'] };
    if (!isPow2(o.pageBytes)) return { errors: ['El tamaño de página debe ser una potencia de 2.'] };
    if (!isPow2(o.pteBytes) || o.pteBytes > o.pageBytes) return { errors: ['El tamaño de una entrada de la PTE debe ser una potencia de 2 y no mayor que la página.'] };
    const offBits = log2i(o.pageBytes), vpnBits = o.vaBits - offBits;
    if (vpnBits < 1) return { errors: ['La página no puede ocupar todo el espacio virtual.'] };
    const perPage = o.pageBytes / o.pteBytes, bitsPerLevel = log2i(perPage);
    const levels = Math.ceil(vpnBits / bitsPerLevel);
    const base = Math.floor(vpnBits / levels), rem = vpnBits % levels;
    const split = Array.from({ length: levels }, (_, i) => base + (i < rem ? 1 : 0));
    return {
      errors: [], offBits, vpnBits, entriesPerPage: perPage, bitsPerLevel, levels, split,
      singleBytes: (1n << BigInt(vpnBits)) * BigInt(o.pteBytes), topBytes: (1n << BigInt(split[0])) * BigInt(o.pteBytes), accessesOnTLBMiss: levels + 1,
    };
  }

  /* ---------------------------------------------------------------- replacement algorithms */
  /** Replays a reference string on a set of slots. algo: 'FIFO' | 'LRU' | 'OPT'. */
  function replacement(seq, size, algo) {
    const slots = Array(size).fill(null), arrived = Array(size).fill(0), used = Array(size).fill(0);
    const steps = [];
    let hits = 0, misses = 0;
    seq.forEach((page, i) => {
      let slot = slots.indexOf(page), victim = null;
      const hit = slot >= 0;
      if (hit) { hits++; used[slot] = i + 1; }
      else {
        misses++;
        slot = slots.indexOf(null);
        if (slot < 0) {
          if (algo === 'FIFO') slot = arrived.indexOf(Math.min(...arrived));
          else if (algo === 'LRU') slot = used.indexOf(Math.min(...used));
          else {
            let far = -1;
            slots.forEach((p, k) => {
              let next = seq.indexOf(p, i + 1);
              if (next < 0) next = Infinity;
              if (next > far) { far = next; slot = k; }
            });
          }
          victim = slots[slot];
        }
        slots[slot] = page; arrived[slot] = i + 1; used[slot] = i + 1;
      }
      steps.push({ n: i + 1, page, hit, slot, victim, slots: slots.slice() });
    });
    return { algo, size, steps, hits, misses };
  }

  /** Reference string "1 2 3 4 2 1" (decimal or hexadecimal with 0x). */
  function parseSequence(text) {
    const t = String(text).replace(/(#|\/\/).*$/gm, ' ').trim().split(/[\s,;]+/).filter(Boolean);
    const out = [], errors = [];
    t.forEach((x) => {
      const v = /^0x/i.test(x) ? parseInt(x, 16) : /^\d+$/.test(x) ? parseInt(x, 10) : NaN;
      if (Number.isNaN(v)) errors.push(`"${x}" no es un número de página.`); else out.push(v);
    });
    return { seq: out, errors };
  }

  return { validate, geometry, parseTLB, parsePTE, parseAccesses, translate, explain, brief, pteAt, dimension, multilevel, replacement, parseSequence, H, hexs, sizeText, bigText, KIND };
})();
if (typeof module !== 'undefined') module.exports = VMModel;
