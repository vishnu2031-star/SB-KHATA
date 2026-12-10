/* ============================================================================
 * SB KHATA — Khatabook PDF Sync & Past Records Importer (khatabook-sync.js)
 * Works 100% offline in the browser using PDF.js (no server upload required).
 * Supports:
 *   1. Single Customer / Supplier Account Statement PDF
 *   2. All Transactions / Daybook Report PDF
 *   3. All Customers / Parties Summary PDF
 *   4. Duplicate detection + 1-tap Undo Last Sync
 * ============================================================================ */
(function () {
  'use strict';

  const STORAGE_KEY = 'sb_khata_firms_v2';
  const UNDO_KEY = 'sb_khata_pre_pdf_sync_backup';
  const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  // Ensure PDF.js worker is configured if loaded
  function ensurePdfJs() {
    if (!window.pdfjsLib) {
      throw new Error('PDF reader library did not load. Please check your internet connection and reload.');
    }
    if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
    }
    return window.pdfjsLib;
  }

  // --------------------------------------------------------------------------
  // 1. Auto-detect existing SB KHATA localStorage schema (non-destructive)
  // --------------------------------------------------------------------------
  function getInlineScriptSource() {
    try {
      return Array.from(document.scripts)
        .filter((s) => !s.src)
        .map((s) => s.textContent || '')
        .join('\n');
    } catch (_) {
      return '';
    }
  }

  function detectSchema(rawData) {
    const src = getInlineScriptSource();
    const schema = {
      hasSeparateSuppliers: false,
      partyArrayKey: 'customers',
      supplierArrayKey: 'suppliers',
      partyRoleKey: 'role',
      txArrayKey: 'transactions',
      gaveValue: 'gave',
      gotValue: 'got',
      noteKey: 'note',
      dateKey: 'date',
      modeKey: 'mode',
    };

    // Inspect live data first
    let sampleFirm = null;
    if (rawData && Array.isArray(rawData.firms) && rawData.firms.length > 0) {
      sampleFirm =
        rawData.firms.find((f) => f.id === rawData.activeFirmId) ||
        rawData.firms[0];
    }

    if (sampleFirm) {
      if (Array.isArray(sampleFirm.suppliers)) {
        schema.hasSeparateSuppliers = true;
      }
      if (Array.isArray(sampleFirm.parties) && !Array.isArray(sampleFirm.customers)) {
        schema.partyArrayKey = 'parties';
      }
      const list = sampleFirm[schema.partyArrayKey] || [];
      const sampleParty = list.find((p) => p && typeof p === 'object');
      if (sampleParty) {
        if ('partyType' in sampleParty) schema.partyRoleKey = 'partyType';
        else if ('type' in sampleParty && (sampleParty.type === 'customer' || sampleParty.type === 'supplier')) {
          schema.partyRoleKey = 'type';
        } else if ('role' in sampleParty) {
          schema.partyRoleKey = 'role';
        }

        if (Array.isArray(sampleParty.entries)) schema.txArrayKey = 'entries';
        else if (Array.isArray(sampleParty.txns)) schema.txArrayKey = 'txns';
        else if (Array.isArray(sampleParty.transactions)) schema.txArrayKey = 'transactions';

        const sampleTx = (sampleParty[schema.txArrayKey] || []).find((t) => t && typeof t === 'object');
        if (sampleTx) {
          if (sampleTx.type === 'give' || sampleTx.type === 'get') {
            schema.gaveValue = 'give';
            schema.gotValue = 'get';
          } else if (sampleTx.type === 'debit' || sampleTx.type === 'credit') {
            schema.gaveValue = 'debit';
            schema.gotValue = 'credit';
          }
          if ('details' in sampleTx && !('note' in sampleTx)) schema.noteKey = 'details';
          else if ('desc' in sampleTx && !('note' in sampleTx)) schema.noteKey = 'desc';
        }
      }
    }

    // Fallback inspection of inline script if live arrays are empty
    if (src) {
      if (!sampleFirm || !(sampleFirm[schema.partyArrayKey] || []).length) {
        if (/suppliers\s*:\s*\[/.test(src)) {
          schema.hasSeparateSuppliers = true;
        }
        if (/\.partyType\b|partyType\s*[:=]/.test(src)) {
          schema.partyRoleKey = 'partyType';
        } else if (/\.type\s*===?\s*['"](customer|supplier)['"]|type\s*:\s*['"](customer|supplier)['"]/.test(src)) {
          schema.partyRoleKey = 'type';
        } else if (/\.role\s*===?\s*['"](customer|supplier)['"]|role\s*:\s*['"](customer|supplier)['"]/.test(src)) {
          schema.partyRoleKey = 'role';
        }
        if (/\.entries\b/.test(src) && !/\.transactions\b/.test(src)) {
          schema.txArrayKey = 'entries';
        } else if (/\.txns\b/.test(src) && !/\.transactions\b/.test(src)) {
          schema.txArrayKey = 'txns';
        }
        if (/===?\s*['"]give['"]|:\s*['"]give['"]/.test(src) && !/===?\s*['"]gave['"]|:\s*['"]gave['"]/.test(src)) {
          schema.gaveValue = 'give';
          schema.gotValue = 'get';
        } else if (/===?\s*['"]debit['"]|:\s*['"]debit['"]/.test(src) && !/===?\s*['"]gave['"]|:\s*['"]gave['"]/.test(src)) {
          schema.gaveValue = 'debit';
          schema.gotValue = 'credit';
        }
      }
    }

    return schema;
  }

  // --------------------------------------------------------------------------
  // 2. Date & Amount Parsers (Indian / Khatabook formats)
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
    if (num < 100) return num >= 70 ? 1900 + num : 2000 + num;
    return num;
  }

  function parseDateStr(str) {
    if (!str) return null;
    const s = str.replace(/\s+/g, ' ').trim();

    // Format: 10 Dec 24 / 10 Dec 2024 / 10 Dec, 24 / 10-Dec-2024
    let m = s.match(/\b(\d{1,2})[\s\-\/]+([A-Za-z]{3,9}),?[\s\-\/]+(\d{2,4})\b/);
    if (m) {
      const d = parseInt(m[1], 10);
      const mo = MONTHS[m[2].toLowerCase()];
      const y = normalizeYear(m[3]);
      if (mo && d >= 1 && d <= 31 && y >= 2000 && y <= 2100) {
        return `${y}-${pad2(mo)}-${pad2(d)}`;
      }
    }

    // Format: Dec 10, 2024
    m = s.match(/\b([A-Za-z]{3,9})[\s\-]+(\d{1,2}),?[\s\-]+(\d{2,4})\b/);
    if (m) {
      const mo = MONTHS[m[1].toLowerCase()];
      const d = parseInt(m[2], 10);
      const y = normalizeYear(m[3]);
      if (mo && d >= 1 && d <= 31 && y >= 2000 && y <= 2100) {
        return `${y}-${pad2(mo)}-${pad2(d)}`;
      }
    }

    // Format: DD/MM/YYYY or DD-MM-YYYY or DD/MM/YY
    m = s.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/);
    if (m) {
      const d = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10);
      const y = normalizeYear(m[3]);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100) {
        return `${y}-${pad2(mo)}-${pad2(d)}`;
      }
    }

    // Format: YYYY-MM-DD
    m = s.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
    if (m) {
      const y = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10);
      const d = parseInt(m[3], 10);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${y}-${pad2(mo)}-${pad2(d)}`;
      }
    }

    return null;
  }

  function parseAmount(str) {
    if (!str) return null;
    // Strip currency symbols and Dr/Cr labels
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
    return (name || '')
      .replace(/(?:\+91[\s\-]?)?[6-9]\d{9}/g, '')
      .replace(/^(customer|party|supplier|name|statement of|account statement)\s*[:\-]?\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function todayIso() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  // --------------------------------------------------------------------------
  // 3. PDF.js Visual Row Extractor (preserves X/Y column positions)
  // --------------------------------------------------------------------------
  async function extractPdfRows(arrayBuffer) {
    const pdfjsLib = ensurePdfJs();
    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const allPages = [];

    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const textContent = await page.getTextContent();
      const rawItems = textContent.items
        .map((item) => ({
          str: (item.str || '').trim(),
          x: Math.round(item.transform[4] * 10) / 10,
          y: Math.round(item.transform[5] * 10) / 10,
          w: item.width || 0,
        }))
        .filter((it) => it.str.length > 0);

      // Group items into visual rows by Y coordinate (tolerance 4.5pt)
      rawItems.sort((a, b) => b.y - a.y || a.x - b.x);
      const rows = [];
      for (const item of rawItems) {
        let row = rows.find((r) => Math.abs(r.y - item.y) <= 4.5);
        if (!row) {
          row = { y: item.y, page: p, items: [] };
          rows.push(row);
        }
        row.items.push(item);
      }
      for (const row of rows) {
        row.items.sort((a, b) => a.x - b.x);
        row.text = row.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
      }
      allPages.push({ page: p, rows });
    }

    return allPages;
  }

  // --------------------------------------------------------------------------
  // 4. Smart Khatabook PDF Parser (Single Statement / Daybook / Party Summary)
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
      const hasDateOrName = /(date|name|customer|party|particular|detail)/.test(lower);

      if (hasAmountHeader && hasDateOrName) {
        const cols = {};
        for (const it of row.items) {
          const s = it.str.toLowerCase();
          const cx = it.x + it.w / 2;
          if (!cols.date && /\bdate\b/.test(s)) cols.date = cx;
          else if (!cols.party && /(customer|party|name)/.test(s) && !/business/.test(s)) cols.party = cx;
          else if (!cols.details && /(detail|note|remark|description|particular|entry)/.test(s)) cols.details = cx;
          else if (!cols.gave && /(gave|debit|paid|\bdr\b|\bout\b)/.test(s)) cols.gave = cx;
          else if (!cols.got && /(got|credit|received|\bcr\b|\bin\b)/.test(s)) cols.got = cx;
          else if (!cols.balance && /(balance|\bbal\b|net)/.test(s)) cols.balance = cx;
        }
        // Handle split two-word headers like "You" + "Gave" or "Debit" + "(-)"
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

    for (const row of topRows) {
      const t = row.text;
      // Explicit labels
      let m = t.match(/(?:customer|party|supplier)\s*name\s*[:\-]\s*(.+)/i);
      if (m && !partyName) partyName = cleanPartyName(m[1]);

      m = t.match(/(?:account\s+statement|statement|ledger|khata)\s+(?:of|for)\s+(.+)/i);
      if (m && !partyName) partyName = cleanPartyName(m[1]);

      if (!phone) {
        const p = extractPhone(t);
        if (p) phone = p;
      }
    }

    // Fallback: look at filename like "Ramesh_Patel_Statement.pdf"
    if (!partyName && fileName) {
      const base = fileName
        .replace(/\.pdf$/i, '')
        .replace(/khatabook|statement|report|ledger|account|transactions|daybook/gi, '')
        .replace(/[_\-]+/g, ' ')
        .replace(/\d{2,8}/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (base.length >= 2) partyName = base;
    }

    return { partyName: partyName || 'Imported Customer', phone };
  }

  function parseKhatabookPages(pages, fileName) {
    const allRows = pages.flatMap((p) => p.rows);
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

    for (let i = startIdx; i < allRows.length; i++) {
      const row = allRows[i];
      if (isIgnoredRow(row.text)) continue;

      // Skip repeated table header rows on page 2+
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
        const parsedDate = parseDateStr(dateText) || parseDateStr(row.text);

        if (mode === 'party_summary') {
          if (partyText && (gaveAmt || gotAmt || balAmt)) {
            const phoneInRow = extractPhone(row.text);
            if (gaveAmt) {
              records.push({
                partyName: partyText,
                phone: phoneInRow,
                date: todayIso(),
                type: 'gave',
                amount: gaveAmt,
                note: 'Khatabook PDF Summary (You Gave)',
                selected: true,
              });
            }
            if (gotAmt) {
              records.push({
                partyName: partyText,
                phone: phoneInRow,
                date: todayIso(),
                type: 'got',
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
                date: todayIso(),
                type: isGot ? 'got' : 'gave',
                amount: balAmt,
                note: 'Opening Balance (Khatabook PDF)',
                selected: true,
              });
            }
          }
          continue;
        }

        // Single-party or All-transactions row
        if (parsedDate && (gaveAmt || gotAmt)) {
          const pName = mode === 'all_transactions' ? (partyText || headerInfo.partyName) : headerInfo.partyName;
          const pPhone = mode === 'all_transactions' ? extractPhone(row.text) : headerInfo.phone;
          const rec = {
            partyName: pName,
            phone: pPhone,
            date: parsedDate,
            type: gaveAmt ? 'gave' : 'got',
            amount: gaveAmt || gotAmt,
            note: detailText || 'Khatabook PDF Import',
            selected: true,
          };
          records.push(rec);
          lastRecord = rec;
        } else if (!parsedDate && !gaveAmt && !gotAmt && lastRecord && detailText && detailText.length < 120) {
          // Wrapped note continuation from previous row
          if (!/^\d{1,2}:\d{2}\s*(am|pm)?$/i.test(detailText)) {
            lastRecord.note =
              lastRecord.note === 'Khatabook PDF Import'
                ? detailText
                : `${lastRecord.note} ${detailText}`.trim();
          }
        }
      } else {
        // Fallback parser when no standard header row is found
        const parsedDate = parseDateStr(row.text);
        if (!parsedDate) continue;
        const amounts = [];
        for (const it of row.items) {
          const amt = parseAmount(it.str);
          if (amt) amounts.push({ amt, x: it.x, raw: it.str });
        }
        if (amounts.length === 0) continue;

        // If 2+ amounts, rightmost is usually running balance
        const txItem = amounts.length >= 2 ? amounts[0] : amounts[0];
        const lowerRow = row.text.toLowerCase();
        const isGot = /\b(got|credit|cr|received|payment received|upi received)\b/.test(lowerRow);
        const noteClean = row.text
          .replace(/\b\d{1,2}[\s\-\/]+(?:[A-Za-z]{3,9}|\d{1,2}),?[\s\-\/]+\d{2,4}\b/, '')
          .replace(/₹?\s*[\d,]+(?:\.\d{1,2})?/g, '')
          .replace(/\s+/g, ' ')
          .trim();

        records.push({
          partyName: headerInfo.partyName,
          phone: headerInfo.phone,
          date: parsedDate,
          type: isGot ? 'got' : 'gave',
          amount: txItem.amt,
          note: noteClean || 'Khatabook PDF Import',
          selected: true,
        });
      }
    }

    return { mode, headerInfo, records };
  }

  // Fallback parser for pasted text lines
  function parsePastedText(text, fallbackPartyName) {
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
        partyName: fallbackPartyName || 'Imported Customer',
        phone: '',
        date: d,
        type: isGot ? 'got' : 'gave',
        amount: nums[0],
        note: note || 'Khatabook Import',
        selected: true,
      });
    }
    return records;
  }

  // --------------------------------------------------------------------------
  // 5. Sync & Merge Engine (with duplicate detection + undo snapshot)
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

  function makeDuplicateKey(partyName, date, amount, type) {
    return `${(partyName || '').trim().toLowerCase()}|${date}|${Number(amount).toFixed(2)}|${type}`;
  }

  function getExistingDuplicateSet(state, schema) {
    const set = new Set();
    if (!state || !Array.isArray(state.firms)) return set;
    const firm = state.firms.find((f) => f.id === state.activeFirmId) || state.firms[0];
    if (!firm) return set;

    const lists = [firm[schema.partyArrayKey] || []];
    if (schema.hasSeparateSuppliers && Array.isArray(firm[schema.supplierArrayKey])) {
      lists.push(firm[schema.supplierArrayKey]);
    }

    for (const list of lists) {
      for (const p of list) {
        const txs = p[schema.txArrayKey] || [];
        for (const t of txs) {
          const normType =
            t.type === schema.gotValue || t.type === 'got' || t.type === 'get' || t.type === 'credit'
              ? 'got'
              : 'gave';
          const d = (t[schema.dateKey] || '').slice(0, 10);
          set.add(makeDuplicateKey(p.name, d, t.amount, normType));
        }
      }
    }
    return set;
  }

  function syncRecordsToStorage(records, accountRole) {
    const rawStr = localStorage.getItem(STORAGE_KEY);
    let state = loadAppState();
    if (!state || !Array.isArray(state.firms) || state.firms.length === 0) {
      throw new Error('Please open SB KHATA and create/login to a firm first before syncing.');
    }

    // Save backup for 1-tap Undo
    if (rawStr) localStorage.setItem(UNDO_KEY, rawStr);

    const schema = detectSchema(state);
    const firm = state.firms.find((f) => f.id === state.activeFirmId) || state.firms[0];

    const targetListKey =
      schema.hasSeparateSuppliers && accountRole === 'supplier'
        ? schema.supplierArrayKey
        : schema.partyArrayKey;

    if (!Array.isArray(firm[targetListKey])) firm[targetListKey] = [];
    const partyList = firm[targetListKey];
    const dupSet = getExistingDuplicateSet(state, schema);

    let addedParties = 0;
    let addedEntries = 0;
    let skippedDuplicates = 0;

    for (const rec of records) {
      if (!rec.selected || !rec.amount || rec.amount <= 0) continue;
      const pName = (rec.partyName || 'Imported Customer').trim();
      const dupKey = makeDuplicateKey(pName, rec.date, rec.amount, rec.type);
      if (dupSet.has(dupKey)) {
        skippedDuplicates++;
        continue;
      }

      // Find existing party by phone or case-insensitive name
      let party = partyList.find((p) => {
        const pRole = p[schema.partyRoleKey] || p.type || p.role || p.partyType;
        const sameRole = schema.hasSeparateSuppliers || !pRole || pRole === accountRole;
        if (!sameRole) return false;
        if (rec.phone && p.phone && p.phone.replace(/\D/g, '').endsWith(rec.phone)) return true;
        return (p.name || '').trim().toLowerCase() === pName.toLowerCase();
      });

      if (!party) {
        party = {
          id: 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
          name: pName,
          phone: rec.phone || '',
          createdAt: new Date().toISOString(),
        };
        if (!schema.hasSeparateSuppliers) {
          party[schema.partyRoleKey] = accountRole;
          party.type = accountRole;
          party.role = accountRole;
          party.partyType = accountRole;
        }
        party[schema.txArrayKey] = [];
        partyList.push(party);
        addedParties++;
      }

      if (!Array.isArray(party[schema.txArrayKey])) party[schema.txArrayKey] = [];
      const txObj = {
        id: 't_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        type: rec.type === 'got' ? schema.gotValue : schema.gaveValue,
        amount: Number(rec.amount),
        createdAt: new Date(rec.date + 'T12:00:00').toISOString(),
      };
      txObj[schema.dateKey] = rec.date;
      txObj[schema.noteKey] = rec.note || 'Khatabook PDF Import';
      txObj[schema.modeKey] = 'cash';

      party[schema.txArrayKey].push(txObj);
      dupSet.add(dupKey);
      addedEntries++;
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return { addedParties, addedEntries, skippedDuplicates };
  }

  function undoLastSync() {
    const snap = localStorage.getItem(UNDO_KEY);
    if (!snap) return false;
    localStorage.setItem(STORAGE_KEY, snap);
    localStorage.removeItem(UNDO_KEY);
    return true;
  }

  // --------------------------------------------------------------------------
  // 6. Floating Entry Button & Interactive Review Modal (mounted outside #app)
  // --------------------------------------------------------------------------
  let parsedState = {
    mode: 'single_party',
    records: [],
    dupSet: new Set(),
  };

  function formatINR(n) {
    return '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }

  function injectUI() {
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
        padding: 0;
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
    btn.innerHTML = '<span>📄</span><span>Sync Khatabook PDF</span>';
    btn.onclick = openModal;
    document.body.appendChild(btn);

    const modal = document.createElement('div');
    modal.id = 'kbPdfModal';
    modal.innerHTML = `
      <div id="kbPdfCard">
        <div style="padding:14px 16px;background:#0b4ea2;color:#fff;display:flex;align-items:center;justify-content:space-between;">
          <div>
            <div style="font-size:15px;font-weight:800;">Sync Khatabook PDF</div>
            <div style="font-size:11px;opacity:0.88;">Import past records offline (Single Party / All Transactions)</div>
          </div>
          <button id="kbPdfClose" type="button" style="background:rgba(255,255,255,0.2);color:#fff;border:none;border-radius:999px;width:30px;height:30px;font-size:16px;font-weight:700;cursor:pointer;">✕</button>
        </div>

        <div style="padding:12px 16px;overflow-y:auto;flex:1;">
          <!-- Step 1: File Picker -->
          <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;">
            <label for="kbPdfFileInput" style="flex:1;text-align:center;background:#eff6ff;border:2px dashed #0b4ea2;color:#0b4ea2;padding:12px 10px;border-radius:12px;font-size:13px;font-weight:700;cursor:pointer;">
              📂 Select Khatabook PDF File
            </label>
            <input id="kbPdfFileInput" type="file" accept="application/pdf,.pdf" style="display:none;" />
          </div>

          <div id="kbPdfUndoWrap" style="display:none;margin-bottom:10px;">
            <button id="kbPdfUndoBtn" type="button" style="width:100%;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;border-radius:10px;padding:8px;font-size:12px;font-weight:700;cursor:pointer;">
              ↩️ Undo Last PDF Sync
            </button>
          </div>

          <div id="kbPdfStatus" style="font-size:12px;color:#475569;margin-bottom:10px;"></div>

          <!-- Step 2: Review & Edit Controls -->
          <div id="kbPdfReview" style="display:none;">
            <div style="display:flex;gap:8px;margin-bottom:10px;">
              <select id="kbPdfRole" style="flex:1;border:1px solid #cbd5e1;border-radius:10px;padding:8px;font-size:12px;font-weight:600;background:#fff;">
                <option value="customer">Import as Customer</option>
                <option value="supplier">Import as Supplier</option>
              </select>
              <span id="kbPdfModeBadge" style="background:#f1f5f9;color:#334155;border-radius:10px;padding:8px 10px;font-size:11px;font-weight:700;white-space:nowrap;"></span>
            </div>

            <div id="kbSinglePartyFields" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">
              <input id="kbPartyNameInput" type="text" placeholder="Party Name" style="border:1px solid #cbd5e1;border-radius:10px;padding:8px;font-size:12px;" />
              <input id="kbPartyPhoneInput" type="tel" maxlength="10" placeholder="Phone (optional)" style="border:1px solid #cbd5e1;border-radius:10px;padding:8px;font-size:12px;" />
            </div>

            <div id="kbPdfTotals" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-bottom:10px;text-align:center;"></div>

            <div id="kbPdfRows" style="border:1px solid #e2e8f0;border-radius:12px;max-height:240px;overflow-y:auto;"></div>
          </div>

          <!-- Optional Paste Fallback -->
          <details style="margin-top:12px;font-size:12px;color:#64748b;">
            <summary style="cursor:pointer;font-weight:600;">Scanned or custom PDF? Paste text lines instead</summary>
            <textarea id="kbPasteText" rows="4" placeholder="Paste lines like: 10 Dec 2024 Bill #12 1500 Gave" style="width:100%;margin-top:6px;border:1px solid #cbd5e1;border-radius:10px;padding:8px;font-size:12px;"></textarea>
            <button id="kbParsePasteBtn" type="button" style="margin-top:6px;background:#334155;color:#fff;border:none;border-radius:8px;padding:7px 12px;font-size:12px;font-weight:700;cursor:pointer;">Parse Pasted Lines</button>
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

    document.getElementById('kbPdfFileInput').addEventListener('change', handleFileSelect);
    document.getElementById('kbPartyNameInput').addEventListener('input', (e) => {
      if (parsedState.mode === 'single_party') {
        parsedState.records.forEach((r) => (r.partyName = e.target.value));
        renderPreview();
      }
    });
    document.getElementById('kbPartyPhoneInput').addEventListener('input', (e) => {
      if (parsedState.mode === 'single_party') {
        parsedState.records.forEach((r) => (r.phone = e.target.value.replace(/\D/g, '').slice(0, 10)));
      }
    });

    document.getElementById('kbParsePasteBtn').onclick = () => {
      const txt = document.getElementById('kbPasteText').value;
      const pName = document.getElementById('kbPartyNameInput').value || 'Imported Customer';
      const recs = parsePastedText(txt, pName);
      if (recs.length === 0) {
        setStatus('No dated entries found in pasted text. Include a date and amount on each line.', true);
        return;
      }
      const state = loadAppState();
      const schema = detectSchema(state);
      parsedState = { mode: 'single_party', records: recs, dupSet: getExistingDuplicateSet(state, schema) };
      document.getElementById('kbPartyNameInput').value = pName;
      setStatus(`Parsed ${recs.length} entries from text.`, false);
      renderPreview();
    };

    document.getElementById('kbConfirmSyncBtn').onclick = () => {
      try {
        const role = document.getElementById('kbPdfRole').value;
        const res = syncRecordsToStorage(parsedState.records, role);
        alert(
          `Sync Complete!\n• New entries added: ${res.addedEntries}\n• New parties created: ${res.addedParties}\n• Duplicates skipped: ${res.skippedDuplicates}`
        );
        location.reload();
      } catch (err) {
        setStatus(err.message || 'Sync failed.', true);
      }
    };

    document.getElementById('kbPdfUndoBtn').onclick = () => {
      if (confirm('Restore your ledger to the exact state before the last Khatabook PDF sync?')) {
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

  async function handleFileSelect(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    setStatus(`Reading "${file.name}"...`, false);
    document.getElementById('kbPdfReview').style.display = 'none';
    document.getElementById('kbPdfFooter').style.display = 'none';

    try {
      const buf = await file.arrayBuffer();
      const pages = await extractPdfRows(buf);
      const parsed = parseKhatabookPages(pages, file.name);
      const state = loadAppState();
      const schema = detectSchema(state);
      const dupSet = getExistingDuplicateSet(state, schema);

      if (parsed.records.length === 0) {
        setStatus(
          'Could not detect transaction rows automatically. If this PDF is a scanned image, use the "Paste text lines" box below.',
          true
        );
        return;
      }

      parsedState = { mode: parsed.mode, records: parsed.records, dupSet };
      document.getElementById('kbPartyNameInput').value = parsed.headerInfo.partyName || '';
      document.getElementById('kbPartyPhoneInput').value = parsed.headerInfo.phone || '';
      setStatus(`Found ${parsed.records.length} record(s) across ${pages.length} page(s). Review below before syncing.`, false);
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
    const singleFields = document.getElementById('kbSinglePartyFields');
    const badge = document.getElementById('kbPdfModeBadge');
    const totals = document.getElementById('kbPdfTotals');
    const rowsEl = document.getElementById('kbPdfRows');

    review.style.display = 'block';
    footer.style.display = 'block';
    singleFields.style.display = parsedState.mode === 'single_party' ? 'grid' : 'none';
    badge.textContent =
      parsedState.mode === 'all_transactions'
        ? 'All Transactions'
        : parsedState.mode === 'party_summary'
        ? 'Party Summary'
        : 'Single Party';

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
        if (r.type === 'gave') gaveSum += r.amount;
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
        const color = r.type === 'gave' ? '#dc2626' : '#16a34a';
        const label = r.type === 'gave' ? 'Gave' : 'Got';
        const opacity = r._isDup ? '0.45' : '1';
        return `
          <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid #f1f5f9;opacity:${opacity};font-size:12px;">
            <input type="checkbox" data-idx="${idx}" class="kbRowChk" ${r.selected && !r._isDup ? 'checked' : ''} ${r._isDup ? 'disabled' : ''} />
            <div style="flex:1;min-width:0;">
              <div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                ${r.partyName} ${r._isDup ? '<span style="font-size:10px;background:#e2e8f0;padding:1px 5px;border-radius:4px;">Already synced</span>' : ''}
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
        const i = Number(e.target.dataset.idx);
        parsedState.records[i].selected = e.target.checked;
        renderPreview();
      });
    });

    rowsEl.querySelectorAll('.kbFlipBtn').forEach((b) => {
      b.addEventListener('click', (e) => {
        const i = Number(e.currentTarget.dataset.flip);
        parsedState.records[i].type = parsedState.records[i].type === 'gave' ? 'got' : 'gave';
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
