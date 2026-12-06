# SB-KHATA
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <meta name="theme-color" content="#0f766e" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-title" content="SB KHATA" />
  <title>SB KHATA — Digital Ledger</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='22' fill='%230f766e'/%3E%3Ctext x='50' y='56' dominant-baseline='middle' text-anchor='middle' font-family='sans-serif' font-size='54' font-weight='700' fill='white'%3E₹%3C/text%3E%3C/svg%3E" />
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-100 text-slate-900 antialiased">
  <div id="app" class="mx-auto flex min-h-screen max-w-md flex-col bg-slate-50 shadow-md"></div>

  <!-- Add Customer Modal -->
  <div id="customerModal" class="fixed inset-0 z-30 hidden items-end justify-center bg-black/50 sm:items-center">
    <form id="customerForm" class="w-full max-w-md rounded-t-3xl bg-white p-5 sm:rounded-3xl">
      <h2 class="mb-4 text-lg font-bold">Add New Customer</h2>
      <input id="custName" type="text" required placeholder="Customer Name" class="mb-3 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none" />
      <input id="custPhone" type="tel" placeholder="WhatsApp Number (10 digits, optional)" class="mb-4 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none" />
      <div class="flex gap-2">
        <button type="button" onclick="closeModal('customerModal')" class="flex-1 rounded-xl border border-slate-200 py-2.5 text-sm font-medium">Cancel</button>
        <button type="submit" class="flex-1 rounded-xl bg-teal-700 py-2.5 text-sm font-semibold text-white">Save Customer</button>
      </div>
    </form>
  </div>

  <!-- Add Entry Modal -->
  <div id="entryModal" class="fixed inset-0 z-30 hidden items-end justify-center bg-black/50 sm:items-center">
    <form id="entryForm" class="w-full max-w-md rounded-t-3xl bg-white p-5 sm:rounded-3xl">
      <h2 id="entryModalTitle" class="mb-4 text-lg font-bold">Add Entry</h2>
      <input id="entryAmount" type="number" step="0.01" min="0.01" required placeholder="Amount in ₹" class="mb-3 w-full rounded-xl border border-slate-200 px-3.5 py-3 text-xl font-bold focus:border-teal-600 focus:outline-none" />
      <input id="entryNote" type="text" placeholder="Item / Note (optional)" class="mb-4 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none" />
      <div class="flex gap-2">
        <button type="button" onclick="closeModal('entryModal')" class="flex-1 rounded-xl border border-slate-200 py-2.5 text-sm font-medium">Cancel</button>
        <button id="entrySubmitBtn" type="submit" class="flex-1 rounded-xl py-2.5 text-sm font-semibold text-white">Save Entry</button>
      </div>
    </form>
  </div>

  <!-- Settings Modal -->
  <div id="settingsModal" class="fixed inset-0 z-30 hidden items-end justify-center bg-black/50 sm:items-center">
    <form id="settingsForm" class="w-full max-w-md rounded-t-3xl bg-white p-5 sm:rounded-3xl">
      <h2 class="mb-4 text-lg font-bold">SB KHATA Settings</h2>
      <label class="mb-1 block text-xs font-medium text-slate-500">Business / Shop Name</label>
      <input id="shopNameInput" type="text" placeholder="SB KHATA" class="mb-3 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none" />
      <label class="mb-1 block text-xs font-medium text-slate-500">Your UPI ID (for WhatsApp payment links)</label>
      <input id="upiIdInput" type="text" placeholder="yourname@okaxis" class="mb-4 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none" />
      <div class="flex gap-2">
        <button type="button" onclick="closeModal('settingsModal')" class="flex-1 rounded-xl border border-slate-200 py-2.5 text-sm font-medium">Close</button>
        <button type="submit" class="flex-1 rounded-xl bg-teal-700 py-2.5 text-sm font-semibold text-white">Save Settings</button>
      </div>
    </form>
  </div>

  <script>
    const DATA_KEY = 'sb_khata_customers_v1';
    const SETTINGS_KEY = 'sb_khata_settings_v1';

    let customers = JSON.parse(localStorage.getItem(DATA_KEY) || '[]');
    let settings = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{"shopName":"SB KHATA","upiId":""}');
    let selectedId = null;
    let searchQuery = '';
    let filterMode = 'ALL'; // ALL | GET | GIVE
    let currentEntryType = 'GAVE';
    let isListening = false;

    const saveData = () => localStorage.setItem(DATA_KEY, JSON.stringify(customers));
    const saveSettings = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    const esc = (s = '') => String(s).replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
    const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
    const calcBal = (txs) => txs.reduce((sum, t) => t.type === 'GAVE' ? sum + Number(t.amount) : sum - Number(t.amount), 0);

    function openModal(id) {
      const el = document.getElementById(id);
      el.classList.remove('hidden');
      el.classList.add('flex');
    }

    function closeModal(id) {
      const el = document.getElementById(id);
      el.classList.add('hidden');
      el.classList.remove('flex');
    }

    function openAddCustomer() {
      document.getElementById('custName').value = '';
      document.getElementById('custPhone').value = '';
      openModal('customerModal');
      setTimeout(() => document.getElementById('custName').focus(), 50);
    }

    function openEntryModal(type, prefillAmt = '', prefillNote = '') {
      currentEntryType = type;
      document.getElementById('entryModalTitle').textContent = type === 'GAVE' ? 'You Gave (Udhaar)' : 'You Got (Payment)';
      const btn = document.getElementById('entrySubmitBtn');
      btn.className = `flex-1 rounded-xl py-2.5 text-sm font-semibold text-white ${type === 'GAVE' ? 'bg-rose-600' : 'bg-emerald-600'}`;
      document.getElementById('entryAmount').value = prefillAmt;
      document.getElementById('entryNote').value = prefillNote;
      openModal('entryModal');
      setTimeout(() => document.getElementById('entryAmount').focus(), 50);
    }

    function openSettings() {
      document.getElementById('shopNameInput').value = settings.shopName || 'SB KHATA';
      document.getElementById('upiIdInput').value = settings.upiId || '';
      openModal('settingsModal');
    }

    function selectCustomer(id) {
      selectedId = id;
      render();
    }

    function setFilter(mode) {
      filterMode = mode;
      render();
    }

    function deleteCustomer(id) {
      if (!confirm('Delete this customer and all their entries?')) return;
      customers = customers.filter(c => c.id !== id);
      selectedId = null;
      saveData();
      render();
    }

    function deleteTransaction(txId) {
      customers = customers.map(c =>
        c.id === selectedId ? { ...c, transactions: c.transactions.filter(t => t.id !== txId) } : c
      );
      saveData();
      render();
    }

    function sendWhatsAppReminder() {
      const c = customers.find(x => x.id === selectedId);
      if (!c) return;
      const bal = calcBal(c.transactions);
      if (bal <= 0) return;
      const digits = (c.phone || '').replace(/\D/g, '');
      const fullPhone = digits.length === 10 ? '91' + digits : digits;
      let upiLine = '';
      if (settings.upiId) {
        const upiParams = new URLSearchParams({
          pa: settings.upiId.trim(),
          pn: settings.shopName || 'SB KHATA',
          am: bal.toFixed(2),
          cu: 'INR',
          tn: `SB KHATA - ${c.name}`
        });
        upiLine = `\nPay via UPI: upi://pay?${upiParams.toString()}\nUPI ID: ${settings.upiId.trim()}`;
      }
      const msg = `Namaste ${c.name},\nReminder from ${settings.shopName || 'SB KHATA'}: your pending balance is ₹${fmt(bal)}.${upiLine}\nThank you!`;
      window.open(`https://wa.me/${fullPhone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
    }

    function exportCsv() {
      const c = customers.find(x => x.id === selectedId);
      if (!c) return;
      const rows = [
        ['Date', 'Type', 'Amount (INR)', 'Note'],
        ...c.transactions.map(t => [
          new Date(t.date).toLocaleString('en-IN'),
          t.type === 'GAVE' ? 'You Gave (Udhaar)' : 'You Got (Jama)',
          t.amount,
          `"${(t.note || '').replace(/"/g, '""')}"`
        ])
      ];
      const blob = new Blob([rows.map(r => r.join(',')).join('\n')], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${c.name.replace(/\s+/g, '_')}_SB_KHATA.csv`;
      a.click();
    }

    function startVoiceEntry() {
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRecognition) {
        alert('Voice entry works best in Google Chrome or Edge.');
        return;
      }
      const rec = new SpeechRecognition();
      rec.lang = 'en-IN';
      rec.interimResults = false;
      isListening = true;
      render();

      rec.onresult = (e) => {
        const text = e.results[0][0].transcript.trim();
        const amtMatch = text.match(/\d+(?:\.\d+)?/);
        const amt = amtMatch ? amtMatch[0] : '';
        const isGot = /\b(got|received|paid|jama|mila|liya)\b/i.test(text);
        const note = text
          .replace(/\d+(?:\.\d+)?/, '')
          .replace(/\b(rupees|rs|inr|gave|got|received|paid|udhaar|jama|diya|mila|liya)\b/gi, '')
          .replace(/\s+/g, ' ')
          .trim();
        isListening = false;
        render();
        openEntryModal(isGot ? 'GOT' : 'GAVE', amt, note || text);
      };
      rec.onerror = () => { isListening = false; render(); };
      rec.onend = () => { isListening = false; render(); };
      rec.start();
    }

    document.getElementById('customerForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('custName').value.trim();
      const phone = document.getElementById('custPhone').value.trim();
      if (!name) return;
      const created = { id: 'c_' + Date.now(), name, phone, transactions: [] };
      customers.unshift(created);
      saveData();
      closeModal('customerModal');
      selectedId = created.id;
      render();
    });

    document.getElementById('entryForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const amount = Number(document.getElementById('entryAmount').value);
      const note = document.getElementById('entryNote').value.trim();
      if (!amount || amount <= 0 || !selectedId) return;
      const tx = { id: 't_' + Date.now(), type: currentEntryType, amount, note, date: new Date().toISOString() };
      customers = customers.map(c => c.id === selectedId ? { ...c, transactions: [tx, ...c.transactions] } : c);
      saveData();
      closeModal('entryModal');
      render();
    });

    document.getElementById('settingsForm').addEventListener('submit', (e) => {
      e.preventDefault();
      settings.shopName = document.getElementById('shopNameInput').value.trim() || 'SB KHATA';
      settings.upiId = document.getElementById('upiIdInput').value.trim();
      saveSettings();
      closeModal('settingsModal');
      render();
    });

    function render() {
      const app = document.getElementById('app');
      const active = customers.find(c => c.id === selectedId);

      if (!active) {
        let willGet = 0, willGive = 0;
        customers.forEach(c => {
          const b = calcBal(c.transactions);
          if (b > 0) willGet += b;
          else willGive += Math.abs(b);
        });

        const list = customers.filter(c => {
          const matchesText = c.name.toLowerCase().includes(searchQuery.toLowerCase()) || (c.phone || '').includes(searchQuery);
          const b = calcBal(c.transactions);
          if (filterMode === 'GET') return matchesText && b > 0;
          if (filterMode === 'GIVE') return matchesText && b < 0;
          return matchesText;
        });

        app.innerHTML = `
          <header class="sticky top-0 z-10 flex items-center justify-between bg-teal-700 px-4 py-3.5 text-white">
            <div>
              <h1 class="text-lg font-bold tracking-tight">${esc(settings.shopName || 'SB KHATA')}</h1>
              <p class="text-xs text-teal-100">Fast, offline-first digital khata</p>
            </div>
            <button onclick="openSettings()" class="rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-semibold hover:bg-teal-500">Settings</button>
          </header>

          <main class="flex-1 p-4 pb-24">
            <div class="mb-4 grid grid-cols-2 divide-x divide-slate-200 rounded-2xl bg-white p-4 shadow-sm">
              <div class="pr-3">
                <p class="text-xs text-slate-500">You'll Get</p>
                <p class="mt-1 text-xl font-bold text-emerald-600">₹${fmt(willGet)}</p>
              </div>
              <div class="pl-4">
                <p class="text-xs text-slate-500">You'll Give</p>
                <p class="mt-1 text-xl font-bold text-rose-600">₹${fmt(willGive)}</p>
              </div>
            </div>

            <input id="searchBox" type="text" value="${esc(searchQuery)}" placeholder="Search customer or phone..."
              class="mb-3 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none" />

            <div class="mb-4 flex gap-2 text-xs font-semibold">
              ${['ALL','GET','GIVE'].map(m => `
                <button onclick="setFilter('${m}')" class="rounded-full px-3.5 py-1.5 ${filterMode === m ? 'bg-teal-700 text-white' : 'bg-white text-slate-600 border border-slate-200'}">
                  ${m === 'ALL' ? 'All' : m === 'GET' ? "You'll Get" : "You'll Give"}
                </button>
              `).join('')}
            </div>

            ${list.length === 0 ? `
              <div class="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
                <p class="font-semibold text-slate-700">No customers found</p>
                <p class="mt-1 text-xs text-slate-500">Tap "+ Add Customer" below to start your khata.</p>
              </div>
            ` : `
              <div class="space-y-2.5">
                ${list.map(c => {
                  const b = calcBal(c.transactions);
                  const color = b > 0 ? 'text-emerald-600' : b < 0 ? 'text-rose-600' : 'text-slate-400';
                  const label = b > 0 ? "You'll get" : b < 0 ? "You'll give" : 'Settled';
                  return `
                    <button onclick="selectCustomer('${c.id}')" class="flex w-full items-center justify-between rounded-2xl bg-white p-4 text-left shadow-sm hover:bg-slate-50">
                      <div>
                        <p class="font-semibold text-slate-800">${esc(c.name)}</p>
                        <p class="text-xs text-slate-500">${c.transactions.length} entries${c.phone ? ' • ' + esc(c.phone) : ''}</p>
                      </div>
                      <div class="text-right">
                        <p class="font-bold ${color}">₹${fmt(Math.abs(b))}</p>
                        <p class="text-[11px] text-slate-500">${label}</p>
                      </div>
                    </button>
                  `;
                }).join('')}
              </div>
            `}
          </main>

          <button onclick="openAddCustomer()" class="fixed right-5 bottom-5 rounded-full bg-teal-700 px-5 py-3.5 text-sm font-semibold text-white shadow-lg hover:bg-teal-800">
            + Add Customer
          </button>
        `;

        const sb = document.getElementById('searchBox');
        sb.addEventListener('input', (e) => {
          searchQuery = e.target.value;
          const pos = e.target.selectionStart;
          render();
          const next = document.getElementById('searchBox');
          next.focus();
          next.setSelectionRange(pos, pos);
        });
      } else {
        const bal = calcBal(active.transactions);
        const balColor = bal > 0 ? 'text-emerald-600' : bal < 0 ? 'text-rose-600' : 'text-slate-500';
        const balLabel = bal > 0 ? "You'll Get" : bal < 0 ? "You'll Give" : 'Settled';

        app.innerHTML = `
          <header class="sticky top-0 z-10 flex items-center justify-between bg-teal-700 px-4 py-3.5 text-white">
            <div class="flex items-center gap-3">
              <button onclick="selectCustomer(null)" class="rounded-lg bg-teal-600 px-2.5 py-1 text-sm font-bold">←</button>
              <div>
                <h1 class="font-semibold leading-tight">${esc(active.name)}</h1>
                <p class="text-xs text-teal-100">${esc(active.phone || 'No phone saved')}</p>
              </div>
            </div>
            <div class="flex gap-1.5">
              <button onclick="exportCsv()" class="rounded-lg bg-teal-600 px-2.5 py-1.5 text-xs font-semibold">CSV</button>
              <button onclick="deleteCustomer('${active.id}')" class="rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-semibold">Del</button>
            </div>
          </header>

          <main class="flex-1 p-4 pb-28">
            <div class="mb-4 flex items-center justify-between rounded-2xl bg-white p-4 shadow-sm">
              <div>
                <p class="text-xs text-slate-500">${balLabel}</p>
                <p class="text-2xl font-bold ${balColor}">₹${fmt(Math.abs(bal))}</p>
              </div>
              ${bal > 0 ? `
                <button onclick="sendWhatsAppReminder()" class="rounded-xl bg-emerald-600 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700">
                  WhatsApp Remind
                </button>
              ` : ''}
            </div>

            ${active.transactions.length === 0 ? `
              <p class="py-10 text-center text-sm text-slate-400">No entries yet. Tap "+ You Gave", "+ You Got", or 🎤 Voice below.</p>
            ` : `
              <div class="space-y-2.5">
                ${active.transactions.map(t => `
                  <div class="flex items-center justify-between rounded-2xl bg-white p-3.5 shadow-sm">
                    <div>
                      <p class="text-sm font-medium text-slate-800">${esc(t.note || (t.type === 'GAVE' ? 'Udhaar given' : 'Payment received'))}</p>
                      <p class="text-[11px] text-slate-400">${new Date(t.date).toLocaleString('en-IN', { day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' })}</p>
                    </div>
                    <div class="flex items-center gap-3">
                      <span class="font-bold ${t.type === 'GAVE' ? 'text-rose-600' : 'text-emerald-600'}">
                        ${t.type === 'GAVE' ? '-' : '+'}₹${fmt(t.amount)}
                      </span>
                      <button onclick="deleteTransaction('${t.id}')" class="text-xs text-slate-300 hover:text-rose-500">✕</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </main>

          <div class="fixed right-0 bottom-0 left-0 mx-auto flex max-w-md items-center gap-2 border-t border-slate-200 bg-white p-3">
            <button onclick="openEntryModal('GAVE')" class="flex-1 rounded-xl bg-rose-600 py-3 text-sm font-semibold text-white hover:bg-rose-700">+ You Gave</button>
            <button onclick="startVoiceEntry()" title="Say e.g. '500 milk gave'" class="rounded-xl px-3.5 py-3 text-sm font-semibold text-white ${isListening ? 'animate-pulse bg-amber-500' : 'bg-teal-700 hover:bg-teal-800'}">
              ${isListening ? 'Listening...' : '🎤'}
            </button>
            <button onclick="openEntryModal('GOT')" class="flex-1 rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white hover:bg-emerald-700">+ You Got</button>
          </div>
        `;
      }
    }

    render();
  </script>
</body>
</html>
