// MC PRESTAMOS — Control de Préstamos y Finanzas (js/app.js)
// Incluye:
// - Agrupación de clientes por Nombre + DNI (evita mezclar clientes aunque usen DNI "00000000")
// - Numeración de recibos XXX-001 (3 últimos dígitos del DNI + "-" + correlativo 001 en adelante)
// - Socios con estado (Activo / Inactivo) y saldo actual
// - Modal de cliente (#dCli) con cabecera y pie fijos, historial con scroll contenido y saldo faltante en pagos por partes
// - Sincronización con /api/sync y Supabase Auth / respaldo local

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const STORAGE_KEY = "mc_prestamos_state_v1";
const THEME_KEY = "mc_prestamos_theme_v1";
const LOCK_PIN_KEY = "mc_prestamos_pin_v1";

const state = {
  user: null,
  tab: "resumen",
  selectedDate: null,
  calYear: null,
  calMonth: null,
  searchQuery: "",
  statusFilter: "all",
  editingLoanId: null,
  activeClientKey: null,
  activePayLoanId: null,
  activeHistLoanId: null,
  activeCapPartnerId: null,
  pendingDelete: null,
  syncStatus: "idle", // idle | syncing | ok | err
  syncError: "",
  data: {
    loans: [],
    partners: [],
    expenses: [],
    updated_at: null
  },
  dirtyUpserts: {
    loans: [],
    partners: [],
    expenses: []
  },
  dirtyDeletes: {
    loans: [],
    partners: [],
    expenses: []
  }
};

let supabaseClient = null;
let syncTimer = null;

// --- Utilidades de formato y fechas ---
function money(n) {
  const num = Number(n || 0);
  return `S/ ${num.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function fmtDate(iso) {
  if (!iso) return "-";
  const raw = String(iso).slice(0, 10);
  const parts = raw.split("-");
  if (parts.length !== 3) return raw;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function uid(prefix = "id") {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return `${prefix}_${window.crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeText(v) {
  return String(v || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// --- Notificaciones / Toast ---
function showToast(msg, type = "warn", undoFn = null) {
  const container = $("#toasts");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${type === "bad" ? "bad" : ""}`;
  const logoSrc = (window.ASSETS && window.ASSETS.logo) || $("#hLogo")?.src || "";
  el.innerHTML = `
    ${logoSrc ? `<img src="${escapeHtml(logoSrc)}" alt="MC">` : ""}
    <div style="flex:1">
      <small>MC PRESTAMOS</small>
      <div>${escapeHtml(msg)}</div>
    </div>
    ${undoFn ? `<button type="button" class="und">Deshacer</button>` : ""}
    <button type="button" aria-label="Cerrar" class="tclose">✕</button>
  `;
  if (undoFn) {
    el.querySelector(".und")?.addEventListener("click", () => {
      undoFn();
      el.remove();
    });
  }
  el.querySelector(".tclose")?.addEventListener("click", () => el.remove());
  container.appendChild(el);
  if (typeof container.showPopover === "function" && !container.matches(":popover-open")) {
    try { container.showPopover(); } catch (_) {}
  }
  setTimeout(() => {
    el.remove();
    if (container.children.length === 0 && typeof container.hidePopover === "function" && container.matches(":popover-open")) {
      try { container.hidePopover(); } catch (_) {}
    }
  }, 4200);
}

// --- Regla 1: Agrupar clientes por Nombre + DNI (evita mezclar DNI "00000000") ---
function getClientKeyFromLoan(loan) {
  const first = normalizeText(loan.first_name);
  const last = normalizeText(loan.last_name);
  const fullName = `${first} ${last}`.trim() || "sin-nombre";
  const dni = String(loan.dni || "").trim() || "00000000";
  return `${fullName}__${dni}`;
}

function buildClientsList(loans) {
  const map = new Map();
  for (const loan of loans || []) {
    const key = getClientKeyFromLoan(loan);
    if (!map.has(key)) {
      map.set(key, {
        key,
        first_name: (loan.first_name || "").trim(),
        last_name: (loan.last_name || "").trim(),
        fullName: `${(loan.first_name || "").trim()} ${(loan.last_name || "").trim()}`.trim() || "Cliente sin nombre",
        dni: String(loan.dni || "").trim() || "00000000",
        phone: String(loan.phone || "").trim(),
        loans: []
      });
    }
    const entry = map.get(key);
    if (!entry.phone && loan.phone) entry.phone = String(loan.phone).trim();
    entry.loans.push(loan);
  }

  return Array.from(map.values()).map(c => {
    c.loans.sort((a, b) => String(b.delivery_date || b.created_at || "").localeCompare(String(a.delivery_date || a.created_at || "")));
    let totalLent = 0;
    let pending = 0;
    let activeCount = 0;
    for (const l of c.loans) {
      const amt = Number(l.amount || 0);
      totalLent += amt;
      const calc = calcLoanSummary(l);
      if (calc.status !== "pagado") {
        pending += calc.remainingTotal;
        activeCount += 1;
      }
    }
    return {
      ...c,
      totalLent: +totalLent.toFixed(2),
      pending: +pending.toFixed(2),
      activeCount
    };
  });
}

// --- Regla 2: Número de recibo XXX-001 (3 últimos dígitos del DNI + "-" + correlativo 001+) ---
function generateReceiptNumber(loans, dni, existingLoansForClient = []) {
  const digits = String(dni || "").replace(/\D/g, "");
  const padded = digits.length >= 3 ? digits : digits.padStart(3, "0");
  const dniTail3 = padded.slice(-3);

  // Busca correlativos existentes para este mismo cliente (o misma serie XXX-)
  const pool = existingLoansForClient.length > 0
    ? existingLoansForClient
    : (loans || []).filter(l => {
        const d = String(l.dni || "").replace(/\D/g, "").padStart(3, "0").slice(-3);
        return d === dniTail3;
      });

  let maxSeq = 0;
  for (const l of pool) {
    const numStr = String(l.number || "").trim();
    const match = numStr.match(/(?:-(\d+)|(\d{1,4}))$/);
    if (match) {
      const parsed = parseInt(match[1] || match[2], 10);
      if (!Number.isNaN(parsed) && parsed > maxSeq) {
        maxSeq = parsed;
      }
    }
  }

  const nextSeq = String(maxSeq + 1).padStart(3, "0");
  return `${dniTail3}-${nextSeq}`;
}

// --- Cálculos de préstamo y pagos por partes ---
function normalizePayments(loan) {
  return Array.isArray(loan.payments) ? loan.payments : [];
}

function calcLoanSummary(loan) {
  const amount = Number(loan.amount || 0);
  const monthlyRate = Number(loan.monthly_rate ?? loan.monthlyRate ?? 10);
  const earlyRate = Number(loan.early_rate ?? loan.earlyRate ?? 5);

  const monthlyInterest = +(amount * (monthlyRate / 100)).toFixed(2);
  const earlyInterest = +(amount * (earlyRate / 100)).toFixed(2);
  const totalPayable = +(amount + monthlyInterest).toFixed(2);

  const payments = normalizePayments(loan);
  let paidTotal = 0;
  let hasPartialPayment = false;

  for (const p of payments) {
    paidTotal += Number(p.amount || 0);
    const pType = p.category || p.type || "";
    if (pType === "pago_por_partes") {
      hasPartialPayment = true;
    }
  }
  paidTotal = +paidTotal.toFixed(2);

  const hasCancelTotal = payments.some(p => (p.category || p.type) === "cancelacion_total");
  const hasCancelEarly = payments.some(p => (p.category || p.type) === "cancelacion_anticipada");
  const hasRenewInterest = payments.some(p => (p.category || p.type) === "interes");

  let remainingTotal = Math.max(0, +(totalPayable - paidTotal).toFixed(2));
  if (hasCancelTotal || hasCancelEarly || remainingTotal <= 0.009) {
    remainingTotal = 0;
  }

  // Determinar estado
  const today = todayStr();
  const due = String(loan.due_date || "");
  let status = "activo";
  let statusLabel = "Activo";

  if (remainingTotal === 0 && payments.length > 0) {
    status = "pagado";
    statusLabel = "Pagado · cancelado";
  } else if (due && due < today) {
    status = "vencido";
    statusLabel = "Vencido";
  } else if (due && due === today) {
    status = "por_vencer";
    statusLabel = "Vence hoy";
  } else if (hasRenewInterest) {
    status = "renovado";
    statusLabel = "Renovado";
  }

  // Saldo faltante SOLO visible cuando hay pagos por partes y queda saldo pendiente
  const partialDue = (hasPartialPayment && remainingTotal > 0) ? remainingTotal : null;

  return {
    amount,
    monthlyRate,
    earlyRate,
    monthlyInterest,
    earlyInterest,
    totalPayable,
    paidTotal,
    remainingTotal,
    hasPartialPayment,
    partialDue,
    status,
    statusLabel
  };
}

// --- Regla 3: Socios con estado (Activo / Inactivo) y saldo actual ---
function computePartnersView() {
  const partners = state.data.partners || [];
  const loans = state.data.loans || [];
  const expenses = state.data.expenses || [];

  return partners.map(p => {
    const pNameNorm = normalizeText(p.name);
    const initialCapital = Number(p.capital ?? p.aportado ?? 0);
    const manualBalance = p.balance !== undefined && p.balance !== null ? Number(p.balance) : null;

    let activeLoansCount = 0;
    let allocatedPrincipal = 0;
    let earnedInterestShare = 0;

    for (const l of loans) {
      const calc = calcLoanSummary(l);
      const list = Array.isArray(l.partners) ? l.partners : [];
      const match = list.find(item => normalizeText(item.name) === pNameNorm);
      if (match) {
        const pct = Number(match.pct ?? match.percent ?? 0) / 100;
        if (calc.status !== "pagado") {
          activeLoansCount += 1;
          allocatedPrincipal += +(calc.remainingTotal * pct).toFixed(2);
        }
        earnedInterestShare += +(calc.paidTotal * pct).toFixed(2);
      }
    }

    const totalExpenses = expenses.reduce((acc, e) => acc + Number(e.amount || 0), 0);
    const perPartnerExpense = partners.length > 0 ? totalExpenses / partners.length : 0;

    // Saldo actual: si existe balance explícito o calculado a partir del capital aportado menos préstamos activos
    const currentBalance = manualBalance !== null
      ? +manualBalance.toFixed(2)
      : +(initialCapital - allocatedPrincipal + earnedInterestShare - perPartnerExpense).toFixed(2);

    const isActive = activeLoansCount > 0 || currentBalance > 0;

    return {
      ...p,
      initialCapital: +initialCapital.toFixed(2),
      allocatedPrincipal: +allocatedPrincipal.toFixed(2),
      activeLoansCount,
      currentBalance,
      isActive
    };
  });
}

// --- Persistencia local y sincronización con /api/sync ---
function saveLocalState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      data: state.data,
      dirtyUpserts: state.dirtyUpserts,
      dirtyDeletes: state.dirtyDeletes
    }));
  } catch (_) {}
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed.data) {
      state.data = {
        loans: Array.isArray(parsed.data.loans) ? parsed.data.loans : [],
        partners: Array.isArray(parsed.data.partners) ? parsed.data.partners : [],
        expenses: Array.isArray(parsed.data.expenses) ? parsed.data.expenses : [],
        updated_at: parsed.data.updated_at || null
      };
    }
    if (parsed.dirtyUpserts) state.dirtyUpserts = parsed.dirtyUpserts;
    if (parsed.dirtyDeletes) state.dirtyDeletes = parsed.dirtyDeletes;
  } catch (_) {}
}

function queueUpsert(collection, item) {
  item.updated_at = new Date().toISOString();
  const list = state.data[collection];
  const idx = list.findIndex(x => x.id === item.id);
  if (idx >= 0) list[idx] = item;
  else list.push(item);

  const q = state.dirtyUpserts[collection];
  const qIdx = q.findIndex(x => x.id === item.id);
  if (qIdx >= 0) q[qIdx] = item;
  else q.push(item);

  state.dirtyDeletes[collection] = state.dirtyDeletes[collection].filter(id => id !== item.id);
  saveLocalState();
  scheduleSync();
}

function queueDelete(collection, id) {
  state.data[collection] = state.data[collection].filter(x => x.id !== id);
  state.dirtyUpserts[collection] = state.dirtyUpserts[collection].filter(x => x.id !== id);
  if (!state.dirtyDeletes[collection].includes(id)) {
    state.dirtyDeletes[collection].push(id);
  }
  saveLocalState();
  scheduleSync();
}

function updateCloudBadge() {
  const el = $("#cloud");
  if (!el) return;
  el.classList.remove("err");
  if (state.syncStatus === "syncing") {
    el.textContent = "☁ Sincronizando…";
  } else if (state.syncStatus === "err") {
    el.textContent = "⚠ Sin guardar · reintentar";
    el.classList.add("err");
  } else {
    el.textContent = "☁ Guardado";
  }
}

function scheduleSync(delay = 350) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncNow();
  }, delay);
}

async function getAuthToken() {
  if (!supabaseClient) return null;
  try {
    const { data } = await supabaseClient.auth.getSession();
    return data?.session?.access_token || null;
  } catch (_) {
    return null;
  }
}

async function syncNow() {
  state.syncStatus = "syncing";
  updateCloudBadge();

  const payload = {
    upserts: {
      loans: state.dirtyUpserts.loans,
      partners: state.dirtyUpserts.partners,
      expenses: state.dirtyUpserts.expenses
    },
    deletes: {
      loans: state.dirtyDeletes.loans,
      partners: state.dirtyDeletes.partners,
      expenses: state.dirtyDeletes.expenses
    },
    lastSync: state.data.updated_at
  };

  try {
    const token = await getAuthToken();
    const headers = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch("/api/sync", {
      method: "POST",
      headers,
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const result = await res.json().catch(() => ({}));
    if (result.data) {
      if (Array.isArray(result.data.loans)) state.data.loans = result.data.loans;
      if (Array.isArray(result.data.partners)) state.data.partners = result.data.partners;
      if (Array.isArray(result.data.expenses)) state.data.expenses = result.data.expenses;
      if (result.data.updated_at) state.data.updated_at = result.data.updated_at;
    }

    state.dirtyUpserts = { loans: [], partners: [], expenses: [] };
    state.dirtyDeletes = { loans: [], partners: [], expenses: [] };
    state.syncStatus = "ok";
    state.syncError = "";
    saveLocalState();
    updateCloudBadge();
    renderAll();
  } catch (err) {
    state.syncStatus = "err";
    state.syncError = String(err?.message || err);
    updateCloudBadge();
  }
}

// --- Renderizado de navegación y vistas ---
const TABS = [
  { id: "resumen", label: "Resumen" },
  { id: "prestamos", label: "Préstamos" },
  { id: "clientes", label: "Clientes" },
  { id: "calendario", label: "Calendario" },
  { id: "historial", label: "Historial" },
  { id: "gastos", label: "Gastos" },
  { id: "estadisticas", label: "Estadísticas" },
  { id: "socios", label: "Socios" }
];

function renderNav() {
  const topNav = $("#tabs");
  const sideTabs = $("#sideTabs");
  const html = TABS.map(t => `<button type="button" data-tab="${t.id}" class="${state.tab === t.id ? "on" : ""}">${t.label}</button>`).join("");
  if (topNav) topNav.innerHTML = html;
  if (sideTabs) sideTabs.innerHTML = html;

  $$("[data-tab]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.tab = btn.dataset.tab;
      document.body.classList.remove("menu");
      renderNav();
      renderView();
    });
  });
}

function updateBellCount() {
  const today = todayStr();
  const dueSoon = (state.data.loans || []).filter(l => {
    const calc = calcLoanSummary(l);
    if (calc.status === "pagado") return false;
    return l.due_date && l.due_date <= today;
  });
  const bn = $("#bn");
  if (bn) bn.textContent = String(dueSoon.length);
}

function renderResumen() {
  const loans = state.data.loans || [];
  const expenses = state.data.expenses || [];
  const partnersView = computePartnersView();

  const totalCapital = partnersView.reduce((acc, p) => acc + p.initialCapital, 0);
  const inStreet = loans.reduce((acc, l) => {
    const c = calcLoanSummary(l);
    return acc + (c.status !== "pagado" ? c.remainingTotal : 0);
  }, 0);
  const collected = loans.reduce((acc, l) => acc + calcLoanSummary(l).paidTotal, 0);
  const totalExpenses = expenses.reduce((acc, e) => acc + Number(e.amount || 0), 0);
  const activeCount = loans.filter(l => calcLoanSummary(l).status !== "pagado").length;

  const dueTodayOrTomorrow = loans.filter(l => {
    const c = calcLoanSummary(l);
    return c.status !== "pagado" && l.due_date && l.due_date <= todayStr();
  });

  const partnersRows = partnersView.map(p => `
    <tr>
      <td><b>${escapeHtml(p.name)}</b></td>
      <td><span class="badge ${p.isActive ? "st-on" : "st-off"}">${p.isActive ? "Activo" : "Inactivo"}</span></td>
      <td>${money(p.initialCapital)}</td>
      <td>${money(p.allocatedPrincipal)}</td>
      <td><b>${money(p.currentBalance)}</b></td>
    </tr>
  `).join("");

  return `
    <div class="grid">
      <div class="card kpi"><small>Capital aportado</small><b>${money(totalCapital)}</b></div>
      <div class="card kpi"><small>Capital en la calle</small><b>${money(inStreet)}</b></div>
      <div class="card kpi"><small>Ingresos cobrados</small><b>${money(collected)}</b></div>
      <div class="card kpi"><small>Gastos registrados</small><b>${money(totalExpenses)}</b></div>
      <div class="card kpi"><small>Préstamos activos</small><b>${activeCount}</b></div>
    </div>

    <div class="card" style="margin-bottom:16px">
      <h3 style="margin:0 0 8px;font-size:15px">Recordatorios de cobro</h3>
      ${dueTodayOrTomorrow.length === 0
        ? `<div class="empty" style="padding:14px">Nada por cobrar hoy ni mañana.</div>`
        : dueTodayOrTomorrow.map(l => {
            const c = calcLoanSummary(l);
            return `<div class="loan">
              <div class="top">
                <b>N° ${escapeHtml(l.number)} · ${escapeHtml(`${l.first_name || ""} ${l.last_name || ""}`.trim())}</b>
                <span class="badge ${c.status}">${c.statusLabel}</span>
              </div>
              <div class="m">
                <span>Vence: <b>${fmtDate(l.due_date)}</b></span>
                <span>Por cobrar: <b>${money(c.remainingTotal)}</b></span>
                ${c.partialDue !== null ? `<span class="partial-due">Falta por pagar: ${money(c.partialDue)}</span>` : ""}
              </div>
            </div>`;
          }).join("")}
    </div>

    <div class="card">
      <h3 style="margin:0 0 10px;font-size:15px">Socios — Estado y saldo actual</h3>
      ${partnersView.length === 0
        ? `<div class="empty">No hay socios registrados aún.</div>`
        : `<div class="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Socio</th>
                  <th>Estado</th>
                  <th>Aportó</th>
                  <th>En calle</th>
                  <th>Saldo actual</th>
                </tr>
              </thead>
              <tbody>${partnersRows}</tbody>
            </table>
          </div>`}
    </div>
  `;
}

function renderPrestamos() {
  const loans = state.data.loans || [];
  const filtered = loans.filter(l => {
    const c = calcLoanSummary(l);
    if (state.statusFilter !== "all" && c.status !== state.statusFilter) return false;
    if (!state.searchQuery.trim()) return true;
    const q = normalizeText(state.searchQuery);
    const hay = normalizeText(`${l.number || ""} ${l.first_name || ""} ${l.last_name || ""} ${l.dni || ""} ${l.phone || ""}`);
    return hay.includes(q);
  });

  const listHtml = filtered.map(l => {
    const c = calcLoanSummary(l);
    const fullName = `${l.first_name || ""} ${l.last_name || ""}`.trim() || "Cliente";
    return `
      <div class="loan">
        <div class="top">
          <div>
            <b>N° ${escapeHtml(l.number || "-")}</b> · <span class="lk" data-open-client="${escapeHtml(getClientKeyFromLoan(l))}">${escapeHtml(fullName)}</span>
            <small style="color:var(--mut)">(DNI: ${escapeHtml(l.dni || "00000000")})</small>
          </div>
          <span class="badge ${c.status}">${c.statusLabel}</span>
        </div>
        <div class="m">
          <span>Entrega: <b>${fmtDate(l.delivery_date)}</b></span>
          <span>Límite: <b>${fmtDate(l.due_date)}</b></span>
          <span>Monto: <b>${money(c.amount)}</b></span>
          <span>Mensual (${c.monthlyRate}%): <b>${money(c.monthlyInterest)}</b></span>
          <span>Por cobrar: <b>${money(c.remainingTotal)}</b></span>
        </div>
        <div class="loan-foot-row">
          <div class="row" style="margin:0">
            <button type="button" class="btn sm" data-pay="${escapeHtml(l.id)}">Registrar pago</button>
            <button type="button" class="btn ghost sm" data-hist="${escapeHtml(l.id)}">Historial (${normalizePayments(l).length})</button>
            <button type="button" class="btn ghost sm" data-edit-loan="${escapeHtml(l.id)}">Editar</button>
            <button type="button" class="btn ghost sm" data-del-loan="${escapeHtml(l.id)}">Eliminar</button>
          </div>
          ${c.partialDue !== null ? `<span class="partial-due">Falta por pagar: ${money(c.partialDue)}</span>` : ""}
        </div>
      </div>
    `;
  }).join("");

  return `
    <div class="row">
      <input id="qLoans" type="search" placeholder="Buscar por recibo, nombre, apellido o DNI..." value="${escapeHtml(state.searchQuery)}">
      <select id="fStatus">
        <option value="all" ${state.statusFilter === "all" ? "selected" : ""}>Todos los estados</option>
        <option value="activo" ${state.statusFilter === "activo" ? "selected" : ""}>Activo</option>
        <option value="renovado" ${state.statusFilter === "renovado" ? "selected" : ""}>Renovado</option>
        <option value="por_vencer" ${state.statusFilter === "por_vencer" ? "selected" : ""}>Vence hoy</option>
        <option value="vencido" ${state.statusFilter === "vencido" ? "selected" : ""}>Vencido</option>
        <option value="pagado" ${state.statusFilter === "pagado" ? "selected" : ""}>Pagado</option>
      </select>
    </div>
    ${listHtml || `<div class="card empty">No hay préstamos que coincidan.</div>`}
  `;
}

function renderClientes() {
  const clients = buildClientsList(state.data.loans || []).filter(c => {
    if (!state.searchQuery.trim()) return true;
    const q = normalizeText(state.searchQuery);
    return normalizeText(`${c.fullName} ${c.dni} ${c.phone}`).includes(q);
  });

  const cards = clients.map(c => `
    <div class="card cli" data-open-client="${escapeHtml(c.key)}">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
        <div>
          <b>${escapeHtml(c.fullName)}</b>
          <small>DNI: ${escapeHtml(c.dni)} · Cel: ${escapeHtml(c.phone || "-")}</small>
        </div>
        <span class="badge ${c.activeCount > 0 ? "activo" : "pagado"}">${c.activeCount > 0 ? `${c.activeCount} activo(s)` : "Al día"}</span>
      </div>
      <div class="m" style="margin-top:10px">
        <span>Préstamos: <b>${c.loans.length}</b></span>
        <span>Total prestado: <b>${money(c.totalLent)}</b></span>
        <span>Por cobrar: <b>${money(c.pending)}</b></span>
      </div>
    </div>
  `).join("");

  return `
    <div class="row">
      <input id="qClients" type="search" placeholder="Buscar cliente por nombre o DNI..." value="${escapeHtml(state.searchQuery)}">
    </div>
    <div class="grid">${cards || `<div class="card empty">No hay clientes registrados.</div>`}</div>
  `;
}

function renderSocios() {
  const partnersView = computePartnersView();
  const rows = partnersView.map(p => `
    <tr>
      <td><b>${escapeHtml(p.name)}</b></td>
      <td>
        <span class="badge ${p.isActive ? "st-on" : "st-off"}">
          ${p.isActive ? "Activo" : "Inactivo"}
        </span>
      </td>
      <td>${money(p.initialCapital)}</td>
      <td>${money(p.allocatedPrincipal)}</td>
      <td><b>${money(p.currentBalance)}</b></td>
      <td>
        <button type="button" class="btn ghost sm" data-cap="${escapeHtml(p.id)}">+ Capital / Ajustar</button>
      </td>
    </tr>
  `).join("");

  return `
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h3 style="margin:0">Socios y saldos actuales</h3>
        <button type="button" class="btn sm" id="addNewPartnerBtn">+ Nuevo socio</button>
      </div>
      ${partnersView.length === 0
        ? `<div class="empty">No hay socios registrados todavía.</div>`
        : `<div class="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Socio</th>
                  <th>Estado</th>
                  <th>Capital inicial</th>
                  <th>En préstamos activos</th>
                  <th>Saldo actual</th>
                  <th>Acción</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </div>`}
    </div>
  `;
}

function renderHistorial() {
  const rows = [];
  for (const l of state.data.loans || []) {
    const c = calcLoanSummary(l);
    for (const p of normalizePayments(l)) {
      const isPartial = (p.category || p.type) === "pago_por_partes";
      rows.push({
        date: p.date || "",
        receipt: l.number || "-",
        client: `${l.first_name || ""} ${l.last_name || ""}`.trim() || "Cliente",
        dni: l.dni || "00000000",
        type: p.category || p.type || "pago",
        method: p.method || "-",
        amount: Number(p.amount || 0),
        partialDue: isPartial && c.remainingTotal > 0 ? c.remainingTotal : null
      });
    }
  }
  rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));

  return `
    <div class="card">
      <h3 style="margin:0 0 10px">Historial general de pagos</h3>
      ${rows.length === 0
        ? `<div class="empty">Aún no se han registrado pagos.</div>`
        : `<div class="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Recibo</th>
                  <th>Cliente</th>
                  <th>Tipo</th>
                  <th>Método</th>
                  <th>Monto</th>
                  <th>Saldo pendiente (partes)</th>
                </tr>
              </thead>
              <tbody>
                ${rows.map(r => `
                  <tr>
                    <td>${fmtDate(r.date)}</td>
                    <td><b>${escapeHtml(r.receipt)}</b></td>
                    <td>${escapeHtml(r.client)} <small style="color:var(--mut)">(${escapeHtml(r.dni)})</small></td>
                    <td>${escapeHtml(r.type)}</td>
                    <td>${escapeHtml(r.method)}</td>
                    <td class="pos"><b>${money(r.amount)}</b></td>
                    <td>${r.partialDue !== null ? `<span class="partial-due">Falta: ${money(r.partialDue)}</span>` : `<span style="color:var(--mut)">—</span>`}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>`}
    </div>
  `;
}

function renderGastos() {
  const expenses = state.data.expenses || [];
  return `
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h3 style="margin:0">Gastos operativos</h3>
        <button type="button" class="btn sm" id="addExpenseBtn">+ Registrar gasto</button>
      </div>
      ${expenses.length === 0
        ? `<div class="empty">No hay gastos registrados.</div>`
        : `<div class="tablewrap">
            <table>
              <thead><tr><th>Fecha</th><th>Descripción</th><th>Monto</th><th>Acción</th></tr></thead>
              <tbody>
                ${expenses.map(e => `
                  <tr>
                    <td>${fmtDate(e.date)}</td>
                    <td>${escapeHtml(e.description || e.title || "Gasto")}</td>
                    <td class="neg"><b>${money(e.amount)}</b></td>
                    <td><button type="button" class="btn ghost sm" data-del-exp="${escapeHtml(e.id)}">Eliminar</button></td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>`}
    </div>
  `;
}

function renderCalendario() {
  const now = new Date();
  const year = state.calYear ?? now.getFullYear();
  const month = state.calMonth ?? now.getMonth();
  const firstDay = new Date(year, month, 1).getDay(); // 0=Dom
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthName = new Date(year, month, 1).toLocaleDateString("es-PE", { month: "long", year: "numeric" });

  const byDate = new Map();
  for (const l of state.data.loans || []) {
    const c = calcLoanSummary(l);
    if (c.status === "pagado" || !l.due_date) continue;
    const dKey = String(l.due_date).slice(0, 10);
    if (!byDate.has(dKey)) byDate.set(dKey, []);
    byDate.get(dKey).push(l);
  }

  const cells = [];
  for (let i = 0; i < firstDay; i++) {
    cells.push(`<div class="cd off"></div>`);
  }
  const tStr = todayStr();
  for (let day = 1; day <= daysInMonth; day++) {
    const mm = String(month + 1).padStart(2, "0");
    const dd = String(day).padStart(2, "0");
    const iso = `${year}-${mm}-${dd}`;
    const items = byDate.get(iso) || [];
    let cls = "cd";
    if (iso === tStr) cls += " today d0";
    else if (iso < tStr && items.length) cls += " late";
    else if (items.length) cls += " has";
    if (state.selectedDate === iso) cls += " sel";

    cells.push(`
      <div class="${cls}" data-cal-day="${iso}">
        <b>${day}</b>
        ${items.slice(0, 2).map(it => `<span>${escapeHtml(it.number || "")} ${escapeHtml(it.first_name || "")}</span>`).join("")}
      </div>
    `);
  }

  return `
    <div class="card">
      <div class="row" style="justify-content:space-between;margin-bottom:12px">
        <button type="button" class="btn ghost sm" id="calPrev">◀ Anterior</button>
        <b style="text-transform:capitalize">${escapeHtml(monthName)}</b>
        <button type="button" class="btn ghost sm" id="calNext">Siguiente ▶</button>
      </div>
      <div class="cal">
        <div class="ch">Dom</div><div class="ch">Lun</div><div class="ch">Mar</div><div class="ch">Mié</div><div class="ch">Jue</div><div class="ch">Vie</div><div class="ch">Sáb</div>
        ${cells.join("")}
      </div>
    </div>
  `;
}

function renderEstadisticas() {
  const loans = state.data.loans || [];
  const totalAmount = loans.reduce((a, l) => a + Number(l.amount || 0), 0);
  const totalCollected = loans.reduce((a, l) => a + calcLoanSummary(l).paidTotal, 0);
  const totalPending = loans.reduce((a, l) => a + calcLoanSummary(l).remainingTotal, 0);
  const maxVal = Math.max(totalAmount, totalCollected, totalPending, 1);

  return `
    <div class="card">
      <h3 style="margin:0 0 14px">Resumen visual de cartera</h3>
      <div style="display:grid;gap:12px">
        <div>
          <div style="display:flex;justify-content:space-between;font-size:13px"><span>Capital prestado</span><b>${money(totalAmount)}</b></div>
          <div class="bar" style="width:${Math.max(2, (totalAmount / maxVal) * 100)}%"></div>
        </div>
        <div>
          <div style="display:flex;justify-content:space-between;font-size:13px"><span>Total cobrado</span><b>${money(totalCollected)}</b></div>
          <div class="bar" style="width:${Math.max(2, (totalCollected / maxVal) * 100)}%;background:var(--ok)"></div>
        </div>
        <div>
          <div style="display:flex;justify-content:space-between;font-size:13px"><span>Saldo por cobrar</span><b>${money(totalPending)}</b></div>
          <div class="bar" style="width:${Math.max(2, (totalPending / maxVal) * 100)}%;background:var(--warn)"></div>
        </div>
      </div>
    </div>
  `;
}

function renderView() {
  const view = $("#view");
  if (!view) return;
  updateBellCount();

  if (state.tab === "resumen") view.innerHTML = renderResumen();
  else if (state.tab === "prestamos") view.innerHTML = renderPrestamos();
  else if (state.tab === "clientes") view.innerHTML = renderClientes();
  else if (state.tab === "calendario") view.innerHTML = renderCalendario();
  else if (state.tab === "historial") view.innerHTML = renderHistorial();
  else if (state.tab === "gastos") view.innerHTML = renderGastos();
  else if (state.tab === "estadisticas") view.innerHTML = renderEstadisticas();
  else if (state.tab === "socios") view.innerHTML = renderSocios();

  bindViewEvents();
}

function bindViewEvents() {
  const qLoans = $("#qLoans");
  if (qLoans) {
    qLoans.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderView();
      const el = $("#qLoans");
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });
  }

  const qClients = $("#qClients");
  if (qClients) {
    qClients.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderView();
      const el = $("#qClients");
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });
  }

  const fStatus = $("#fStatus");
  if (fStatus) {
    fStatus.addEventListener("change", (e) => {
      state.statusFilter = e.target.value;
      renderView();
    });
  }

  $$("[data-open-client]").forEach(el => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      openClientModal(el.dataset.openClient);
    });
  });

  $$("[data-pay]").forEach(btn => {
    btn.addEventListener("click", () => openPayModal(btn.dataset.pay));
  });

  $$("[data-hist]").forEach(btn => {
    btn.addEventListener("click", () => openHistModal(btn.dataset.hist));
  });

  $$("[data-edit-loan]").forEach(btn => {
    btn.addEventListener("click", () => openLoanModal(btn.dataset.editLoan));
  });

  $$("[data-del-loan]").forEach(btn => {
    btn.addEventListener("click", () => confirmDeleteLoan(btn.dataset.delLoan));
  });

  $$("[data-cap]").forEach(btn => {
    btn.addEventListener("click", () => openCapModal(btn.dataset.cap));
  });

  const addPartnerBtn = $("#addNewPartnerBtn");
  if (addPartnerBtn) {
    addPartnerBtn.addEventListener("click", () => {
      const name = prompt("Nombre del nuevo socio:");
      if (!name || !name.trim()) return;
      const capStr = prompt("Capital inicial aportado (S/):", "0");
      const capital = Math.max(0, Number(capStr || 0));
      const newPartner = {
        id: uid("prt"),
        name: name.trim(),
        capital,
        balance: capital,
        created_at: new Date().toISOString()
      };
      queueUpsert("partners", newPartner);
      renderView();
      showToast("Socio agregado", "ok");
    });
  }

  const addExpenseBtn = $("#addExpenseBtn");
  if (addExpenseBtn) {
    addExpenseBtn.addEventListener("click", () => {
      const desc = prompt("Descripción del gasto:");
      if (!desc || !desc.trim()) return;
      const amtStr = prompt("Monto del gasto (S/):", "0");
      const amount = Number(amtStr || 0);
      if (amount <= 0) return;
      queueUpsert("expenses", {
        id: uid("exp"),
        description: desc.trim(),
        amount,
        date: todayStr(),
        created_at: new Date().toISOString()
      });
      renderView();
      showToast("Gasto registrado", "ok");
    });
  }

  $$("[data-del-exp]").forEach(btn => {
    btn.addEventListener("click", () => {
      queueDelete("expenses", btn.dataset.delExp);
      renderView();
      showToast("Gasto eliminado");
    });
  });

  const calPrev = $("#calPrev");
  if (calPrev) {
    calPrev.addEventListener("click", () => {
      const now = new Date();
      let y = state.calYear ?? now.getFullYear();
      let m = (state.calMonth ?? now.getMonth()) - 1;
      if (m < 0) { m = 11; y -= 1; }
      state.calYear = y;
      state.calMonth = m;
      renderView();
    });
  }

  const calNext = $("#calNext");
  if (calNext) {
    calNext.addEventListener("click", () => {
      const now = new Date();
      let y = state.calYear ?? now.getFullYear();
      let m = (state.calMonth ?? now.getMonth()) + 1;
      if (m > 11) { m = 0; y += 1; }
      state.calYear = y;
      state.calMonth = m;
      renderView();
    });
  }

  $$("[data-cal-day]").forEach(cell => {
    cell.addEventListener("click", () => {
      state.selectedDate = cell.dataset.calDay;
      renderView();
    });
  });
}

// --- Modal de Cliente (#dCli) con cabecera y pie fijos + marco con scroll ---
function openClientModal(key) {
  const clients = buildClientsList(state.data.loans || []);
  const client = clients.find(c => c.key === key);
  if (!client) return;

  state.activeClientKey = key;
  $("#cTitle").textContent = client.fullName;
  $("#cSub").textContent = `DNI: ${client.dni} · Celular: ${client.phone || "-"}`;

  const loansHtml = client.loans.map(l => {
    const c = calcLoanSummary(l);
    const pays = normalizePayments(l);
    return `
      <div class="loan">
        <div class="top">
          <b>Recibo N° ${escapeHtml(l.number || "-")}</b>
          <span class="badge ${c.status}">${c.statusLabel}</span>
        </div>
        <div class="m">
          <span>Entrega: <b>${fmtDate(l.delivery_date)}</b></span>
          <span>Límite: <b>${fmtDate(l.due_date)}</b></span>
          <span>Monto: <b>${money(c.amount)}</b></span>
          <span>Interés (${c.monthlyRate}%): <b>${money(c.monthlyInterest)}</b></span>
          <span>Por cobrar: <b>${money(c.remainingTotal)}</b></span>
        </div>
        <div class="loan-foot-row">
          <div class="row" style="margin:0">
            <button type="button" class="btn sm" data-cli-pay="${escapeHtml(l.id)}">Pagar</button>
            <button type="button" class="btn ghost sm" data-cli-hist="${escapeHtml(l.id)}">Historial de pagos (${pays.length})</button>
            <button type="button" class="btn ghost sm" data-cli-del="${escapeHtml(l.id)}">Eliminar</button>
          </div>
          ${c.partialDue !== null ? `<span class="partial-due">Falta por pagar: ${money(c.partialDue)}</span>` : ""}
        </div>
      </div>
    `;
  }).join("");

  $("#cBody").innerHTML = `
    <div class="cli-fixed-summary">
      <div class="grid">
        <div class="card kpi"><small>Préstamos</small><b>${client.loans.length}</b></div>
        <div class="card kpi"><small>Total prestado</small><b>${money(client.totalLent)}</b></div>
        <div class="card kpi"><small>Por cobrar</small><b>${money(client.pending)}</b></div>
      </div>
    </div>
    <div class="cli-history-frame">
      <div class="cli-history-scroll">
        ${loansHtml || `<div class="empty">Sin préstamos para este cliente.</div>`}
      </div>
    </div>
  `;

  $$("[data-cli-pay]", $("#cBody")).forEach(btn => {
    btn.addEventListener("click", () => openPayModal(btn.dataset.cliPay));
  });
  $$("[data-cli-hist]", $("#cBody")).forEach(btn => {
    btn.addEventListener("click", () => openHistModal(btn.dataset.cliHist));
  });
  $$("[data-cli-del]", $("#cBody")).forEach(btn => {
    btn.addEventListener("click", () => confirmDeleteLoan(btn.dataset.cliDel));
  });

  const dlg = $("#dCli");
  if (dlg && typeof dlg.showModal === "function" && !dlg.open) {
    dlg.showModal();
  }
}

// --- Modal de Préstamo (#dLoan) ---
function addPartnerRow(name = "", pct = "") {
  const wrap = $("#partners");
  if (!wrap) return;
  const row = document.createElement("div");
  row.className = "prow";
  row.innerHTML = `
    <input type="text" class="p-name" placeholder="Nombre del socio" value="${escapeHtml(name)}">
    <input type="number" class="p-pct" min="0" max="100" step="0.01" placeholder="%" value="${escapeHtml(pct)}">
    <button type="button" class="btn ghost sm p-rem" title="Quitar">✕</button>
  `;
  row.querySelector(".p-rem")?.addEventListener("click", () => {
    row.remove();
    updatePartnerSum();
  });
  row.querySelector(".p-pct")?.addEventListener("input", updatePartnerSum);
  wrap.appendChild(row);
  updatePartnerSum();
}

function updatePartnerSum() {
  const sumEl = $("#pSum");
  if (!sumEl) return;
  const vals = $$(".p-pct", $("#partners")).map(i => Number(i.value || 0));
  const total = +vals.reduce((a, b) => a + b, 0).toFixed(2);
  sumEl.textContent = `Total: ${total}%`;
  sumEl.style.color = Math.abs(total - 100) < 0.01 ? "var(--ok)" : "var(--warn)";
}

function updateLoanCalcPreview() {
  const amt = Number($("#amt")?.value || 0);
  const mr = Number($("#mr")?.value || 0);
  const er = Number($("#er")?.value || 0);
  const ipm = $("#ipm");
  const ipe = $("#ipe");
  if (ipm) ipm.textContent = amt > 0 ? money(amt * (mr / 100)) : "S/ -";
  if (ipe) ipe.textContent = amt > 0 ? money(amt * (er / 100)) : "S/ -";
}

function openLoanModal(loanId = null, prefillClient = null) {
  state.editingLoanId = loanId;
  const existing = loanId ? (state.data.loans || []).find(l => l.id === loanId) : null;

  $("#lTitle").textContent = existing ? `Editar ficha N° ${existing.number}` : "Nueva ficha de préstamo";
  $("#fn").value = existing?.first_name ?? prefillClient?.first_name ?? "";
  $("#ln").value = existing?.last_name ?? prefillClient?.last_name ?? "";
  $("#dni").value = existing?.dni ?? prefillClient?.dni ?? "";
  $("#ph").value = existing?.phone ?? prefillClient?.phone ?? "";
  $("#amt").value = existing?.amount ?? "";
  $("#mr").value = existing?.monthly_rate ?? 10;
  $("#er").value = existing?.early_rate ?? 5;
  $("#dd").value = existing?.delivery_date ?? todayStr();
  $("#due").value = existing?.due_date ?? "";
  $("#nt").value = existing?.notes ?? "";

  const pWrap = $("#partners");
  if (pWrap) pWrap.innerHTML = "";
  const list = existing?.partners?.length ? existing.partners : [{ name: "", pct: 100 }];
  for (const p of list) {
    addPartnerRow(p.name || "", p.pct ?? "");
  }

  updateLoanCalcPreview();
  const dlg = $("#dLoan");
  if (dlg && typeof dlg.showModal === "function" && !dlg.open) {
    dlg.showModal();
  }
}

function saveLoanFromModal() {
  const first_name = ($("#fn")?.value || "").trim();
  const last_name = ($("#ln")?.value || "").trim();
  const dni = ($("#dni")?.value || "").trim() || "00000000";
  const phone = ($("#ph")?.value || "").trim();
  const amount = Number($("#amt")?.value || 0);
  const monthly_rate = Number($("#mr")?.value ?? 10);
  const early_rate = Number($("#er")?.value ?? 5);
  const delivery_date = $("#dd")?.value || todayStr();
  const due_date = $("#due")?.value || "";
  const notes = ($("#nt")?.value || "").trim();

  if (!first_name && !last_name) {
    showToast("Ingresa al menos el nombre o apellido del cliente", "bad");
    return;
  }
  if (amount <= 0) {
    showToast("Ingresa un monto válido mayor a 0", "bad");
    return;
  }

  const partners = $$(".prow", $("#partners")).map(row => ({
    name: (row.querySelector(".p-name")?.value || "").trim(),
    pct: Number(row.querySelector(".p-pct")?.value || 0)
  })).filter(p => p.name);

  const existing = state.editingLoanId
    ? (state.data.loans || []).find(l => l.id === state.editingLoanId)
    : null;

  const tempLoan = { first_name, last_name, dni };
  const cKey = getClientKeyFromLoan(tempLoan);
  const sameClientLoans = (state.data.loans || []).filter(l => getClientKeyFromLoan(l) === cKey && l.id !== existing?.id);

  const number = existing?.number
    ? existing.number
    : generateReceiptNumber(state.data.loans || [], dni, sameClientLoans);

  const loanObj = {
    id: existing?.id || uid("ln"),
    number,
    first_name,
    last_name,
    dni,
    phone,
    amount,
    monthly_rate,
    early_rate,
    delivery_date,
    due_date,
    notes,
    partners,
    payments: existing?.payments || [],
    created_at: existing?.created_at || new Date().toISOString()
  };

  queueUpsert("loans", loanObj);
  $("#dLoan")?.close();
  renderAll();
  if (state.activeClientKey) {
    const updatedKey = getClientKeyFromLoan(loanObj);
    if (updatedKey === state.activeClientKey && $("#dCli")?.open) {
      openClientModal(updatedKey);
    }
  }
  showToast(`Préstamo guardado · Recibo ${number}`, "ok");
}

// --- Modal de Pago (#dPay) y saldo pendiente en pagos por partes ---
function openPayModal(loanId) {
  const loan = (state.data.loans || []).find(l => l.id === loanId);
  if (!loan) return;
  state.activePayLoanId = loanId;
  const c = calcLoanSummary(loan);

  $("#pTitle").textContent = `Registrar pago · Recibo N° ${loan.number}`;
  $("#pInfo").textContent = `${loan.first_name || ""} ${loan.last_name || ""} · Pendiente actual: ${money(c.remainingTotal)}`;
  $("#pamt").value = c.remainingTotal > 0 ? String(c.remainingTotal) : "";
  $("#pdate").value = todayStr();
  $("#pcat").value = "pago_por_partes";
  $("#pmet").value = "Efectivo";
  updatePayPreview(loan);

  const dlg = $("#dPay");
  if (dlg && typeof dlg.showModal === "function" && !dlg.open) {
    dlg.showModal();
  }
}

function updatePayPreview(loan) {
  const prev = $("#pPrev");
  if (!prev || !loan) return;
  const c = calcLoanSummary(loan);
  const amt = Number($("#pamt")?.value || 0);
  const cat = $("#pcat")?.value;
  const newRem = Math.max(0, +(c.remainingTotal - amt).toFixed(2));

  if (cat === "pago_por_partes") {
    prev.innerHTML = `<span class="partial-due">Saldo restante tras pago por partes: ${money(newRem)}</span>`;
  } else {
    prev.innerHTML = `<span style="color:var(--mut)">Saldo estimado restante: <b>${money(newRem)}</b></span>`;
  }
}

function savePayFromModal() {
  const loan = (state.data.loans || []).find(l => l.id === state.activePayLoanId);
  if (!loan) return;
  const amount = Number($("#pamt")?.value || 0);
  const date = $("#pdate")?.value || todayStr();
  const category = $("#pcat")?.value || "pago_por_partes";
  const method = $("#pmet")?.value || "Efectivo";

  if (amount <= 0) {
    showToast("Ingresa un monto de pago mayor a 0", "bad");
    return;
  }

  const payments = normalizePayments(loan);
  payments.push({
    id: uid("pay"),
    amount,
    date,
    category,
    method,
    created_at: new Date().toISOString()
  });

  const updated = { ...loan, payments };
  queueUpsert("loans", updated);
  $("#dPay")?.close();
  renderAll();
  if ($("#dCli")?.open && state.activeClientKey) {
    openClientModal(state.activeClientKey);
  }
  showToast("Pago registrado", "ok");
}

// --- Modal Historial por Préstamo (#dHist) ---
function openHistModal(loanId) {
  const loan = (state.data.loans || []).find(l => l.id === loanId);
  if (!loan) return;
  state.activeHistLoanId = loanId;
  const c = calcLoanSummary(loan);
  const pays = normalizePayments(loan);

  $("#hTitle").textContent = `Historial de pagos · Recibo N° ${loan.number}`;
  $("#hBody").innerHTML = pays.length === 0
    ? `<div class="empty">No hay pagos registrados para este préstamo.</div>`
    : `
      <table>
        <thead>
          <tr>
            <th>Fecha</th>
            <th>Tipo</th>
            <th>Método</th>
            <th>Monto</th>
            <th>Saldo faltante (partes)</th>
          </tr>
        </thead>
        <tbody>
          ${pays.map(p => {
            const isPart = (p.category || p.type) === "pago_por_partes";
            return `
              <tr>
                <td>${fmtDate(p.date)}</td>
                <td>${escapeHtml(p.category || p.type || "pago")}</td>
                <td>${escapeHtml(p.method || "-")}</td>
                <td class="pos"><b>${money(p.amount)}</b></td>
                <td>${(isPart && c.remainingTotal > 0) ? `<span class="partial-due">Falta: ${money(c.remainingTotal)}</span>` : `<span style="color:var(--mut)">—</span>`}</td>
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    `;

  const dlg = $("#dHist");
  if (dlg && typeof dlg.showModal === "function" && !dlg.open) {
    dlg.showModal();
  }
}

// --- Modal Capital Socio (#dCap) ---
function openCapModal(partnerId) {
  const partnersView = computePartnersView();
  const p = partnersView.find(x => x.id === partnerId);
  if (!p) return;
  state.activeCapPartnerId = partnerId;
  $("#capInfo").textContent = `${p.name} · Capital aportado: ${money(p.initialCapital)} · Saldo actual: ${money(p.currentBalance)}`;
  $("#capIn").value = "";
  $("#capSet").value = "";

  const dlg = $("#dCap");
  if (dlg && typeof dlg.showModal === "function" && !dlg.open) {
    dlg.showModal();
  }
}

function saveCapFromModal() {
  const partner = (state.data.partners || []).find(x => x.id === state.activeCapPartnerId);
  if (!partner) return;
  const addVal = Number($("#capIn")?.value || 0);
  const setRaw = $("#capSet")?.value;
  const hasSet = setRaw !== "" && setRaw !== null && setRaw !== undefined;

  let newCapital = Number(partner.capital || 0);
  if (hasSet) {
    newCapital = Math.max(0, Number(setRaw));
  } else if (addVal > 0) {
    newCapital = +(newCapital + addVal).toFixed(2);
  }

  const updated = {
    ...partner,
    capital: newCapital,
    balance: newCapital
  };
  queueUpsert("partners", updated);
  $("#dCap")?.close();
  renderAll();
  showToast("Capital de socio actualizado", "ok");
}

// --- Eliminar préstamo (#dDel) ---
function confirmDeleteLoan(loanId) {
  const loan = (state.data.loans || []).find(l => l.id === loanId);
  if (!loan) return;
  state.pendingDelete = loanId;
  $("#dlT").textContent = "Eliminar préstamo";
  $("#dlM").textContent = `¿Seguro que deseas eliminar el préstamo N° ${loan.number} de ${loan.first_name || ""} ${loan.last_name || ""}?`;
  const goBtn = $("#dlGo");
  if (goBtn) goBtn.textContent = "Eliminar";

  const dlg = $("#dDel");
  if (dlg && typeof dlg.showModal === "function" && !dlg.open) {
    dlg.showModal();
  }
}

function executePendingDelete() {
  if (!state.pendingDelete) return;
  const id = state.pendingDelete;
  queueDelete("loans", id);
  state.pendingDelete = null;
  $("#dDel")?.close();
  renderAll();
  if ($("#dCli")?.open && state.activeClientKey) {
    const remainingForClient = (state.data.loans || []).filter(l => getClientKeyFromLoan(l) === state.activeClientKey);
    if (remainingForClient.length > 0) openClientModal(state.activeClientKey);
    else $("#dCli")?.close();
  }
  showToast("Préstamo eliminado");
}

// --- Tema, logos, sesión y eventos globales ---
function applyAssetsLogos() {
  const assets = window.ASSETS || {};
  const logoUrl = assets.logo || assets.brandLogo || assets.img || "";
  if (!logoUrl) return;
  const hLogo = $("#hLogo");
  if (hLogo && !hLogo.getAttribute("src")) hLogo.src = logoUrl;
  const aLogo = $("#aLogo");
  if (aLogo && !aLogo.getAttribute("src")) aLogo.src = logoUrl;
  const lockImg = $("#lock img");
  if (lockImg && !lockImg.getAttribute("src")) lockImg.src = logoUrl;
}

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === "dark") root.setAttribute("data-theme", "dark");
  else if (theme === "light") root.setAttribute("data-theme", "light");
  else root.removeAttribute("data-theme");
  localStorage.setItem(THEME_KEY, theme);
  const sbTh = $("#sbTh");
  if (sbTh) sbTh.textContent = theme === "dark" ? "☀️ Modo claro" : "🌙 Modo oscuro";
}

function renderAll() {
  applyAssetsLogos();
  renderNav();
  renderView();
  updateCloudBadge();
}

function initSupabase() {
  const authPanel = $("#auth");
  if (authPanel) authPanel.hidden = true;

  const cfg = window.MC_CONFIG || window.SUPABASE_CONFIG || {};
  const url = cfg.supabaseUrl || cfg.SUPABASE_URL;
  const key = cfg.supabaseAnonKey || cfg.SUPABASE_ANON_KEY;
  if (url && key && window.supabase && typeof window.supabase.createClient === "function") {
    supabaseClient = window.supabase.createClient(url, key);
    supabaseClient.auth.getSession().then(({ data }) => {
      const user = data?.session?.user || null;
      state.user = user;
      const who = $("#who");
      if (who) who.textContent = user?.email || user?.user_metadata?.name || "Neon DB";
    }).catch(() => {
      const who = $("#who");
      if (who) who.textContent = "Neon DB";
    });
  } else {
    const who = $("#who");
    if (who) who.textContent = "Neon DB";
  }
}

function bindGlobalEvents() {
  $("#newLoan")?.addEventListener("click", () => openLoanModal(null));
  $("#cNew")?.addEventListener("click", () => {
    const client = buildClientsList(state.data.loans || []).find(c => c.key === state.activeClientKey);
    openLoanModal(null, client || null);
  });

  $("#addPartner")?.addEventListener("click", () => addPartnerRow("", ""));
  $("#amt")?.addEventListener("input", updateLoanCalcPreview);
  $("#mr")?.addEventListener("input", updateLoanCalcPreview);
  $("#er")?.addEventListener("input", updateLoanCalcPreview);
  $("#saveLoan")?.addEventListener("click", saveLoanFromModal);

  $("#pamt")?.addEventListener("input", () => {
    const loan = (state.data.loans || []).find(l => l.id === state.activePayLoanId);
    updatePayPreview(loan);
  });
  $("#pcat")?.addEventListener("change", () => {
    const loan = (state.data.loans || []).find(l => l.id === state.activePayLoanId);
    updatePayPreview(loan);
  });
  $("#savePay")?.addEventListener("click", savePayFromModal);

  $("#capSave")?.addEventListener("click", saveCapFromModal);
  $("#dlGo")?.addEventListener("click", executePendingDelete);

  $("#cloud")?.addEventListener("click", () => {
    if (state.syncStatus === "err" || state.syncStatus === "idle") syncNow();
  });

  $("#hLogo")?.addEventListener("click", () => {
    if (window.innerWidth < 900) {
      document.body.classList.toggle("menu");
    }
  });
  $("#scrim")?.addEventListener("click", () => {
    document.body.classList.remove("menu");
  });

  const toggleTheme = () => {
    const current = localStorage.getItem(THEME_KEY) || "system";
    applyTheme(current === "dark" ? "light" : "dark");
  };
  $("#thM")?.addEventListener("click", toggleTheme);
  $("#sbTh")?.addEventListener("click", toggleTheme);

  $("#sbNot")?.addEventListener("click", () => {
    const dlg = $("#dNot");
    if (dlg && typeof dlg.showModal === "function") dlg.showModal();
  });

  $("#sbOut")?.addEventListener("click", async () => {
    if (supabaseClient) {
      try { await supabaseClient.auth.signOut(); } catch (_) {}
    }
    showToast("Sesión cerrada");
  });

  $$("[data-close]").forEach(btn => {
    btn.addEventListener("click", () => {
      const dlg = btn.closest("dialog");
      if (dlg && typeof dlg.close === "function") dlg.close();
    });
  });

  window.addEventListener("online", () => {
    scheduleSync(200);
  });
}

document.addEventListener("DOMContentLoaded", () => {
  loadLocalState();
  applyTheme(localStorage.getItem(THEME_KEY) || "system");
  applyAssetsLogos();
  initSupabase();
  bindGlobalEvents();
  renderAll();
  syncNow();
});
