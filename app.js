// =========================================================================
// KONFIGURASI FIREBASE (OPSIONAL — AMAN DI JALANKAN DI XAMPP / LOKAL)
// =========================================================================
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCXfJW_WoKvnZxr695D6wzMxuZGpSklq_4",
  authDomain: "mahadmoney.firebaseapp.com",
  projectId: "mahadmoney",
  storageBucket: "mahadmoney.firebasestorage.app",
  messagingSenderId: "647939770683",
  appId: "1:647939770683:web:a3b7a795ad1905e38c8f1e",
  measurementId: "G-BRSJZ6VFD4"
};

let auth = null;
let db = null;
const FIREBASE_ENABLED = Boolean(
  FIREBASE_CONFIG.apiKey &&
  !FIREBASE_CONFIG.apiKey.startsWith("ISI_") &&
  typeof firebase !== "undefined"
);

if (FIREBASE_ENABLED) {
  try {
    firebase.initializeApp(FIREBASE_CONFIG);
    auth = firebase.auth();
    db = firebase.firestore();
  } catch (e) {}
}

const STORAGE_KEY = "mahadmoney_v11_accounts";
const LEGACY_STORAGE_KEY = "mahadmoney_v10_xampp";
const CATS = ["Kebutuhan", "Keinginan", "Tabungan"];
const RULE_RATIOS = { "Kebutuhan": 0.50, "Keinginan": 0.30, "Tabungan": 0.20 };
const CAT_COLORS = { "Kebutuhan": "#2A9D8F", "Keinginan": "#E76F51", "Tabungan": "#2563EB" };
const MONTH_NAMES = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember"
];
const FEES_META = [
  { name: "Beras", ico: "🍚", defaultAmt: 60000 },
  { name: "Kas lantai", ico: "🏢", defaultAmt: 30000 },
  { name: "Kebersihan", ico: "🧹", defaultAmt: 20000 },
  { name: "Galon", ico: "💧", defaultAmt: 50000 }
];

function migrateCategory(cat) {
  if (CATS.includes(cat)) return cat;
  if (cat === "Makan" || cat === "Galon") return "Kebutuhan";
  if (cat === "Belanja") return "Keinginan";
  return "Kebutuhan";
}

async function hashPassword(str) {
  const txt = String(str || "");
  if (window.crypto && window.crypto.subtle) {
    const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode("mm_v11:" + txt));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
  }
  // Fallback deterministic hash for older non-HTTPS contexts
  let h = 5381;
  for (let i = 0; i < txt.length; i++) h = ((h << 5) + h) ^ txt.charCodeAt(i);
  return "fb_" + (h >>> 0).toString(16);
}

function emptyUserData() {
  return { setup: null, feeContributions: {}, transactions: [] };
}

function createEmptyStore() {
  return { accounts: {}, sessionEmail: null };
}

function loadStore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        accounts: parsed.accounts && typeof parsed.accounts === "object" ? parsed.accounts : {},
        sessionEmail: parsed.sessionEmail || null
      };
    }
    // Migrate legacy v10 single-user localStorage data into a guest/legacy profile once
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      const store = createEmptyStore();
      const email = (legacy.user && legacy.user.email ? legacy.user.email : "tamu@mahadmoney.local").toLowerCase();
      store.accounts[email] = {
        user: legacy.user || { name: "Tamu", email },
        passHash: null,
        isGuest: email === "tamu@mahadmoney.local",
        setup: legacy.setup || null,
        feeContributions: legacy.feeContributions || {},
        transactions: Array.isArray(legacy.transactions)
          ? legacy.transactions.map(t => ({ ...t, cat: migrateCategory(t.cat) }))
          : []
      };
      store.sessionEmail = legacy.user ? email : null;
      return store;
    }
  } catch (e) {}
  return createEmptyStore();
}

let store = loadStore();

function saveStore() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

function getDaysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function currentDaysInMonth() {
  const now = new Date();
  return getDaysInMonth(now.getFullYear(), now.getMonth());
}

function isOutflowTx(t) {
  return !(t.cat === "Tabungan" && !t.isWithdrawal);
}

let state = loadState();
let draftSetup = null;
let catatMode = "cepat";
let manualCat = "Kebutuhan";
let pendingBatch = null;
let statPeriod = "bulanan";
let homeRuleView = "harian";

const nowInit = new Date();
let calYear = nowInit.getFullYear();
let calMonth = nowInit.getMonth();
let calSelectedDate = null;

function loadState() {
  if (store.sessionEmail && store.accounts[store.sessionEmail]) {
    const acc = store.accounts[store.sessionEmail];
    return {
      user: acc.user || null,
      setup: acc.setup || null,
      feeContributions: acc.feeContributions || {},
      transactions: Array.isArray(acc.transactions)
        ? acc.transactions.map(t => ({ ...t, cat: migrateCategory(t.cat) }))
        : []
    };
  }
  return { user: null, setup: null, feeContributions: {}, transactions: [] };
}

function saveState() {
  if (state.user && state.user.email) {
    const key = state.user.email.toLowerCase();
    const existing = store.accounts[key] || {};
    store.accounts[key] = {
      ...existing,
      user: state.user,
      setup: state.setup,
      feeContributions: state.feeContributions,
      transactions: state.transactions
    };
    store.sessionEmail = key;
  } else {
    store.sessionEmail = null;
  }
  saveStore();
  if (FIREBASE_ENABLED && auth && auth.currentUser && db) {
    db.collection("users").doc(auth.currentUser.uid).set({
      user: state.user,
      setup: state.setup,
      feeContributions: state.feeContributions,
      transactions: state.transactions,
      updatedAt: new Date().toISOString()
    }, { merge: true }).catch(() => {});
  }
}

async function syncFromCloud(uid) {
  if (!FIREBASE_ENABLED || !db) return;
  try {
    const doc = await db.collection("users").doc(uid).get();
    if (doc.exists) {
      const d = doc.data();
      if (d.setup) state.setup = d.setup;
      if (d.feeContributions) state.feeContributions = d.feeContributions;
      if (Array.isArray(d.transactions)) {
        const localIds = new Set(state.transactions.map(t => Number(t.id)));
        const cloudTxs = d.transactions.map(t => ({ ...t, cat: migrateCategory(t.cat) }));
        const merged = [...cloudTxs];
        state.transactions.forEach(t => {
          if (!localIds.has(Number(t.id)) && !cloudTxs.some(ct => Number(ct.id) === Number(t.id))) {
            merged.push(t);
          }
        });
        state.transactions = merged;
      }
      saveState();
    }
  } catch (e) {}
}

function parseMoney(val) {
  if (typeof val === "number") return Math.max(0, Math.round(val));
  const digits = String(val || "").replace(/[^\d]/g, "");
  return digits ? parseInt(digits, 10) : 0;
}

function formatThousand(n) {
  const num = parseMoney(n);
  return num > 0 ? num.toLocaleString("id-ID") : "";
}

function rp(n) {
  const num = Math.round(Number(n) || 0);
  const sign = num < 0 ? "-" : "";
  return sign + "Rp " + Math.abs(num).toLocaleString("id-ID");
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function yesterdayStr() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function currentMonthStr() {
  return todayStr().slice(0, 7);
}

// ---- Hapus / Reset Transaksi ----
function deleteTransactionById(id) {
  const numId = Number(id);
  const target = state.transactions.find(t => Number(t.id) === numId);
  if (!target) return;
  if (!confirm(`Hapus transaksi "${target.note}" (${rp(target.amt)})?`)) return;
  state.transactions = state.transactions.filter(t => Number(t.id) !== numId);
  recalculateAnomalies();
  saveState();
  showAlert(`Transaksi "${target.note}" dihapus. Silakan tulis ulang bila perlu.`, "highlight-teal");
  const activeSec = document.querySelector(".screen:not([hidden])");
  if (activeSec) {
    if (activeSec.id === "page-catat") renderCatat();
    if (activeSec.id === "page-riwayat") renderRiwayat();
    if (activeSec.id === "page-tabungan") renderTabungan();
  }
}

function resetAllTransactions() {
  if (!state.transactions.length) return showAlert("Belum ada transaksi untuk direset.");
  if (!confirm("Hapus SEMUA riwayat transaksi yang tersimpan agar bisa ditulis ulang dari awal?")) return;
  state.transactions = [];
  saveState();
  showAlert("Semua transaksi berhasil direset. Kamu bisa menulis ulang transaksi baru.", "highlight-teal");
  const activeSec = document.querySelector(".screen:not([hidden])");
  if (activeSec && activeSec.id === "page-riwayat") renderRiwayat();
  if (activeSec && activeSec.id === "page-catat") renderCatat();
}

function resetCurrentInputFields() {
  document.getElementById("catat-cepat-input").value = "";
  document.getElementById("manual-note").value = "";
  document.getElementById("manual-amt").value = "";
  document.getElementById("manual-date").value = todayStr();
  manualCat = "Kebutuhan";
  document.querySelectorAll("#manual-cat-chips .cat-chip").forEach(c => {
    c.classList.toggle("active", c.dataset.cat === "Kebutuhan");
  });
  pendingBatch = null;
  updateCepatPreview();
  showAlert("Form input transaksi dikosongkan. Silakan tulis ulang.", "highlight-teal");
}

// ---- Logika Dana Wajib (Terpisah & Cicil) ----
function totalFeesTarget() {
  if (!state.setup || !state.setup.fees) return 0;
  return Object.values(state.setup.fees).reduce((a, b) => a + parseMoney(b), 0);
}

function feeCollected(feeName) {
  return parseMoney((state.feeContributions && state.feeContributions[feeName]) || 0);
}

function totalFeesCollected() {
  return FEES_META.reduce((s, f) => s + feeCollected(f.name), 0);
}

// ---- Logika Sisa Saku Bersih (DI LUAR DANA WAJIB) & Rumus 50 / 30 / 20 ----
function sakuBulanan() {
  return state.setup ? parseMoney(state.setup.saku) : 0;
}

function net() {
  if (!state.setup) return 0;
  return Math.max(0, sakuBulanan() - totalFeesTarget());
}

function limitHarian() {
  return Math.max(0, Math.round(net() / currentDaysInMonth()));
}

function target503020Monthly() {
  const base = net();
  return {
    Kebutuhan: Math.round(base * RULE_RATIOS.Kebutuhan),
    Keinginan: Math.round(base * RULE_RATIOS.Keinginan),
    Tabungan: Math.round(base * RULE_RATIOS.Tabungan)
  };
}

function target503020Daily() {
  const m = target503020Monthly();
  const days = currentDaysInMonth();
  return {
    Kebutuhan: Math.round(m.Kebutuhan / days),
    Keinginan: Math.round(m.Keinginan / days),
    Tabungan: Math.round(m.Tabungan / days)
  };
}

function spentOn(dateStr) {
  return state.transactions
    .filter(t => t.tx_date === dateStr && isOutflowTx(t))
    .reduce((s, t) => s + parseMoney(t.amt), 0);
}

function categorySpentOnDate(cat, dateStr) {
  return state.transactions
    .filter(t => t.tx_date === dateStr && t.cat === cat)
    .reduce((s, t) => s + parseMoney(t.amt), 0);
}

function monthTransactions(ymPrefix) {
  const ym = ymPrefix || currentMonthStr();
  return state.transactions.filter(t => (t.tx_date || "").startsWith(ym));
}

function weekTransactions() {
  const d6 = new Date();
  d6.setDate(d6.getDate() - 6);
  const d6Str = `${d6.getFullYear()}-${String(d6.getMonth() + 1).padStart(2, "0")}-${String(d6.getDate()).padStart(2, "0")}`;
  return state.transactions.filter(t => t.tx_date >= d6Str && t.tx_date <= todayStr());
}

function categorySpentInMonth(cat, ymPrefix) {
  return monthTransactions(ymPrefix)
    .filter(t => t.cat === cat)
    .reduce((s, t) => s + parseMoney(t.amt), 0);
}

function totalTabunganBalance() {
  return state.transactions.reduce((sum, t) => {
    if (t.cat === "Tabungan") {
      return sum + (t.isWithdrawal ? -parseMoney(t.amt) : parseMoney(t.amt));
    }
    return sum;
  }, 0);
}

function balance() {
  const spent = monthTransactions().filter(isOutflowTx).reduce((s, t) => s + parseMoney(t.amt), 0);
  return net() - spent;
}

function avg7() {
  const recent = weekTransactions().filter(isOutflowTx);
  if (!recent.length) return 0;
  const sum = recent.reduce((s, t) => s + parseMoney(t.amt), 0);
  return sum / 7;
}

function forecastDate() {
  const a = avg7();
  if (a === 0 || monthTransactions().length < 2) return null;
  const daysLeft = Math.max(0, Math.floor(balance() / a));
  const target = new Date();
  target.setDate(target.getDate() + daysLeft);
  return target;
}

function anomaly(cat, amt) {
  const same = state.transactions.filter(t => t.cat === cat && !t.isWithdrawal);
  if (same.length < 2) return null;
  const avg = same.reduce((s, t) => s + parseMoney(t.amt), 0) / same.length;
  return amt > 2 * avg ? Math.round(avg) : null;
}

function recalculateAnomalies() {
  state.transactions.forEach(t => {
    if (t.isWithdrawal) { t.anom = 0; return; }
    const others = state.transactions.filter(x => x.id !== t.id && x.cat === t.cat && !x.isWithdrawal);
    if (others.length < 2) { t.anom = 0; return; }
    const avg = others.reduce((s, x) => s + parseMoney(x.amt), 0) / others.length;
    t.anom = parseMoney(t.amt) > 2 * avg ? 1 : 0;
  });
}

// ---- Parser Transaksi Cepat ----
function detectCategory(text) {
  const t = text.toLowerCase();
  if (/\b(nabung|tabung|tabungan|celengan|simpan|deposito|reksadana|emas|investasi)\b/.test(t)) return "Tabungan";
  if (/\b(jajan|boba|kopi|es|snack|cemilan|nongkrong|nongki|cafe|kafe|game|topup|skin|baju|kaos|sepatu|aksesoris|hiburan|nonton|bioskop|netflix|spotify|tiket|hadiah|kado|jalan)\b/.test(t)) return "Keinginan";
  return "Kebutuhan";
}

function extractAmountFromChunk(chunk) {
  const lower = chunk.toLowerCase();
  const regex = /(?:rp\s*)?(\d{1,3}(?:\.\d{3})+|\d+(?:[.,]\d+)?)\s*(rb|ribu|k|jt|juta)?/gi;
  let match;
  let bestAmt = 0;
  while ((match = regex.exec(lower)) !== null) {
    const rawNum = match[1];
    const unit = match[2] || "";
    const isThousandFormatted = /^\d{1,3}(\.\d{3})+$/.test(rawNum);
    let num = isThousandFormatted
      ? parseFloat(rawNum.replace(/\./g, ""))
      : parseFloat(rawNum.replace(",", "."));
    if (["rb", "ribu", "k"].includes(unit)) num *= 1000;
    else if (["jt", "juta"].includes(unit)) num *= 1000000;
    else if (!isThousandFormatted && num < 100) continue;
    const rounded = Math.max(0, Math.round(num));
    if (rounded > 0) { bestAmt = rounded; break; }
  }
  return bestAmt;
}

function cleanNoteText(chunk) {
  let cleaned = chunk
    .replace(/(?:rp\s*)?(?:\d{1,3}(?:\.\d{3})+|\d+(?:[.,]\d+)?)\s*(?:rb|ribu|k|jt|juta)?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) cleaned = chunk.trim();
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function parseFastTransactions(rawText) {
  if (!rawText || !rawText.trim()) return [];
  const rawChunks = rawText.split(/\n+|,|;|\+|\bdan\b|\bsama\b/i).map(s => s.trim()).filter(Boolean);
  const results = [];
  rawChunks.forEach(chunk => {
    const amt = extractAmountFromChunk(chunk);
    if (amt > 0) results.push({ note: cleanNoteText(chunk), cat: detectCategory(chunk), amt, raw: chunk });
  });
  return results;
}

function attachMoneyFormat(el, onInputCb) {
  el.addEventListener("input", () => {
    const rawDigits = el.value.replace(/[^\d]/g, "");
    el.value = rawDigits === "" ? "" : parseInt(rawDigits, 10).toLocaleString("id-ID");
    if (onInputCb) onInputCb();
  });
}

function bindStaticMoneyInputs() {
  document.querySelectorAll(".money-input").forEach(inp => {
    attachMoneyFormat(inp, () => {
      if (inp.id === "setup-saku" || inp.classList.contains("fee-input")) updateSetup1Preview();
    });
  });
}

// ---- Router ----
const ALL_PAGES = ["login", "register", "lobby", "setup1", "setup2", "beranda", "catat", "periksa", "riwayat", "statistik", "dana", "tabungan"];
const APP_PAGES = ["beranda", "catat", "periksa", "riwayat", "statistik", "dana", "tabungan"];

function showAlert(msg, type = "warn-orange") {
  document.getElementById("alert-box").innerHTML = msg ? `<div class="card ${type}">${esc(msg)}</div>` : "";
}

function go(page) {
  showAlert("");
  if (!state.user && !["login", "register"].includes(page)) page = "login";
  if (state.user && !state.setup && !["lobby", "setup1", "setup2"].includes(page)) page = "lobby";

  ALL_PAGES.forEach(p => { document.getElementById("page-" + p).hidden = p !== page; });
  const inMainApp = APP_PAGES.includes(page);
  document.getElementById("topbar").hidden = !inMainApp;
  document.getElementById("bottom-nav").hidden = !inMainApp;

  if (inMainApp) {
    document.getElementById("topbar-sub").textContent = page.toUpperCase();
    document.querySelectorAll("#bottom-nav a").forEach(a => {
      const activeTab = page === "periksa" ? "catat" : (["dana", "tabungan"].includes(page) ? "beranda" : page);
      a.classList.toggle("on", a.dataset.page === activeTab);
    });
  }

  if (page === "lobby") renderLobby();
  if (page === "setup1") renderSetup1();
  if (page === "setup2") renderSetup2();
  if (page === "beranda") renderBeranda();
  if (page === "catat") renderCatat();
  if (page === "periksa") renderPeriksa();
  if (page === "riwayat") renderRiwayat();
  if (page === "statistik") renderStatistik();
  if (page === "dana") renderDana();
  if (page === "tabungan") renderTabungan();
  window.scrollTo(0, 0);
}

// ---- Render ----
function renderLobby() {
  const u = state.user || { name: "Ahmad Fauzi", email: "ahmad@email.com" };
  document.getElementById("lobby-welcome").innerHTML = `Ahlan,<br>${esc(u.name)}`;
  document.getElementById("lobby-meta").textContent = `${u.email}`;
}

function updateSetup1Preview() {
  const saku = parseMoney(document.getElementById("setup-saku").value);
  let sumFee = 0;
  document.querySelectorAll(".fee-input").forEach(inp => { sumFee += parseMoney(inp.value); });
  const sisa = Math.max(0, saku - sumFee);
  const daily = Math.round(sisa / currentDaysInMonth());

  document.getElementById("setup1-net-saku").textContent = rp(sisa);
  document.getElementById("setup1-daily").innerHTML = `${rp(daily)} <small>/ hari</small>`;
  document.getElementById("setup1-rule-strip").innerHTML = `
    <span>50% Kebutuhan: <strong>${rp(Math.round(sisa * 0.50))}</strong></span>
    <span>30% Keinginan: <strong>${rp(Math.round(sisa * 0.30))}</strong></span>
    <span>20% Tabungan: <strong>${rp(Math.round(sisa * 0.20))}</strong></span>
  `;
}

function renderSetup1() {
  if (state.setup) {
    document.getElementById("setup-saku").value = formatThousand(state.setup.saku);
    document.querySelectorAll(".fee-input").forEach(inp => {
      const k = inp.dataset.fee;
      if (state.setup.fees[k] !== undefined) inp.value = formatThousand(state.setup.fees[k]);
    });
  }
  updateSetup1Preview();
}

function renderSetup2() {
  if (!draftSetup) return go("setup1");
  const sumFee = Object.values(draftSetup.fees).reduce((a, b) => a + parseMoney(b), 0);
  const sisa = Math.max(0, draftSetup.saku - sumFee);
  const daily = Math.round(sisa / currentDaysInMonth());

  document.getElementById("setup2-total-fee").textContent = rp(sumFee);
  document.getElementById("setup2-checklist").innerHTML = FEES_META.map(f => `
    <div class="fee-item">
      <strong>${f.ico} ${f.name}</strong>
      <strong>${rp(draftSetup.fees[f.name] || 0)}</strong>
    </div>
  `).join("");

  document.getElementById("setup2-budget-rule").innerHTML = `
    <div class="mute-xs">SISA SAKU BERSIH (${rp(sisa)}) &rarr; 50 / 30 / 20</div>
    <div class="big-num teal" style="margin:6px 0">${rp(daily)} <small>/ hari</small></div>
    <div class="formula-box">
      Kebutuhan (50%): <strong>${rp(Math.round(sisa * 0.50 / 30))}/hari</strong> • Keinginan (30%): <strong>${rp(Math.round(sisa * 0.30 / 30))}/hari</strong> • Tabungan (20%): <strong>${rp(Math.round(sisa * 0.20 / 30))}/hari</strong>
    </div>
  `;
}

function renderHome503020Grid() {
  const isDaily = homeRuleView === "harian";
  document.getElementById("btn-rule-harian").classList.toggle("active", isDaily);
  document.getElementById("btn-rule-bulanan").classList.toggle("active", !isDaily);

  const targets = isDaily ? target503020Daily() : target503020Monthly();
  document.getElementById("home-rule-sub").textContent = isDaily
    ? "Jatah harian dari sisa saku bersih (tanpa Dana Wajib)"
    : "Target bulanan dari sisa saku bersih (tanpa Dana Wajib)";

  const gridEl = document.getElementById("home-503020-grid");
  gridEl.innerHTML = CATS.map(cat => {
    const target = targets[cat] || 0;
    const used = isDaily ? categorySpentOnDate(cat, todayStr()) : categorySpentInMonth(cat);
    const pct = target > 0 ? Math.min(100, Math.round((used / target) * 100)) : 0;
    const isOver = cat !== "Tabungan" && used > target && target > 0;
    const fillCls = isOver ? "over" : (cat === "Tabungan" ? "blue-fill" : "");
    return `
      <div class="rule-tile">
        <div class="rule-tile-top">
          <span>${cat}</span>
          <span>${Math.round(RULE_RATIOS[cat] * 100)}%</span>
        </div>
        <div class="rule-tile-amt">${rp(target)}</div>
        <div class="prog-track" style="height:6px;margin:2px 0"><i class="${fillCls}" style="width:${pct}%"></i></div>
        <div class="rule-tile-sub">Terpakai ${rp(used)}</div>
      </div>
    `;
  }).join("");
}

function renderBeranda() {
  const firstName = (state.user && state.user.name) ? state.user.name.split(" ")[0] : "Mahad";
  document.getElementById("home-greeting").textContent = `Halo, ${firstName} 👋`;

  const lim = limitHarian();
  const sp = spentOn(todayStr());
  const pct = lim > 0 ? Math.round((sp / lim) * 100) : 0;
  const rem = lim - sp;

  document.getElementById("home-limit").textContent = rp(lim);
  const bar = document.getElementById("home-prog-bar");
  bar.style.width = `${Math.min(100, pct)}%`;
  bar.classList.toggle("over", sp > lim);
  document.getElementById("home-used-txt").textContent = `Terpakai ${pct}% (${rp(sp)})`;
  document.getElementById("home-rem-txt").textContent = rem >= 0 ? `sisa ${rp(rem)}` : `lewat ${rp(Math.abs(rem))}`;

  const warnBox = document.getElementById("home-warn-banner");
  if (lim > 0 && sp >= 0.6 * lim) {
    warnBox.hidden = false;
    document.getElementById("home-warn-text").textContent = rem >= 0
      ? `Sisa limit hari ini ${rp(rem)}.`
      : `Lewat limit ${rp(Math.abs(rem))}.`;
  } else {
    warnBox.hidden = true;
  }

  renderHome503020Grid();

  document.getElementById("home-tabungan-amt").textContent = rp(totalTabunganBalance());
  document.getElementById("home-tabungan-sub").textContent = `Target ${rp(target503020Monthly().Tabungan)}/bln`;

  const dTarget = totalFeesTarget();
  const dCol = totalFeesCollected();
  const dPct = dTarget > 0 ? Math.min(100, Math.round((dCol / dTarget) * 100)) : 0;
  document.getElementById("home-locked-amt").textContent = `${rp(dCol)} / ${rp(dTarget)}`;
  document.getElementById("home-dana-bar").style.width = `${dPct}%`;
}

function setCatatMode(mode) {
  catatMode = mode;
  document.getElementById("tab-mode-cepat").classList.toggle("active", mode === "cepat");
  document.getElementById("tab-mode-manual").classList.toggle("active", mode === "manual");
  document.getElementById("form-catat-cepat").hidden = mode !== "cepat";
  document.getElementById("form-catat-manual").hidden = mode !== "manual";
  document.getElementById("catat-mode-badge").textContent = mode === "cepat" ? "CEPAT" : "MANUAL";
}

function updateCepatPreview() {
  const raw = document.getElementById("catat-cepat-input").value;
  const items = parseFastTransactions(raw);
  const total = items.reduce((s, it) => s + it.amt, 0);
  document.getElementById("cepat-count").textContent = items.length;
  document.getElementById("cepat-total-amt").textContent = rp(total);
  const listEl = document.getElementById("cepat-detected-list");
  if (!items.length) {
    listEl.innerHTML = `<div class="mute-xs">Ketik transaksi di atas untuk melihat rincian...</div>`;
    return;
  }
  listEl.innerHTML = items.map(it => {
    const cls = it.cat === "Keinginan" ? "keinginan" : (it.cat === "Tabungan" ? "tabungan" : "");
    return `<div class="det-item"><div><span class="det-cat-pill ${cls}">${esc(it.cat)}</span><strong>${esc(it.note)}</strong></div><strong>${rp(it.amt)}</strong></div>`;
  }).join("");
}

function renderCatat() {
  setCatatMode(catatMode);
  const dInp = document.getElementById("manual-date");
  if (dInp && !dInp.value) dInp.value = todayStr();
  updateCepatPreview();
  const todayList = state.transactions.filter(t => t.tx_date === todayStr()).reverse();
  const sumToday = todayList.reduce((s, t) => s + parseMoney(t.amt), 0);
  document.getElementById("catat-today-sum").textContent = `${todayList.length} • ${rp(sumToday)}`;
  const listBox = document.getElementById("catat-today-list");
  if (!todayList.length) {
    listBox.innerHTML = `<div class="mute-sm">Belum ada transaksi hari ini.</div>`;
    return;
  }
  listBox.innerHTML = todayList.map(t => `
    <div class="tx-row">
      <div><strong>${esc(t.note)}</strong><div class="mute-xs">${esc(t.cat)} • ${esc(t.tx_time.slice(0, 5))}</div></div>
      <div class="tx-right-group">
        <div class="tx-amt ${t.cat === "Tabungan" && !t.isWithdrawal ? "save" : ""}">${t.cat === "Tabungan" && !t.isWithdrawal ? "+" : "-"}${rp(t.amt)}</div>
        <button type="button" class="btn-del-mini" data-del-tx="${t.id}">Hapus</button>
      </div>
    </div>
  `).join("");
}

function recalcPeriksaSummary() {
  if (!pendingBatch) return;
  const cards = document.querySelectorAll(".periksa-item-card");
  let total = 0, anomMsgs = [];
  cards.forEach(card => {
    const cat = card.querySelector(".p-cat").value;
    const amt = parseMoney(card.querySelector(".p-amt").value);
    const note = card.querySelector(".p-note").value.trim() || cat;
    total += amt;
    const warnAvg = anomaly(cat, amt);
    if (warnAvg !== null && amt > 0) anomMsgs.push(`${note} (${rp(amt)}) > 2x rata-rata ${cat} (${rp(warnAvg)})`);
  });
  document.getElementById("periksa-total-count").textContent = `Total (${cards.length} item)`;
  document.getElementById("periksa-total-amt").textContent = rp(total);
  const anomBox = document.getElementById("periksa-anom-box");
  if (anomMsgs.length) { anomBox.hidden = false; document.getElementById("periksa-anom-text").textContent = anomMsgs.join(" • "); }
  else anomBox.hidden = true;
}

function renderPeriksa() {
  if (!pendingBatch || !pendingBatch.items.length) return go("catat");
  document.getElementById("periksa-mode-badge").textContent = pendingBatch.mode === "cepat" ? "Transaksi Cepat" : "Manual";
  document.getElementById("periksa-quote").textContent = `"${pendingBatch.rawInput}"`;
  document.getElementById("periksa-date-badge").textContent = pendingBatch.txDate === todayStr() ? "Hari ini" : pendingBatch.txDate;
  const container = document.getElementById("periksa-items-container");
  container.innerHTML = pendingBatch.items.map((it, idx) => `
    <div class="card periksa-item-card" data-idx="${idx}">
      <div class="row-between"><span class="pill-grey">ITEM #${idx + 1}</span>${pendingBatch.items.length > 1 ? `<button type="button" class="btn-del-mini" data-del-idx="${idx}">Hapus</button>` : ""}</div>
      <label>Keterangan</label><input class="p-note" value="${esc(it.note)}" required>
      <div class="grid-2">
        <div><label>Kategori</label><select class="p-cat">${CATS.map(c => `<option value="${c}" ${c === it.cat ? "selected" : ""}>${c}</option>`).join("")}</select></div>
        <div><label>Nominal (Rp)</label><input class="p-amt" type="text" inputmode="numeric" value="${formatThousand(it.amt)}" required></div>
      </div>
    </div>
  `).join("");
  container.querySelectorAll(".p-amt").forEach(inp => attachMoneyFormat(inp, recalcPeriksaSummary));
  container.querySelectorAll(".p-cat, .p-note").forEach(el => el.addEventListener("change", recalcPeriksaSummary));
  container.querySelectorAll("[data-del-idx]").forEach(btn => {
    btn.addEventListener("click", () => { pendingBatch.items.splice(parseInt(btn.dataset.delIdx, 10), 1); if (!pendingBatch.items.length) return go("catat"); renderPeriksa(); });
  });
  recalcPeriksaSummary();
}

function renderCalendar() {
  const ym = `${calYear}-${String(calMonth + 1).padStart(2, "0")}`;
  document.getElementById("cal-month-label").textContent = `${MONTH_NAMES[calMonth]} ${calYear}`;
  const firstDay = new Date(calYear, calMonth, 1).getDay();
  const offset = (firstDay + 6) % 7;
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const today = todayStr();
  const datesWithTx = new Set(state.transactions.filter(t => (t.tx_date || "").startsWith(ym)).map(t => t.tx_date));
  let html = "";
  for (let i = 0; i < offset; i++) html += `<div class="cal-cell empty"></div>`;
  for (let d = 1; d <= daysInMonth; d++) {
    const dStr = `${ym}-${String(d).padStart(2, "0")}`;
    const cls = ["cal-cell"];
    if (dStr === today) cls.push("today");
    if (dStr === calSelectedDate) cls.push("selected");
    const dot = datesWithTx.has(dStr) ? `<span class="cal-dot"></span>` : "";
    html += `<button type="button" class="${cls.join(" ")}" data-date="${dStr}">${d}${dot}</button>`;
  }
  document.getElementById("cal-grid").innerHTML = html;
  const info = document.getElementById("cal-selected-info");
  const clearBtn = document.getElementById("cal-clear-day");
  if (calSelectedDate) { info.textContent = `Tanggal dipilih: ${calSelectedDate}`; clearBtn.hidden = false; }
  else { info.textContent = `Menampilkan seluruh ${MONTH_NAMES[calMonth]} ${calYear}`; clearBtn.hidden = true; }
}

function renderRiwayatTowerChart(ym, monthTx, filter) {
  const wrap = document.getElementById("riwayat-tower-chart");
  const maxLbl = document.getElementById("riw-tower-max-label");
  const subLbl = document.getElementById("riw-tower-sub");
  if (!wrap) return;

  let filteredForTower = [...monthTx];
  if (filter === "Janggal") filteredForTower = filteredForTower.filter(t => t.anom === 1);
  else if (CATS.includes(filter)) filteredForTower = filteredForTower.filter(t => t.cat === filter);

  const dailyMap = {};
  filteredForTower.forEach(t => {
    const isOutflow = !(t.cat === "Tabungan" && !t.isWithdrawal);
    if (!isOutflow) return;
    const d = t.tx_date || "";
    if (d.startsWith(ym)) {
      dailyMap[d] = (dailyMap[d] || 0) + parseMoney(t.amt);
    }
  });

  const totalDays = getDaysInMonth(calYear, calMonth);
  const sortedDays = [];
  for (let d = 1; d <= totalDays; d++) {
    const dStr = `${ym}-${String(d).padStart(2, "0")}`;
    sortedDays.push([dStr, dailyMap[dStr] || 0]);
  }
  const hasAny = sortedDays.some(([, v]) => v > 0);
  if (!hasAny) {
    if (maxLbl) maxLbl.textContent = "Max: Rp 0";
    if (subLbl) subLbl.textContent = `Belum ada uang keluar tercatat pada ${MONTH_NAMES[calMonth]} ${calYear}`;
    wrap.innerHTML = `<div class="mute-xs" style="margin:auto">Belum ada data pengeluaran harian pada bulan ini.</div>`;
    return;
  }

  const maxVal = Math.max(...sortedDays.map(([, v]) => v), 1);
  const lim = typeof limitHarian === "function" ? limitHarian() : 0;
  if (maxLbl) maxLbl.textContent = `Max: ${rp(maxVal)}`;
  if (subLbl) subLbl.textContent = `Klik menara tanggal untuk memfilter transaksi (${MONTH_NAMES[calMonth]} ${calYear})`;

  wrap.innerHTML = sortedDays.map(([dateStr, amt]) => {
    const pct = amt > 0 ? Math.max(10, Math.round((amt / maxVal) * 100)) : 3;
    const dayNum = dateStr.slice(-2);
    const overCls = lim > 0 && amt > lim ? " over-limit" : "";
    const activeCls = calSelectedDate === dateStr ? " active-day" : "";
    const emptyCls = amt === 0 ? " is-empty" : "";
    const shortAmt = amt === 0 ? "" : (amt >= 1000000 ? `${(amt / 1000000).toFixed(1)}jt` : (amt >= 1000 ? `${Math.round(amt / 1000)}rb` : String(amt)));
    return `
      <div class="tower-col" title="${dateStr}: Keluar ${rp(amt)}">
        <span class="tower-val-top">${shortAmt}</span>
        <button type="button" class="tower-bar-btn${overCls}${activeCls}${emptyCls}" data-tower-date="${dateStr}" style="height:${pct}%" aria-label="Tanggal ${dateStr}, keluar ${rp(amt)}"></button>
        <span class="tower-date-lbl">${dayNum}</span>
      </div>
    `;
  }).join("");
}

function renderRiwayat() {
  renderCalendar();
  const ym = `${calYear}-${String(calMonth + 1).padStart(2, "0")}`;
  const activeBtn = document.querySelector("#riwayat-filters .cat-chip.active");
  const filter = activeBtn ? activeBtn.dataset.filter : "";
  const mTx = monthTransactions(ym);
  renderRiwayatTowerChart(ym, mTx, filter);
  let baseTx = calSelectedDate ? state.transactions.filter(t => t.tx_date === calSelectedDate) : mTx;
  document.getElementById("riw-period-label").textContent = calSelectedDate ? `TANGGAL ${calSelectedDate}` : `${MONTH_NAMES[calMonth].toUpperCase()} ${calYear}`;
  document.getElementById("riw-month-total").textContent = rp(baseTx.filter(isOutflowTx).reduce((s, t) => s + parseMoney(t.amt), 0));
  document.getElementById("riw-anom-count").textContent = `${baseTx.filter(t => t.anom === 1).length} TINGGI`;
  let rows = [...baseTx].reverse();
  if (filter === "Janggal") rows = rows.filter(t => t.anom === 1);
  else if (CATS.includes(filter)) rows = rows.filter(t => t.cat === filter);
  const container = document.getElementById("riwayat-grouped");
  if (!rows.length) { container.innerHTML = `<div class="card mute-sm">Tidak ada transaksi pada periode ini.</div>`; return; }
  const groups = {};
  rows.forEach(t => {
    const label = t.tx_date === todayStr() ? "Hari Ini" : (t.tx_date === yesterdayStr() ? "Kemarin" : t.tx_date);
    if (!groups[label]) groups[label] = [];
    groups[label].push(t);
  });
  container.innerHTML = Object.entries(groups).map(([label, items]) => `
    <div class="row-between" style="margin:12px 0 6px"><strong>${esc(label)}</strong><span class="mute-xs">${rp(items.reduce((s, i) => s + parseMoney(i.amt), 0))}</span></div>
    <div class="card">${items.map(t => `
      <div class="tx-row">
        <div><strong>${esc(t.note)}</strong> ${t.anom ? '<span class="badge-high">TINGGI</span>' : ""}<div class="mute-xs">${esc(t.tx_time.slice(0, 5))} • ${esc(t.cat)}</div></div>
        <div class="tx-right-group">
          <div class="tx-amt ${t.anom ? "bad" : (t.cat === "Tabungan" && !t.isWithdrawal ? "save" : "")}">${t.cat === "Tabungan" && !t.isWithdrawal ? "+" : "-"}${rp(t.amt)}</div>
          <button type="button" class="btn-del-mini" data-del-tx="${t.id}">Hapus</button>
        </div>
      </div>`).join("")}</div>
  `).join("");
}

function renderDonutSvg(txList) {
  const total = txList.reduce((s, t) => s + parseMoney(t.amt), 0);
  document.getElementById("stat-donut-total").textContent = rp(total);
  const sums = CATS.map(c => ({ cat: c, val: txList.filter(t => t.cat === c).reduce((s, t) => s + parseMoney(t.amt), 0), color: CAT_COLORS[c] }));
  const r = 42, circ = 2 * Math.PI * r;
  let offset = 0;
  const circles = total > 0
    ? sums.filter(x => x.val > 0).map(x => {
        const dash = (x.val / total) * circ;
        const svgCircle = `<circle cx="60" cy="60" r="${r}" fill="none" stroke="${x.color}" stroke-width="18" stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 60 60)"/>`;
        offset += dash;
        return svgCircle;
      }).join("")
    : `<circle cx="60" cy="60" r="${r}" fill="none" stroke="#E2E8F0" stroke-width="18"/>`;
  const legendHtml = sums.map(x => `<div class="legend-row"><div class="legend-left"><span class="legend-dot" style="background:${x.color}"></span><strong>${x.cat}</strong></div><span class="mute-xs">${total > 0 ? Math.round((x.val / total) * 100) : 0}% • ${rp(x.val)}</span></div>`).join("");
  return `<svg viewBox="0 0 120 120" class="donut-svg">${circles}<text x="60" y="57" text-anchor="middle" font-size="9.5" fill="#5A6B80" font-weight="600">${statPeriod === "mingguan" ? "7 HARI" : "BULAN INI"}</text><text x="60" y="72" text-anchor="middle" font-size="11" fill="#1E3A5F" font-weight="800">${total > 0 ? "100%" : "0%"}</text></svg><div class="donut-legend">${legendHtml}</div>`;
}

function renderTrendProjectionSvg() {
  const startNet = net();
  const now = new Date();
  const year = now.getFullYear(), month = now.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const currentDay = now.getDate();
  const mTx = monthTransactions();
  const cumSpentByDay = [];
  let runningSpent = 0;
  for (let d = 1; d <= currentDay; d++) {
    const dStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    runningSpent += mTx.filter(t => t.tx_date === dStr && isOutflowTx(t)).reduce((s, t) => s + parseMoney(t.amt), 0);
    cumSpentByDay.push({ day: d, bal: startNet - runningSpent });
  }
  const pace = avg7() > 0 ? avg7() : (runningSpent / Math.max(1, currentDay));
  const currentBal = startNet - runningSpent;
  const projPoints = [{ day: currentDay, bal: currentBal }];
  for (let d = currentDay + 1; d <= daysInMonth; d++) projPoints.push({ day: d, bal: Math.round(currentBal - pace * (d - currentDay)) });
  const endBal = projPoints[projPoints.length - 1].bal;
  document.getElementById("stat-proj-end").textContent = `Proyeksi akhir: ${rp(endBal)}`;
  document.getElementById("stat-proj-end").className = endBal >= 0 ? "teal-xs" : "orange-xs";
  const allVals = [...cumSpentByDay.map(p => p.bal), ...projPoints.map(p => p.bal), 0];
  const maxV = Math.max(...allVals, 10000), minV = Math.min(...allVals, 0), span = Math.max(1, maxV - minV);
  const w = 310, h = 112;
  const xAt = day => ((day - 1) / Math.max(1, daysInMonth - 1)) * w;
  const yAt = val => h - ((val - minV) / span) * (h - 16) - 8;
  const actualPoly = cumSpentByDay.map(p => `${xAt(p.day).toFixed(1)},${yAt(p.bal).toFixed(1)}`).join(" ");
  const projPoly = projPoints.map(p => `${xAt(p.day).toFixed(1)},${yAt(p.bal).toFixed(1)}`).join(" ");
  const lastActual = cumSpentByDay[cumSpentByDay.length - 1], lastProj = projPoints[projPoints.length - 1];
  const projColor = endBal >= 0 ? "#E76F51" : "#DC2626";
  return `<svg viewBox="0 0 ${w} ${h}" class="trend-svg"><line x1="0" y1="${yAt(0).toFixed(1)}" x2="${w}" y2="${yAt(0).toFixed(1)}" stroke="#CBD5E1" stroke-width="1" stroke-dasharray="3,3"/>${cumSpentByDay.length > 0 ? `<polyline fill="none" stroke="#2A9D8F" stroke-width="2.6" points="${actualPoly}"/>` : ""}${projPoints.length > 1 ? `<polyline fill="none" stroke="${projColor}" stroke-width="2.4" stroke-dasharray="5,4" points="${projPoly}"/>` : ""}${lastActual ? `<circle cx="${xAt(lastActual.day).toFixed(1)}" cy="${yAt(lastActual.bal).toFixed(1)}" r="4" fill="#1E3A5F"/>` : ""}<circle cx="${xAt(lastProj.day).toFixed(1)}" cy="${yAt(lastProj.bal).toFixed(1)}" r="4" fill="${projColor}"/></svg><div class="chart-axis-labels"><span>Tgl 1 (${rp(startNet)})</span><span>Hari ini (Tgl ${currentDay})</span><span>Tgl ${daysInMonth}</span></div>`;
}

function renderStatistik() {
  document.getElementById("tab-stat-mingguan").classList.toggle("active", statPeriod === "mingguan");
  document.getElementById("tab-stat-bulanan").classList.toggle("active", statPeriod === "bulanan");
  document.getElementById("stat-period-badge").textContent = statPeriod === "mingguan" ? "MINGGUAN" : "BULANAN";
  const lim = limitHarian(), a7 = avg7(), fc = forecastDate(), curBal = balance();
  const activeTx = statPeriod === "mingguan" ? weekTransactions() : monthTransactions();
  const statusPill = document.getElementById("stat-status-pill");
  if (curBal < 0) { statusPill.textContent = "DEFISIT"; statusPill.style.background = "#FEE2E2"; statusPill.style.color = "#B91C1C"; }
  else if (a7 > lim && lim > 0) { statusPill.textContent = "WASPADA"; statusPill.style.background = "#FDECE7"; statusPill.style.color = "#E76F51"; }
  else { statusPill.textContent = "AMAN"; statusPill.style.background = "#E0F5F1"; statusPill.style.color = "#0f5c52"; }
  document.getElementById("stat-forecast-title").textContent = curBal < 0
    ? `Saldo defisit ${rp(Math.abs(curBal))}`
    : (curBal === 0
      ? "Saldo bebas sudah habis"
      : (fc ? `Perkiraan saldo cukup sampai tanggal ${fc.getDate()}` : "Estimasi aman sampai akhir bulan"));
  document.getElementById("stat-forecast-desc").textContent = a7 > 0 ? `Rata-rata ${rp(a7)}/hari vs limit ${rp(lim)}/hari • Sisa saldo bebas ${rp(curBal)}.` : `Sisa saldo bebas ${rp(curBal)} • Catat transaksi untuk melihat prediksi.`;
  document.getElementById("stat-limit-label").textContent = `Limit ${rp(lim)}`;
  document.getElementById("stat-donut-wrap").innerHTML = renderDonutSvg(activeTx);
  document.getElementById("stat-trend-chart").innerHTML = renderTrendProjectionSvg();
  let barsHtml = "";
  if (statPeriod === "mingguan") {
    document.getElementById("stat-bar-title").textContent = "Grafik 7 Hari Terakhir";
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const dStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const lbl = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
      const v = spentOn(dStr), w = lim > 0 ? Math.min(100, Math.round((v / lim) * 100)) : 0;
      barsHtml += `<div class="bar-row"><span class="mute-xs">${lbl}</span><div class="bar-bg"><i class="${v > lim ? "over" : ""}" style="width:${w}%"></i></div><strong class="mute-xs">${rp(v)}</strong></div>`;
    }
  } else {
    document.getElementById("stat-bar-title").textContent = "Grafik Mingguan Bulan Ini";
    const mTx = monthTransactions(currentMonthStr());
    const weeks = [{ label: "Minggu 1", from: 1, to: 7 }, { label: "Minggu 2", from: 8, to: 14 }, { label: "Minggu 3", from: 15, to: 21 }, { label: "Minggu 4+", from: 22, to: 31 }];
    const weekLim = lim * 7;
    weeks.forEach(wk => {
      const v = mTx.filter(t => { const day = parseInt((t.tx_date || "").slice(8, 10), 10); return day >= wk.from && day <= wk.to; }).reduce((s, t) => s + parseMoney(t.amt), 0);
      const w = weekLim > 0 ? Math.min(100, Math.round((v / weekLim) * 100)) : 0;
      barsHtml += `<div class="bar-row"><span class="mute-xs">${wk.label}</span><div class="bar-bg"><i class="${v > weekLim ? "over" : ""}" style="width:${w}%"></i></div><strong class="mute-xs">${rp(v)}</strong></div>`;
    });
  }
  document.getElementById("stat-chart-7d").innerHTML = barsHtml;
}

function renderDana() {
  const totalTarget = totalFeesTarget();
  const totalCol = totalFeesCollected();
  const pct = totalTarget > 0 ? Math.min(100, Math.round((totalCol / totalTarget) * 100)) : 0;

  document.getElementById("dana-total-collected").textContent = rp(totalCol);
  document.getElementById("dana-total-target-lbl").textContent = `Dari target ${rp(totalTarget)}`;
  document.getElementById("dana-prog-pct").textContent = `${pct}%`;
  document.getElementById("dana-prog-bar").style.width = `${pct}%`;

  document.getElementById("dana-cards-list").innerHTML = FEES_META.map(f => {
    const target = parseMoney((state.setup && state.setup.fees[f.name]) || 0);
    const col = feeCollected(f.name);
    const rem = Math.max(0, target - col);
    const fPct = target > 0 ? Math.min(100, Math.round((col / target) * 100)) : 0;
    const isDone = target > 0 && col >= target;
    return `
      <div class="card">
        <div class="row-between">
          <strong>${f.ico} ${f.name}</strong>
          <span class="${isDone ? "pill-teal" : "pill-grey"}">${isDone ? "LUNAS" : `Sisa ${rp(rem)}`}</span>
        </div>
        <div class="row-between" style="margin-top:6px">
          <span class="mute-xs">Terkumpul ${rp(col)} / ${rp(target)}</span>
          <strong class="teal-xs">${fPct}%</strong>
        </div>
        <div class="prog-track" style="height:7px"><i style="width:${fPct}%"></i></div>
        <div style="display:flex;gap:6px;margin-top:10px;flex-wrap:wrap">
          ${!isDone ? `
          <button type="button" class="btn-chip-add" data-quick-fee="${f.name}" data-quick-amt="10000">+10rb</button>
          <button type="button" class="btn-chip-add" data-quick-fee="${f.name}" data-quick-amt="20000">+20rb</button>
          <button type="button" class="btn-chip-add" data-quick-fee="${f.name}" data-quick-amt="${rem}">Lunasi (${rp(rem)})</button>
          ` : `<span class="mute-xs" style="align-self:center">Terpenuhi penuh bulan ini.</span>`}
          ${col > 0 ? `<button type="button" class="btn-del-mini" data-reset-fee="${f.name}">Reset</button>` : ""}
        </div>
      </div>
    `;
  }).join("");
}

function addFeeContribution(feeName, amt) {
  if (amt <= 0) return showAlert("Masukkan nominal setor lebih dari Rp 0.");
  state.feeContributions[feeName] = feeCollected(feeName) + amt;
  saveState();
  renderDana();
  showAlert(`Berhasil menyetor ${rp(amt)} ke ${feeName}!`, "highlight-teal");
}

function resetFeeContribution(feeName) {
  state.feeContributions[feeName] = 0;
  saveState();
  renderDana();
  showAlert(`Catatan setoran ${feeName} telah direset ke Rp 0.`, "highlight-teal");
}

function renderTabungan() {
  const bal = totalTabunganBalance();
  const target = target503020Monthly().Tabungan;
  const pct = target > 0 ? Math.min(100, Math.round((bal / target) * 100)) : 0;
  document.getElementById("tab-total-balance").textContent = rp(bal);
  document.getElementById("tab-target-label").textContent = `Target bulan ini (20%): ${rp(target)}`;
  document.getElementById("tab-target-pct").textContent = `${pct}%`;
  document.getElementById("tab-target-bar").style.width = `${pct}%`;
  const list = state.transactions.filter(t => t.cat === "Tabungan").reverse();
  document.getElementById("tab-history-count").textContent = `${list.length} catatan`;
  const box = document.getElementById("tab-history-list");
  if (!list.length) { box.innerHTML = `<div class="mute-sm">Belum ada setoran atau penarikan tabungan.</div>`; return; }
  box.innerHTML = list.map(t => `
    <div class="tx-row">
      <div><strong>${esc(t.note)}</strong><div class="mute-xs">${esc(t.tx_date)} • ${t.isWithdrawal ? "Tarik Tabungan" : "Setor Tabungan"}</div></div>
      <div class="tx-right-group">
        <div class="tx-amt ${t.isWithdrawal ? "bad" : "save"}">${t.isWithdrawal ? "-" : "+"}${rp(t.amt)}</div>
        <button type="button" class="btn-del-mini" data-del-tx="${t.id}">Hapus</button>
      </div>
    </div>
  `).join("");
}

function addSavingEntry(isWithdrawal) {
  const amt = parseMoney(document.getElementById("tab-amount").value);
  const note = (document.getElementById("tab-note").value || "").trim() || (isWithdrawal ? "Tarik tabungan" : "Setor tabungan");
  if (amt <= 0) return showAlert("Masukkan nominal tabungan lebih dari Rp 0.");
  if (isWithdrawal && amt > totalTabunganBalance()) return showAlert("Nominal penarikan melebihi saldo tabungan.");
  const now = new Date();
  state.transactions.push({
    id: Date.now(), tx_date: todayStr(),
    tx_time: `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:00`,
    cat: "Tabungan", amt, note, isWithdrawal, anom: 0
  });
  saveState();
  document.getElementById("tab-amount").value = "";
  document.getElementById("tab-note").value = "";
  renderTabungan();
  showAlert(isWithdrawal ? `Berhasil menarik tabungan ${rp(amt)}.` : `Berhasil menabung ${rp(amt)}!`, "highlight-teal");
}

// ---- Events ----
document.getElementById("form-login").addEventListener("submit", async e => {
  e.preventDefault();
  const email = document.getElementById("login-id").value.trim().toLowerCase();
  const pass = document.getElementById("login-pass").value;
  if (!email || !pass) return showAlert("Email dan kata sandi wajib diisi.");
  try {
    if (FIREBASE_ENABLED && auth) {
      const cred = await auth.signInWithEmailAndPassword(email, pass);
      store.sessionEmail = email;
      state = loadState();
      state.user = { uid: cred.user.uid, name: cred.user.displayName || email.split("@")[0], email: cred.user.email };
      await syncFromCloud(cred.user.uid);
    } else {
      const acc = store.accounts[email];
      if (!acc || acc.isGuest) {
        return showAlert("Akun belum terdaftar. Silakan klik 'Registrasi Akun' terlebih dahulu atau gunakan Mode Tamu.");
      }
      if (!acc.passHash) {
        return showAlert("Akun ini belum memiliki kata sandi. Silakan daftar ulang lewat menu Registrasi Akun.");
      }
      const inputHash = await hashPassword(pass);
      if (inputHash !== acc.passHash) {
        return showAlert("Kata sandi salah. Periksa kembali kata sandi kamu.");
      }
      store.sessionEmail = email;
      state = loadState();
    }
    saveState();
    document.getElementById("login-pass").value = "";
    go(state.setup ? "beranda" : "lobby");
  } catch (err) { showAlert("Gagal masuk: " + (err.message || "Periksa email & sandi.")); }
});

document.getElementById("btn-guest-mode").addEventListener("click", () => {
  const guestEmail = "tamu@mahadmoney.local";
  if (!store.accounts[guestEmail]) {
    store.accounts[guestEmail] = {
      user: { name: "Pengguna Tamu", email: guestEmail },
      passHash: null,
      isGuest: true,
      ...emptyUserData()
    };
  }
  store.sessionEmail = guestEmail;
  state = loadState();
  saveStore();
  go(state.setup ? "beranda" : "lobby");
});
document.getElementById("btn-to-register").addEventListener("click", () => go("register"));
document.getElementById("link-lupa").addEventListener("click", e => { e.preventDefault(); go("register"); });
document.getElementById("btn-back-login").addEventListener("click", () => go("login"));
document.getElementById("link-to-login").addEventListener("click", e => { e.preventDefault(); go("login"); });
document.getElementById("form-register").addEventListener("submit", async e => {
  e.preventDefault();
  const name = document.getElementById("reg-name").value.trim();
  const email = document.getElementById("reg-email").value.trim().toLowerCase();
  const pass = document.getElementById("reg-pass").value;
  if (!name || !email) return showAlert("Nama dan email wajib diisi.");
  if (pass.length < 6) return showAlert("Kata sandi minimal 6 karakter.");
  try {
    if (FIREBASE_ENABLED && auth) {
      const cred = await auth.createUserWithEmailAndPassword(email, pass);
      await cred.user.updateProfile({ displayName: name });
      await cred.user.sendEmailVerification();
      store.accounts[email] = { user: { uid: cred.user.uid, name, email }, passHash: null, isGuest: false, ...emptyUserData() };
      store.sessionEmail = email;
      state = loadState();
    } else {
      if (store.accounts[email] && store.accounts[email].passHash) {
        return showAlert("Email ini sudah terdaftar. Silakan kembali ke halaman Masuk.");
      }
      const passHash = await hashPassword(pass);
      store.accounts[email] = {
        user: { name, email },
        passHash,
        isGuest: false,
        ...emptyUserData()
      };
      store.sessionEmail = email;
      state = loadState();
    }
    saveState();
    document.getElementById("reg-pass").value = "";
    go("lobby");
  } catch (err) { showAlert("Gagal daftar: " + err.message); }
});

document.getElementById("btn-lobby-start").addEventListener("click", () => go("setup1"));
document.getElementById("btn-setup1-next").addEventListener("click", () => {
  const saku = parseMoney(document.getElementById("setup-saku").value);
  if (saku <= 0) return showAlert("Masukkan nominal uang saku.");
  const fees = {}; let sumFee = 0;
  document.querySelectorAll(".fee-input").forEach(inp => { const v = parseMoney(inp.value); fees[inp.dataset.fee] = v; sumFee += v; });
  if (sumFee >= saku) return showAlert("Dana wajib harus lebih kecil dari uang saku.");
  draftSetup = { saku, fees, period: currentMonthStr() }; go("setup2");
});
document.getElementById("btn-setup2-back").addEventListener("click", () => go("setup1"));
document.getElementById("btn-confirm-lock").addEventListener("click", () => { if (!draftSetup) return; state.setup = draftSetup; saveState(); go("beranda"); });

document.getElementById("btn-goto-tabungan").addEventListener("click", () => go("tabungan"));
document.getElementById("btn-goto-dana").addEventListener("click", () => go("dana"));
document.getElementById("btn-logout").addEventListener("click", async () => {
  if (confirm("Keluar dari akun ini?")) {
    if (FIREBASE_ENABLED && auth) await auth.signOut().catch(() => {});
    store.sessionEmail = null;
    saveStore();
    state = { user: null, setup: null, feeContributions: {}, transactions: [] };
    go("login");
  }
});
document.getElementById("bottom-nav").addEventListener("click", e => {
  const link = e.target.closest("a[data-page]"); if (!link) return; e.preventDefault(); go(link.dataset.page);
});
document.getElementById("btn-goto-setup").addEventListener("click", () => go("setup1"));
document.getElementById("home-tabungan-card").addEventListener("click", () => go("tabungan"));
document.getElementById("home-locked-card").addEventListener("click", () => go("dana"));
document.getElementById("btn-home-catat").addEventListener("click", () => go("catat"));

document.getElementById("btn-rule-harian").addEventListener("click", () => { homeRuleView = "harian"; renderHome503020Grid(); });
document.getElementById("btn-rule-bulanan").addEventListener("click", () => { homeRuleView = "bulanan"; renderHome503020Grid(); });

// Catat, Reset Input & Hapus Transaksi
document.getElementById("tab-mode-cepat").addEventListener("click", () => setCatatMode("cepat"));
document.getElementById("tab-mode-manual").addEventListener("click", () => setCatatMode("manual"));
document.getElementById("btn-reset-catat-input").addEventListener("click", resetCurrentInputFields);
document.getElementById("btn-clear-cepat").addEventListener("click", () => {
  document.getElementById("catat-cepat-input").value = "";
  updateCepatPreview();
});
document.getElementById("btn-reset-manual").addEventListener("click", () => {
  document.getElementById("manual-note").value = "";
  document.getElementById("manual-amt").value = "";
  document.getElementById("manual-date").value = todayStr();
});
document.getElementById("btn-reset-all-tx").addEventListener("click", resetAllTransactions);

document.body.addEventListener("click", e => {
  const delBtn = e.target.closest("[data-del-tx]");
  if (delBtn) deleteTransactionById(delBtn.dataset.delTx);
});

document.getElementById("btn-contoh-cepat").addEventListener("click", () => {
  document.getElementById("catat-cepat-input").value = "makan siang 12rb, nabung 20rb, jajan kopi 8rb";
  updateCepatPreview();
});
document.getElementById("catat-cepat-input").addEventListener("input", updateCepatPreview);
document.getElementById("form-catat-cepat").addEventListener("submit", e => {
  e.preventDefault();
  const raw = document.getElementById("catat-cepat-input").value.trim();
  const items = parseFastTransactions(raw);
  if (!items.length) return showAlert("Tulis minimal 1 transaksi beserta nominalnya.");
  pendingBatch = { mode: "cepat", rawInput: raw, txDate: todayStr(), items }; go("periksa");
});
document.getElementById("manual-cat-chips").addEventListener("click", e => {
  const chip = e.target.closest(".cat-chip"); if (!chip) return;
  manualCat = chip.dataset.cat;
  document.querySelectorAll("#manual-cat-chips .cat-chip").forEach(c => c.classList.remove("active"));
  chip.classList.add("active");
});
document.getElementById("form-catat-manual").addEventListener("submit", e => {
  e.preventDefault();
  const note = document.getElementById("manual-note").value.trim();
  const amt = parseMoney(document.getElementById("manual-amt").value);
  const txDate = document.getElementById("manual-date").value || todayStr();
  if (!note || amt <= 0) return showAlert("Isi keterangan dan nominal lebih dari Rp 0.");
  pendingBatch = { mode: "manual", rawInput: `${note} (${rp(amt)})`, txDate, items: [{ note, cat: manualCat, amt }] }; go("periksa");
});
document.getElementById("btn-periksa-back").addEventListener("click", () => go("catat"));
document.getElementById("btn-periksa-save").addEventListener("click", () => {
  const cards = document.querySelectorAll(".periksa-item-card"); if (!cards.length) return go("catat");
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:00`;
  const saveDate = (pendingBatch && pendingBatch.txDate) ? pendingBatch.txDate : todayStr();
  const newEntries = [];
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const note = card.querySelector(".p-note").value.trim();
    const cat = card.querySelector(".p-cat").value;
    const amt = parseMoney(card.querySelector(".p-amt").value);
    if (!note || amt <= 0) return showAlert(`Periksa Item #${i + 1}: keterangan dan nominal wajib diisi.`);
    newEntries.push({ id: Date.now() + i, tx_date: saveDate, tx_time: timeStr, cat, amt, note, isWithdrawal: false, anom: anomaly(cat, amt) !== null ? 1 : 0 });
  }
  state.transactions.push(...newEntries); saveState(); pendingBatch = null;
  document.getElementById("catat-cepat-input").value = "";
  document.getElementById("manual-note").value = "";
  document.getElementById("manual-amt").value = "";
  calYear = parseInt(saveDate.slice(0, 4), 10); calMonth = parseInt(saveDate.slice(5, 7), 10) - 1; calSelectedDate = null;
  go("riwayat");
});

// Kalender & Statistik
document.getElementById("cal-prev").addEventListener("click", () => { calMonth--; if (calMonth < 0) { calMonth = 11; calYear--; } calSelectedDate = null; renderRiwayat(); });
document.getElementById("cal-next").addEventListener("click", () => { calMonth++; if (calMonth > 11) { calMonth = 0; calYear++; } calSelectedDate = null; renderRiwayat(); });
document.getElementById("cal-grid").addEventListener("click", e => { const btn = e.target.closest("button[data-date]"); if (!btn) return; calSelectedDate = calSelectedDate === btn.dataset.date ? null : btn.dataset.date; renderRiwayat(); });
document.getElementById("cal-clear-day").addEventListener("click", () => { calSelectedDate = null; renderRiwayat(); });
const riwTowerEl = document.getElementById("riwayat-tower-chart");
if (riwTowerEl) {
  riwTowerEl.addEventListener("click", e => {
    const btn = e.target.closest("button[data-tower-date]");
    if (!btn) return;
    calSelectedDate = calSelectedDate === btn.dataset.towerDate ? null : btn.dataset.towerDate;
    renderRiwayat();
  });
}

document.getElementById("riwayat-filters").addEventListener("click", e => {
  const chip = e.target.closest(".cat-chip"); if (!chip) return;
  document.querySelectorAll("#riwayat-filters .cat-chip").forEach(c => c.classList.remove("active"));
  chip.classList.add("active"); renderRiwayat();
});
document.getElementById("tab-stat-mingguan").addEventListener("click", () => { statPeriod = "mingguan"; renderStatistik(); });
document.getElementById("tab-stat-bulanan").addEventListener("click", () => { statPeriod = "bulanan"; renderStatistik(); });

// Dana Wajib (Cicil)
document.getElementById("btn-dana-back").addEventListener("click", () => go("beranda"));
document.getElementById("form-dana-setor").addEventListener("submit", e => {
  e.preventDefault();
  const feeName = document.getElementById("dana-select-pos").value;
  const amt = parseMoney(document.getElementById("dana-setor-amt").value);
  addFeeContribution(feeName, amt);
  document.getElementById("dana-setor-amt").value = "";
});
document.getElementById("dana-cards-list").addEventListener("click", e => {
  const btn = e.target.closest("[data-quick-fee]"); if (!btn) return;
  addFeeContribution(btn.dataset.quickFee, parseMoney(btn.dataset.quickAmt));
});

// Tabungan
document.getElementById("btn-tabungan-back").addEventListener("click", () => go("beranda"));
document.getElementById("form-tabungan-aksi").addEventListener("submit", e => { e.preventDefault(); addSavingEntry(false); });
document.getElementById("btn-tab-tarik").addEventListener("click", () => addSavingEntry(true));
document.getElementById("dana-cards-list").addEventListener("click", e => {
  const rFee = e.target.closest("[data-reset-fee]");
  if (rFee) resetFeeContribution(rFee.dataset.resetFee);
});

bindStaticMoneyInputs();
go(state.user ? (state.setup ? "beranda" : "lobby") : "login");
