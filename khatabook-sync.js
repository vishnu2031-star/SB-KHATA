```javascript
/* ============================================================================
 * SB KHATA — Automatic Khatabook PDF Sync (khatabook-sync.js v6)
 * Matched 100% to SB KHATA's exact schema:
 *   - firm.parties[] with role: 'CUSTOMER' | 'SUPPLIER'
 *   - party.transactions[] with type: 'GAVE' | 'GOT', mode: 'CASH' | 'UPI',
 *     utr: '', date: ISO string
 * ============================================================================ */
(function () {
  'use strict';

  const STORAGE_KEY = 'sb_khata_firms_v2';
  const UNDO_KEY = 'sb_khata_pre_pdf_sync_backup';
  const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  function ensurePdfJs() {
    if (!window.pdfjsLib) {
      throw new Error('PDF reader library did not load. Check your internet connection and reload.');
    }
    if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
    }
    return window.pdfjsLib;
  }

  // Auto-repair any lowercase role/type saved by earlier versions
  function repairLegacyCase() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (!data || !Array.isArray(data.firms)) return;
      let changed = false;
      for (const firm of data.firms) {
        if (!Array.isArray(firm.parties)) continue;
        for (const p of firm.parties) {
          if (p.role === 'customer' || p.role === 'supplier') {
            p.role = p.role.toUpperCase();
            changed = true;
          } else if (!p.role && (p.type === 'customer' || p.type === 'supplier')) {
            p.role = p.type.toUpperCase();
            changed = true;
          }
          if (typeof p.upiId !== 'string') {
            p.upiId = '';
            changed = true;
          }
          if (Array.isArray(p.transactions)) {
            for (const t of p.transactions) {
              if (t.type === 'gave' || t.type === 'got') {
                t.type = t.type.toUpperCase();
                changed = true;
              }
              if (t.mode === 'cash' || t.mode === 'upi') {
                t.mode = t.mode.toUpperCase();
                changed = true;
              }
              if (typeof t.utr !== 'string') {
                t.utr = '';
                changed = true;
              }
            }
          }
        }
      }
      if (changed) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
        location.reload();
      }
    } catch (_) {}
  }

  // --------------------------------------------------------------------------
  // 1. Strict Date, Amount, Phone & Party Name Parsers
  // --------------------------------------------------------------------------
  const MONTHS = {
    jan: 1, january: 1,
    feb: 2, february: 2,
    mar: 3, march: 3,
    apr: 4, april: 4,
    may: 5,
    jun: 6, june: 6,
    jul: 7, july: 7,
    aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    oct: 10, october: 10,
    nov: 11, november: 11,
    dec: 12, december: 12,
  };

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function normalizeYear(y) {
    const num = parseInt(y, 10);
    if (num < 100) {
      if (num >= 18 && num <= 35) return 2000 + num;
      return null;
    }
    if (num >= 2015 && num <= 2035) return num;
    return null;
  }

  function parseDateStr(str, defaultYear) {
    if (!str) return null;
    const s = str.replace(/\s+/g, ' ').trim();
    const fallbackYr = defaultYear || new Date().getFullYear();

    let m = s.match(/\b(\d{1,2})[\s\-\/]+([A-Za-z]{3,9}),?[\s\-\/]+(20\d{2})\b/);
    if (m) {
      const d = parseInt(m[1], 10);
      const mo = MONTHS[m[2].toLowerCase()];
      const y = normalizeYear(m[3]);
      if (mo && y && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
    }

    m = s.match(/\b(\d{1,2})[\s\-\/]+([A-Za-z]{3,9}),?[\s\-\/]+(\d{2})(?![,\d])\b/);
    if (m) {
      const d = parseInt(m[1], 10);
      const mo = MONTHS[m[2].toLowerCase()];
      const y = normalizeYear(m[3]);
      if (mo && y && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
    }

    m = s.match(/\b([A-Za-z]{3,9})[\s\-]+(\d{1,2}),?[\s\-]+(20\d{2})\b/);
    if (m) {
      const mo = MONTHS[m[1].toLowerCase()];
      const d = parseInt(m[2], 10);
      const y = normalizeYear(m[3]);
      if (mo && y && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
    }

    m = s.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/);
    if (m) {
      const d = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10);
      const y = normalizeYear(m[3]);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y) {
        return `${y}-${pad2(mo)}-${pad2(d)}`;
      }
    }

    m = s.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
    if (m) {
      const y = normalizeYear(m[1]);
      const mo = parseInt(m[2], 10);
      const d = parseInt(m[3], 10);
      if (y && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${y}-${pad2(mo)}-${pad2(d)}`;
      }
    }

    m = s.match(/\b(\d{1,2})[\s\-]+([A-Za-z]{3,9})\b/);
    if (m) {
      const d = parseInt(m[1], 10);
      const mo = MONTHS[m[2].toLowerCase()];
      if (mo && d >= 1 && d <= 31) {
        return `${fallbackYr}-${pad2(mo)}-${pad2(d)}`;
      }
    }

    return null;
  }

  function parseAmount(str) {
    if (!str) return null;
    const cleaned = str
      .replace(/₹|Rs\.?|INR/gi, '')
      .replace(/\b(Dr|Cr|Gave|Got|You Gave|You Got)\b/gi, '')
      .replace(/[,\s]/g, '')
      .replace(/^[+-]/, '')
      .trim();
    if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
    const val = parseFloat(cleaned);
    if (!isFinite(val) || val <= 0 || val > 1e10) return null;
    return Math.round(val * 100) / 100;
  }

  function extractPhone(text) {
    if (!text) return '';
    const m = text.match(/(?:\+91[\s\-]?)?([6-9]\d{9})\b/);
    return m ? m[1] : '';
  }

  function cleanPartyName(name) {
    const cleaned = (name || '')
      .replace(/(?:\+91[\s\-]?)?[6-9]\d{9}/g, '')
      .replace(/^(customer|party|supplier|name|statement of|account statement)\s*[:\-]?\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (/^(khata|khatabook|statement|report|ledger|account|transactions|daybook|summary|pdf)$/i.test(cleaned)) {
      return '';
    }
    return cleaned;
  }

  function detectPartyRole(text, fileName) {
    const combined = ((text || '') + ' ' + (fileName || '')).toLowerCase();
    if (/\b(supplier|suppliers|vendor|purchase|wholesaler|distributor)\b/.test(combined)) {
      return 'SUPPLIER';
    }
    return 'CUSTOMER';
  }

  function detectReportYear(rows) {
    for (const r of rows.slice(0, 20)) {
      const m4 = r.text.match(/\b(202\d|203\d)\b/);
      if (m4) return parseInt(m4[1], 10);
      const m2 = r.text.match(/\b\d{1,2}[\/\-]\d{1,2}[\/\-](2\d|3\d)\b/);
      if (m2) return 2000 + parseInt(m2[1], 10);
    }
    return new Date().getFullYear();
  }

  function todayIso() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  // --------------------------------------------------------------------------
  // 2. PDF.js Visual Row Extractor
  // --------------------------------------------------------------------------
  async function extractPdfRows(arrayBuffer) {
    const pdfjsLib = ensurePdfJs();
    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const allPages = [];

    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale: 1.0 });
      const textContent = await page.getTextContent();
      const rawItems = textContent.items
        .map((item) => ({
          str: (item.str || '').trim(),
          x: Math.round(item.transform[4] * 10) / 10,
          y: Math.round(item.transform[5] * 10) / 10,
          w: item.width || 0,
        }))
        .filter((it) => it.str.length > 0);

      rawItems.sort((a, b) => b.y - a.y || a.x - b.x);
      const rows = [];
      for (const item of rawItems) {
        let row = rows.find((r) => Math.abs(r.y - item.y) <= 4.5);
        if (!row) {
          row = { y: item.y, page: p, pageWidth: viewport.width || 595, items: [] };
          rows.push(row);
        }
        row.items.push(item);
      }
      for (const row of rows) {
        row.items.sort((a, b) => a.x - b.x);
        row.text = row.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
      }
      allPages.push({ page: p, width: viewport.width || 595, rows });
    }

    return allPages;
  }

  // --------------------------------------------------------------------------
  // 3. Smart Khatabook PDF Parser
  // --------------------------------------------------------------------------
  function isIgnoredRow(text) {
    const t = (text || '').toLowerCase();
    if (!t) return true;
    return (
      /^(total|grand total|net balance|closing balance|report generated|powered by|page \d+|generated on|khatabook|download khatabook|this is a computer)/.test(t) ||
      /\b(total debit|total credit|total you gave|total you got|net balance)\b/.test(t) ||
      /^[\-\_=]+$/.test(t)
    );
  }

  function detectColumnsFromHeader(rows) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const lower = row.text.toLowerCase();
      const hasAmountHeader =
        /(debit|credit|you gave|you got|\bgave\b|\bgot\b|paid|received)/.test(lower);
      const hasDateOrName = /(date|name|customer|party|supplier|particular|detail)/.test(lower);

      if (hasAmountHeader && hasDateOrName) {
        const cols = {};
        for (const it of row.items) {
          const s = it.str.toLowerCase();
          const cx = it.x + it.w / 2;
          if (!cols.date && /\bdate\b/.test(s)) cols.date = cx;
          else if (!cols.party && /(customer|party|supplier|name)/.test(s) && !/business/.test(s)) cols.party = cx;
          else if (!cols.details && /(detail|note|remark|description|particular|entry)/.test(s)) cols.details = cx;
          else if (!cols.gave && /(gave|debit|paid|\bdr\b|\bout\b)/.test(s)) cols.gave = cx;
          else if (!cols.got && /(got|credit|received|\bcr\b|\bin\b)/.test(s)) cols.got = cx;
          else if (!cols.balance && /(balance|\bbal\b|net)/.test(s)) cols.balance = cx;
        }
        if (!cols.gave || !cols.got) {
          for (let j = 0; j < row.items.length; j++) {
            const pair = (row.items[j].str + ' ' + (row.items[j + 1]?.str || '')).toLowerCase();
            const cx = row.items[j].x + (row.items[j].w || 0) / 2;
            if (!cols.gave && /(you gave|debit|gave)/.test(pair)) cols.gave = cx;
            if (!cols.got && /(you got|credit|got)/.test(pair)) cols.got = cx;
          }
        }
        if (cols.gave !== undefined || cols.got !== undefined) {
          return { headerRowIndex: i, cols };
        }
      }
    }
    return null;
  }

  function nearestColumn(x, cols) {
    let bestKey = null;
    let bestDist = Infinity;
    for (const [k, cx] of Object.entries(cols)) {
      const dist = Math.abs(x - cx);
      if (dist < bestDist) {
        bestDist = dist;
        bestKey = k;
      }
    }
    return bestKey;
  }

  function guessHeaderPartyInfo(firstPageRows, headerIdx, fileName) {
    let partyName = '';
    let phone = '';
    const topRows = firstPageRows.slice(0, headerIdx > 0 ? headerIdx : 12);
    const headerBlob = topRows.map((r) => r.text).join(' ');
    const role = detectPartyRole(headerBlob, fileName);

    for (const row of topRows) {
      const t = row.text;
      let m = t.match(/(?:customer|party|supplier)\s*name\s*[:\-]\s*(.+)/i);
      if (m && !partyName) partyName = cleanPartyName(m[1]);

      m = t.match(/(?:account\s+statement|statement|ledger|khata)\s+(?:of|for)\s+(.+)/i);
      if (m && !partyName) partyName = cleanPartyName(m[1]);

      if (!phone) {
        const p = extractPhone(t);
        if (p) phone = p;
      }
    }

    if (!partyName && fileName) {
      const base = fileName
        .replace(/\.pdf$/i, '')
        .replace(/khatabook|khata|statement|report|ledger|account|transactions|daybook|customer|supplier/gi, '')
        .replace(/[_\-]+/g, ' ')
        .replace(/\d{2,8}/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (base.length >= 2) partyName = base;
    }

    return { partyName: partyName || 'Imported Party', phone, role };
  }

  function parseKhatabookPages(pages, fileName) {
    const allRows = pages.flatMap((p) => p.rows);
    const reportYear = detectReportYear(allRows);
    const detected = detectColumnsFromHeader(allRows);
    const cols = detected ? detected.cols : null;
    const startIdx = detected ? detected.headerRowIndex + 1 : 0;

    const headerInfo = guessHeaderPartyInfo(pages[0]?.rows || [], detected ? detected.headerRowIndex : 10, fileName);
    const hasPartyCol = !!(cols && cols.party !== undefined);
    const hasDateCol = !!(cols && cols.date !== undefined);

    let mode = 'single_party';
    if (hasPartyCol && hasDateCol) mode = 'all_transactions';
    else if (hasPartyCol && !hasDateCol) mode = 'party_summary';

    const records = [];
    let lastRecord = null;
    let activePartyName = headerInfo.partyName;

    for (let i = startIdx; i < allRows.length; i++) {
      const row = allRows[i];
      if (isIgnoredRow(row.text)) continue;
      if (/(you gave|debit).*(you got|credit)/i.test(row.text)) continue;

      if (cols) {
        const buckets = { date: [], party: [], details: [], gave: [], got: [], balance: [] };
        for (const it of row.items) {
          const cx = it.x + it.w / 2;
          const colKey = nearestColumn(cx, cols);
          if (colKey && buckets[colKey]) buckets[colKey].push(it.str);
        }

        const dateText = buckets.date.join(' ').trim();
        const partyText = cleanPartyName(buckets.party.join(' ').trim());
        const detailText = buckets.details.join(' ').trim();
        const gaveAmt = parseAmount(buckets.gave.join(' '));
        const gotAmt = parseAmount(buckets.got.join(' '));
        const balText = buckets.balance.join(' ');
        const balAmt = parseAmount(balText);

        const parsedDate = parseDateStr(dateText, reportYear);
        const rowRole = /\bsupplier\b/i.test(row.text)
          ? 'SUPPLIER'
          : /\bcustomer\b/i.test(row.text)
          ? 'CUSTOMER'
          : headerInfo.role;

        if (partyText) activePartyName = partyText;

        if (mode === 'party_summary') {
          if (partyText && (gaveAmt || gotAmt || balAmt)) {
            const phoneInRow = extractPhone(row.text);
            if (gaveAmt) {
              records.push({
                partyName: partyText,
                phone: phoneInRow,
                role: rowRole,
                date: todayIso(),
                type: 'GAVE',
                amount: gaveAmt,
                note: 'Khatabook PDF Summary (You Gave)',
                selected: true,
              });
            }
            if (gotAmt) {
              records.push({
                partyName: partyText,
                phone: phoneInRow,
                role: rowRole,
                date: todayIso(),
                type: 'GOT',
                amount: gotAmt,
                note: 'Khatabook PDF Summary (You Got)',
                selected: true,
              });
            }
            if (!gaveAmt && !gotAmt && balAmt) {
              const isGot = /\b(cr|got|advance|give)\b/i.test(balText);
              records.push({
                partyName: partyText,
                phone: phoneInRow,
                role: rowRole,
                date: todayIso(),
                type: isGot ? 'GOT' : 'GAVE',
                amount: balAmt,
                note: 'Opening Balance (Khatabook PDF)',
                selected: true,
              });
            }
          }
          continue;
        }

        if (parsedDate && (gaveAmt || gotAmt)) {
          const pName = mode === 'all_transactions' ? (partyText || activePartyName) : headerInfo.partyName;
          const pPhone = mode === 'all_transactions' ? extractPhone(row.text) : headerInfo.phone;
          const rec = {
            partyName: pName,
            phone: pPhone,
            role: rowRole,
            date: parsedDate,
            type: gaveAmt ? 'GAVE' : 'GOT',
            amount: gaveAmt || gotAmt,
            note: detailText || 'Khatabook PDF Import',
            selected: true,
          };
          records.push(rec);
          lastRecord = rec;
        } else if (!parsedDate && !gaveAmt && !gotAmt && lastRecord && detailText && detailText.length < 150) {
          if (!/^\d{1,2}:\d{2}\s*(am|pm)?$/i.test(detailText)) {
            lastRecord.note =
              lastRecord.note === 'Khatabook PDF Import'
                ? detailText
                : `${lastRecord.note} ${detailText}`.trim();
          }
        }
      } else {
        const leftText = row.items.filter((it) => it.x < row.pageWidth * 0.35).map((it) => it.str).join(' ');
        const parsedDate = parseDateStr(leftText, reportYear);
        if (!parsedDate) continue;

        const rightAmounts = [];
        for (const it of row.items) {
          if (it.x >= row.pageWidth * 0.45) {
            const amt = parseAmount(it.str);
            if (amt) rightAmounts.push({ amt, x: it.x });
          }
        }
        if (rightAmounts.length === 0) continue;

        const lowerRow = row.text.toLowerCase();
        const isGot = /\b(got|credit|cr|received|payment received|upi received)\b/.test(lowerRow);
        const noteText = row.items
          .filter((it) => it.x >= row.pageWidth * 0.18 && it.x < row.pageWidth * 0.55)
          .map((it) => it.str)
          .join(' ')
          .trim();

        records.push({
          partyName: headerInfo.partyName,
          phone: headerInfo.phone,
          role: headerInfo.role,
          date: parsedDate,
          type: isGot ? 'GOT' : 'GAVE',
          amount: rightAmounts[0].amt,
          note: noteText || 'Khatabook PDF Import',
          selected: true,
        });
      }
    }

    return { mode, headerInfo, records };
  }

  function parsePastedText(text, fallbackPartyName, fallbackRole) {
    const lines = (text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const records = [];
    for (const line of lines) {
      if (isIgnoredRow(line)) continue;
      const d = parseDateStr(line);
      const nums = (line.match(/(?:₹|Rs\.?\s*)?\d[\d,]*(?:\.\d{1,2})?/g) || [])
        .map(parseAmount)
        .filter(Boolean);
      if (!d || nums.length === 0) continue;
      const isGot = /\b(got|credit|cr|received|in)\b/i.test(line);
      const note = line
        .replace(/\b\d{1,2}[\s\-\/]+(?:[A-Za-z]{3,9}|\d{1,2}),?[\s\-\/]+\d{2,4}\b/, '')
        .replace(/(?:₹|Rs\.?\s*)?\d[\d,]*(?:\.\d{1,2})?/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      records.push({
        partyName: fallbackPartyName || 'Imported Party',
        phone: '',
        role: fallbackRole || 'CUSTOMER',
        date: d,
        type: isGot ? 'GOT' : 'GAVE',
        amount: nums[nums.length - 1],
        note: note || 'Khatabook Import',
        selected: true,
      });
    }
    return records;
  }

  // --------------------------------------------------------------------------
  // 4. Sync Engine (100% matched to SB KHATA index.html)
  // --------------------------------------------------------------------------
  function loadAppState() {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function makeDuplicateKey(partyName, dateYmd, amount, type) {
    return `${(partyName || '').trim().toLowerCase()}|${(dateYmd || '').slice(0, 10)}|${Number(amount).toFixed(2)}|${(type || '').toUpperCase()}`;
  }

  function getExistingDuplicateSet(state) {
    const set = new Set();
    if (!state || !Array.isArray(state.firms)) return set;
    const firm = state.firms.find((f) => f.id === state.activeFirmId) || state.firms[0];
    if (!firm || !Array.isArray(firm.parties)) return set;

    for (const p of firm.parties) {
      for (const t of p.transactions || []) {
        set.add(makeDuplicateKey(p.name, t.date, t.amount, t.type));
      }
    }
    return set;
  }

  function syncRecordsToStorage(records, overrideRole) {
    const rawStr = localStorage.getItem(STORAGE_KEY);
    const state = loadAppState();
    if (!state || !Array.isArray(state.firms) || state.firms.length === 0) {
      throw new Error('Please log in to SB KHATA first before syncing.');
    }

    if (rawStr) localStorage.setItem(UNDO_KEY, rawStr);

    const firm = state.firms.find((f) => f.id === state.activeFirmId) || state.firms[0];
    if (!Array.isArray(firm.parties)) firm.parties = [];

    const dupSet = getExistingDuplicateSet(state);
    let addedCustomers = 0;
    let addedSuppliers = 0;
    let addedEntries = 0;
    let skippedDuplicates = 0;

    for (const rec of records) {
      if (!rec.selected || !rec.amount || rec.amount <= 0) continue;
      const pName = (rec.partyName || 'Imported Party').trim();
      const role =
        overrideRole && overrideRole !== 'AUTO'
          ? overrideRole.toUpperCase()
          : (rec.role || 'CUSTOMER').toUpperCase();
      const txType = (rec.type || 'GAVE').toUpperCase() === 'GOT' ? 'GOT' : 'GAVE';
      const dupKey = makeDuplicateKey(pName, rec.date, rec.amount, txType);

      if (dupSet.has(dupKey)) {
        skippedDuplicates++;
        continue;
      }

      let party = firm.parties.find((p) => {
        if ((p.role || 'CUSTOMER').toUpperCase() !== role) return false;
        if (rec.phone && p.phone && p.phone.replace(/\D/g, '').endsWith(rec.phone)) return true;
        return (p.name || '').trim().toLowerCase() === pName.toLowerCase();
      });

      if (!party) {
        party = {
          id: 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
          role: role,
          name: pName,
          phone: rec.phone || '',
          upiId: '',
          transactions: [],
        };
        firm.parties.unshift(party);
        if (role === 'SUPPLIER') addedSuppliers++;
        else addedCustomers++;
      }

      if (!Array.isArray(party.transactions)) party.transactions = [];
      const noteStr = rec.note || 'Khatabook PDF Import';
      const isUpi = /\b(upi|bhim|gpay|phonepe|paytm|qr)\b/i.test(noteStr);

      party.transactions.unshift({
        id: 't_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        type: txType,
        amount: Number(rec.amount),
        note: noteStr,
        mode: isUpi ? 'UPI' : 'CASH',
        utr: '',
        date: new Date(`${rec.date}T12:00:00`).toISOString(),
      });

      dupSet.add(dupKey);
      addedEntries++;
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return { addedCustomers, addedSuppliers, addedEntries, skippedDuplicates };
  }

  function undoLastSync() {
    const snap = localStorage.getItem(UNDO_KEY);
    if (!snap) return false;
    localStorage.setItem(STORAGE_KEY, snap);
    localStorage.removeItem(UNDO_KEY);
    return true;
  }

  // --------------------------------------------------------------------------
  // 5. Floating Button & Auto-Sync Modal
  // --------------------------------------------------------------------------
  let parsedState = { records: [], dupSet: new Set() };

  function formatINR(n) {
    return '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }

  function injectUI() {
    repairLegacyCase();
    if (document.getElementById('kbPdfSyncBtn')) return;

    const style = document.createElement('style');
    style.textContent = `
      #kbPdfSyncBtn {
        position: fixed;
        left: 14px;
        bottom: 74px;
        z-index: 60;
        display: flex;
        align-items: center;
        gap: 6px;
        background: #9b1c1c;
        color: #fff;
        border: 2px solid #f5d061;
        border-radius: 9999px;
        padding: 9px 14px;
        font-size: 12px;
        font-weight: 700;
        box-shadow: 0 6px 18px rgba(0,0,0,0.22);
        cursor: pointer;
      }
      #kbPdfSyncBtn:active { transform: scale(0.96); }
      #kbPdfModal {
        position: fixed;
        inset: 0;
        z-index: 90;
        background: rgba(15,23,42,0.65);
        display: none;
        align-items: flex-end;
        justify-content: center;
      }
      #kbPdfModal.open { display: flex; }
      #kbPdfCard {
        width: 100%;
        max-width: 448px;
        max-height: 92vh;
        background: #fff;
        border-radius: 20px 20px 0 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        font-family: system-ui, -apple-system, sans-serif;
        color: #0f172a;
      }
    `;
    document.head.appendChild(style);

    const btn = document.createElement('button');
    btn.id = 'kbPdfSyncBtn';
    btn.type = 'button';
    btn.innerHTML = '<span>📄</span><span>Auto-Sync PDF</span>';
    btn.onclick = openModal;
    document.body.appendChild(btn);

    const modal = document.createElement('div');
    modal.id = 'kbPdfModal';
    modal.innerHTML = `
      <div id="kbPdfCard">
        <div style="padding:14px 16px;background:#0b4ea2;color:#fff;display:flex;align-items:center;justify-content:space-between;">
          <div>
            <div style="font-size:15px;font-weight:800;">Auto-Sync Khatabook PDF</div>
            <div style="font-size:11px;opacity:0.88;">Automatically adds parties & past entries from 1 or more PDFs</div>
          </div>
          <button id="kbPdfClose" type="button" style="background:rgba(255,255,255,0.2);color:#fff;border:none;border-radius:999px;width:30px;height:30px;font-size:16px;font-weight:700;cursor:pointer;">✕</button>
        </div>

        <div style="padding:12px 16px;overflow-y:auto;flex:1;">
          <div style="display:flex;gap:8px;margin-bottom:10px;">
            <label for="kbPdfFileInput" style="flex:1;text-align:center;background:#eff6ff;border:2px dashed #0b4ea2;color:#0b4ea2;padding:14px 10px;border-radius:12px;font-size:13px;font-weight:800;cursor:pointer;">
              📂 Select Khatabook PDF(s) to Auto-Sync
            </label>
            <input id="kbPdfFileInput" type="file" accept="application/pdf,.pdf" multiple style="display:none;" />
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;background:#f8fafc;padding:8px 10px;border-radius:10px;font-size:12px;">
            <label style="display:flex;align-items:center;gap:6px;font-weight:700;cursor:pointer;">
              <input id="kbAutoModeChk" type="checkbox" checked />
              Auto-record immediately
            </label>
            <select id="kbPdfRole" style="border:1px solid #cbd5e1;border-radius:8px;padding:4px 6px;font-size:11px;font-weight:700;background:#fff;">
              <option value="AUTO">Auto (Customer/Supplier)</option>
              <option value="CUSTOMER">Force Customer</option>
              <option value="SUPPLIER">Force Supplier</option>
            </select>
          </div>

          <div id="kbPdfUndoWrap" style="display:none;margin-bottom:10px;">
            <button id="kbPdfUndoBtn" type="button" style="width:100%;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;border-radius:10px;padding:8px;font-size:12px;font-weight:700;cursor:pointer;">
              ↩️ Undo Last PDF Sync
            </button>
          </div>

          <div id="kbPdfStatus" style="font-size:12px;color:#475569;margin-bottom:10px;"></div>

          <div id="kbPdfReview" style="display:none;">
            <div id="kbPdfTotals" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-bottom:10px;text-align:center;"></div>
            <div id="kbPdfRows" style="border:1px solid #e2e8f0;border-radius:12px;max-height:220px;overflow-y:auto;"></div>
          </div>

          <details style="margin-top:10px;font-size:12px;color:#64748b;">
            <summary style="cursor:pointer;font-weight:600;">Scanned PDF? Paste text lines instead</summary>
            <input id="kbPasteParty" type="text" placeholder="Party Name" style="width:100%;margin-top:6px;border:1px solid #cbd5e1;border-radius:8px;padding:7px;font-size:12px;" />
            <textarea id="kbPasteText" rows="3" placeholder="Paste lines like: 10 Dec 2024 Bill #12 1500 Gave" style="width:100%;margin-top:6px;border:1px solid #cbd5e1;border-radius:8px;padding:7px;font-size:12px;"></textarea>
            <button id="kbParsePasteBtn" type="button" style="margin-top:6px;background:#0b4ea2;color:#fff;border:none;border-radius:8px;padding:7px 12px;font-size:12px;font-weight:700;cursor:pointer;">Auto-Sync Pasted Lines</button>
          </details>
        </div>

        <div id="kbPdfFooter" style="display:none;padding:12px 16px;border-top:1px solid #e2e8f0;background:#f8fafc;">
          <button id="kbConfirmSyncBtn" type="button" style="width:100%;background:#16a34a;color:#fff;border:none;border-radius:12px;padding:12px;font-size:14px;font-weight:800;cursor:pointer;">
            ✅ Sync Selected Records to SB KHATA
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    document.getElementById('kbPdfClose').onclick = closeModal;
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    document.getElementById('kbPdfFileInput').addEventListener('change', handleFilesSelect);

    document.getElementById('kbParsePasteBtn').onclick = () => {
      const txt = document.getElementById('kbPasteText').value;
      const pName = document.getElementById('kbPasteParty').value.trim() || 'Imported Party';
      const roleVal = document.getElementById('kbPdfRole').value;
      const recs = parsePastedText(txt, pName, roleVal === 'SUPPLIER' ? 'SUPPLIER' : 'CUSTOMER');
      if (recs.length === 0) {
        setStatus('No dated entries found in pasted text.', true);
        return;
      }
      const res = syncRecordsToStorage(recs, roleVal);
      alert(
        `Auto-Sync Complete!\n• Customers added: ${res.addedCustomers}\n• Suppliers added: ${res.addedSuppliers}\n• Entries recorded: ${res.addedEntries}\n• Duplicates skipped: ${res.skippedDuplicates}`
      );
      location.reload();
    };

    document.getElementById('kbConfirmSyncBtn').onclick = () => {
      try {
        const role = document.getElementById('kbPdfRole').value;
        const res = syncRecordsToStorage(parsedState.records, role);
        alert(
          `Sync Complete!\n• Customers added: ${res.addedCustomers}\n• Suppliers added: ${res.addedSuppliers}\n• Entries recorded: ${res.addedEntries}\n• Duplicates skipped: ${res.skippedDuplicates}`
        );
        location.reload();
      } catch (err) {
        setStatus(err.message || 'Sync failed.', true);
      }
    };

    document.getElementById('kbPdfUndoBtn').onclick = () => {
      if (confirm('Restore your ledger to the exact state before the last PDF sync?')) {
        if (undoLastSync()) location.reload();
      }
    };
  }

  function openModal() {
    document.getElementById('kbPdfModal').classList.add('open');
    document.getElementById('kbPdfUndoWrap').style.display = localStorage.getItem(UNDO_KEY) ? 'block' : 'none';
  }

  function closeModal() {
    document.getElementById('kbPdfModal').classList.remove('open');
  }

  function setStatus(msg, isErr) {
    const el = document.getElementById('kbPdfStatus');
    el.textContent = msg;
    el.style.color = isErr ? '#dc2626' : '#0f766e';
  }

  async function handleFilesSelect(e) {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    setStatus(`Reading ${files.length} PDF file(s)...`, false);
    document.getElementById('kbPdfReview').style.display = 'none';
    document.getElementById('kbPdfFooter').style.display = 'none';

    try {
      const allRecords = [];
      for (const file of files) {
        const buf = await file.arrayBuffer();
        const pages = await extractPdfRows(buf);
        const parsed = parseKhatabookPages(pages, file.name);
        allRecords.push(...parsed.records);
      }

      if (allRecords.length === 0) {
        setStatus(
          'Could not detect transaction rows in the PDF. If it is a scanned image PDF, use "Paste text lines" below.',
          true
        );
        return;
      }

      const autoImmediate = document.getElementById('kbAutoModeChk').checked;
      const roleOverride = document.getElementById('kbPdfRole').value;

      if (autoImmediate) {
        const res = syncRecordsToStorage(allRecords, roleOverride);
        alert(
          `Auto-Sync Complete!\n• Customers added: ${res.addedCustomers}\n• Suppliers added: ${res.addedSuppliers}\n• Entries recorded: ${res.addedEntries}\n• Duplicates skipped: ${res.skippedDuplicates}`
        );
        location.reload();
        return;
      }

      const state = loadAppState();
      parsedState = { records: allRecords, dupSet: getExistingDuplicateSet(state) };
      setStatus(`Found ${allRecords.length} record(s) from ${files.length} PDF(s).`, false);
      renderPreview();
    } catch (err) {
      setStatus('Error reading PDF: ' + (err.message || err), true);
    } finally {
      e.target.value = '';
    }
  }

  function renderPreview() {
    const review = document.getElementById('kbPdfReview');
    const footer = document.getElementById('kbPdfFooter');
    const totals = document.getElementById('kbPdfTotals');
    const rowsEl = document.getElementById('kbPdfRows');

    review.style.display = 'block';
    footer.style.display = 'block';

    let gaveSum = 0;
    let gotSum = 0;
    let newCount = 0;
    let dupCount = 0;

    parsedState.records.forEach((r) => {
      const isDup = parsedState.dupSet.has(makeDuplicateKey(r.partyName, r.date, r.amount, r.type));
      r._isDup = isDup;
      if (isDup) {
        dupCount++;
        return;
      }
      if (r.selected) {
        newCount++;
        if (r.type === 'GAVE') gaveSum += r.amount;
        else gotSum += r.amount;
      }
    });

    totals.innerHTML = `
      <div style="background:#fef2f2;border-radius:10px;padding:6px;">
        <div style="font-size:10px;color:#991b1b;font-weight:600;">You Gave</div>
        <div style="font-size:13px;font-weight:800;color:#dc2626;">${formatINR(gaveSum)}</div>
      </div>
      <div style="background:#f0fdf4;border-radius:10px;padding:6px;">
        <div style="font-size:10px;color:#166534;font-weight:600;">You Got</div>
        <div style="font-size:13px;font-weight:800;color:#16a34a;">${formatINR(gotSum)}</div>
      </div>
      <div style="background:#f8fafc;border-radius:10px;padding:6px;">
        <div style="font-size:10px;color:#475569;font-weight:600;">New / Dup</div>
        <div style="font-size:13px;font-weight:800;color:#0f172a;">${newCount} / ${dupCount}</div>
      </div>
    `;

    rowsEl.innerHTML = parsedState.records
      .map((r, idx) => {
        const color = r.type === 'GAVE' ? '#dc2626' : '#16a34a';
        const label = r.type === 'GAVE' ? 'Gave' : 'Got';
        const opacity = r._isDup ? '0.45' : '1';
        return `
          <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid #f1f5f9;opacity:${opacity};font-size:12px;">
            <input type="checkbox" data-idx="${idx}" class="kbRowChk" ${r.selected && !r._isDup ? 'checked' : ''} ${r._isDup ? 'disabled' : ''} />
            <div style="flex:1;min-width:0;">
              <div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                ${r.partyName} <span style="font-size:10px;color:#64748b;">(${r.role})</span>
              </div>
              <div style="font-size:11px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                ${r.date} • ${r.note}
              </div>
            </div>
            <button type="button" data-flip="${idx}" class="kbFlipBtn" style="background:none;border:1px solid ${color};color:${color};border-radius:8px;padding:3px 7px;font-size:11px;font-weight:800;cursor:pointer;white-space:nowrap;">
              ${formatINR(r.amount)} ${label}
            </button>
          </div>
        `;
      })
      .join('');

    rowsEl.querySelectorAll('.kbRowChk').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        parsedState.records[Number(e.target.dataset.idx)].selected = e.target.checked;
        renderPreview();
      });
    });

    rowsEl.querySelectorAll('.kbFlipBtn').forEach((b) => {
      b.addEventListener('click', (e) => {
        const i = Number(e.currentTarget.dataset.flip);
        parsedState.records[i].type = parsedState.records[i].type === 'GAVE' ? 'GOT' : 'GAVE';
        renderPreview();
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectUI);
  } else {
    injectUI();
  }
})();
```
