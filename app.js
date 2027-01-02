// Commverge Solutions Ltd Work Logging — Freshdesk real-time mode.
// Records are NOT stored on this device. Freshdesk tickets are the single
// source of truth: the list is fetched live from the Worker proxy and
// auto-refreshed every 20s, so everyone (website or APK) sees the same data.

const STORAGE_PREFIX = "commverge-onsitelog";
const SETTINGS_KEY = `${STORAGE_PREFIX}:settings`;
const DEFAULT_ENDPOINT = "https://freshdesk-api-proxy.kssumhgc.workers.dev";
const FALLBACK_TECHNICIANS = [
  { name: "Shan Sum Field", agentId: 11046709194 },
  { name: "Coco So", agentId: 11043020391 },
  { name: "Rico Chan", agentId: 11046769509 },
  { name: "William Yeung", agentId: 11046771883 },
  { name: "Wilson Yip", agentId: 11047309842 },
  { name: "Ka Chun Chu", agentId: 11047313653 }
];
const REFRESH_INTERVAL_MS = 20000;

const initialSettings = loadSettings();

const state = {
  settings: initialSettings,
  technicians: loadTechniciansFromSettings(initialSettings),
  records: [],          // always mirrored from Freshdesk, never persisted
  editingId: "",
  refreshTimer: null,
  lastUpdated: null
};

const el = (id) => document.getElementById(id);

init();

function init() {
  bindNavigation();
  bindForm();
  bindSettings();
  bindList();
  fillDefaults(null);
  renderTechnicians("");
  loadRecords();
  startAutoRefresh();
}

// ---- Navigation (views toggle via the hidden attribute) ----
function bindNavigation() {
  el("settings-button").addEventListener("click", () => showView("settings"));
  el("back-button").addEventListener("click", () => showView("list"));
  el("settings-back-button").addEventListener("click", () => showView("list"));
  el("add-button").addEventListener("click", () => openForm(null));
}

function showView(name) {
  el("list-view").hidden = name !== "list";
  el("form-view").hidden = name !== "form";
  el("settings-view").hidden = name !== "settings";
  window.scrollTo({ top: 0 });
  if (name === "list") loadRecords();
}

// ---- Form ----
function bindForm() {
  el("record-form").addEventListener("submit", saveRecord);
  el("cancel-button").addEventListener("click", () => showView("list"));
  el("refresh-technicians").addEventListener("click", loadTechnicians);
  ["date", "endDate", "startTime", "endTime"].forEach((id) => {
    el(id).addEventListener("change", () => {
      if (id === "date" && !el("endDate").value) el("endDate").value = el("date").value;
      if (!el("durationManual").checked) calculateDuration();
    });
  });
  el("durationManual").addEventListener("change", (event) => {
    const input = el("duration");
    input.readOnly = !event.target.checked;
    if (event.target.checked) {
      input.value = "";
      input.focus();
    } else {
      calculateDuration();
    }
  });
}

function openForm(record) {
  el("record-form").reset();
  el("form-error").hidden = true;
  el("duration").readOnly = true;
  state.editingId = record ? record.id : "";
  fillDefaults(record);
  el("form-heading").textContent = record ? "Edit record" : "Add record";
  showView("form");
}

function fillDefaults(record) {
  el("endUserName").value = record?.endUserName || "";
  el("endUserEmail").value = record?.endUserEmail || "";
  el("endUserPhone").value = record?.endUserPhone || "";
  el("date").value = record?.date || todayISO();
  el("endDate").value = record?.endDate || record?.date || todayISO();
  el("startTime").value = record?.startTime || "";
  el("endTime").value = record?.endTime || "";
  el("status").value = record?.status || "Open";
  el("location").value = record?.location || "";
  el("description").value = record?.description || "";
  el("parentTicketId").value = record?.parentTicketId || "";
  el("durationManual").checked = Boolean(record?.durationManual);
  el("duration").readOnly = !el("durationManual").checked;
  el("duration").value = record
    ? (record.durationManual ? String(record.durationMinutes) : formatDuration(record.durationMinutes))
    : "";
  renderTechnicians(record?.engineerId || String(state.settings.lastTechnicianId || ""));
}

function bindList() {
  el("filter-input").addEventListener("input", renderRecords);
  el("export-button").addEventListener("click", exportRecords);
}

// ---- Real-time loading: Freshdesk is the source of truth ----
function startAutoRefresh() {
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(() => {
    if (document.visibilityState === "visible" && !el("list-view").hidden) {
      loadRecords(true);
    }
  }, REFRESH_INTERVAL_MS);
}

async function loadRecords(silent = false) {
  const endpoint = normalizeEndpoint(state.settings.syncEndpoint);
  try {
    const response = await fetch(`${endpoint}/records?limit=100`, { headers: { Accept: "application/json" } });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    state.records = (payload.records || []).map(normalizeRecord);
    state.lastUpdated = new Date();
    renderRecords();
    setLiveIndicator(false);
  } catch (error) {
    if (!silent) showToast(`Could not load records from Freshdesk: ${error.message}`, "error");
    setLiveIndicator(true);
  }
}

function setLiveIndicator(failed) {
  const node = el("live-indicator");
  if (!node) return;
  if (failed) {
    node.textContent = "Live sync: connection problem — retrying…";
    node.classList.add("error");
  } else if (state.lastUpdated) {
    node.textContent = `Live from Freshdesk · updated ${state.lastUpdated.toLocaleTimeString()}`;
    node.classList.remove("error");
  }
}

function normalizeRecord(record) {
  const freshdeskTicketId = Number(record.freshdeskTicketId) || null;
  return {
    id: String(record.id || freshdeskTicketId || createId()),
    engineer: text(record.engineer),
    engineerId: text(record.engineerId),
    endUserName: text(record.endUserName),
    endUserEmail: text(record.endUserEmail),
    endUserPhone: text(record.endUserPhone),
    date: text(record.date),
    endDate: text(record.endDate) || text(record.date),
    startTime: text(record.startTime),
    endTime: text(record.endTime),
    durationMinutes: Number(record.durationMinutes) || computeMinutes(record.startTime, record.endTime, text(record.date), text(record.endDate) || text(record.date)),
    durationManual: Boolean(record.durationManual),
    description: text(record.description),
    location: text(record.location),
    parentTicketId: text(record.parentTicketId),
    status: ["Open", "Pending", "Resolved", "Closed"].includes(record.status) ? record.status : "Open",
    freshdeskTicketId,
    createdAt: Number(record.createdAt) || Date.now(),
    updatedAt: Number(record.updatedAt) || Date.now()
  };
}

// ---- Save: write straight to Freshdesk, then refresh the live list ----
async function saveRecord(event) {
  event.preventDefault();
  const record = readForm();
  const validationError = validateRecord(record);
  if (validationError) {
    el("form-error").textContent = validationError;
    el("form-error").hidden = false;
    return;
  }
  const action = state.editingId ? "update" : "create";
  const confirmed = window.confirm(
    `${action === "update" ? "Update" : "Create"} the Freshdesk ticket for this record?\n\n` +
    `Engineer: ${record.engineer}\nEnd user: ${record.endUserName}\nDate: ${record.date} ${record.startTime} - ${record.endDate} ${record.endTime}`
  );
  if (!confirmed) return;

  try {
    const result = await syncRecord(record);
    showToast(`Freshdesk ticket #${result.ticketId} ${result.action}.`, "success");
    await loadRecords(true);
    showView("list");
  } catch (error) {
    el("form-error").textContent = `Freshdesk sync failed: ${error.message}`;
    el("form-error").hidden = false;
  }
}

async function syncRecord(record) {
  const endpoint = normalizeEndpoint(state.settings.syncEndpoint);
  const payload = {
    confirmed: true,
    record: {
      ...record,
      durationMinutes: record.durationManual ? Number(record.durationMinutes) : computeMinutes(record.startTime, record.endTime, record.date, record.endDate),
      updatedAt: new Date().toISOString()
    }
  };
  const response = await fetch(`${endpoint}/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
  return result;
}

async function deleteRecord(id) {
  const record = state.records.find((item) => item.id === id);
  if (!record) return;
  if (!record.freshdeskTicketId) {
    showToast("This record has no Freshdesk ticket to delete.", "error");
    return;
  }
  const confirmed = window.confirm(`Delete Freshdesk ticket #${record.freshdeskTicketId}? This cannot be undone.`);
  if (!confirmed) return;
  const endpoint = normalizeEndpoint(state.settings.syncEndpoint);
  try {
    const response = await fetch(`${endpoint}/records/${record.freshdeskTicketId}`, { method: "DELETE" });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
    showToast(`Freshdesk ticket #${record.freshdeskTicketId} deleted.`, "success");
    await loadRecords(true);
  } catch (error) {
    showToast(`Delete failed: ${error.message}`, "error");
  }
}

function readForm() {
  const existing = state.records.find((record) => record.id === state.editingId);
  const technicianName = el("engineer").value;
  const technician = findTechnician(technicianName);
  const startTime = el("startTime").value;
  const endTime = el("endTime").value;
  const durationMinutes = el("durationManual").checked
    ? parseManualDuration(el("duration").value)
    : computeMinutes(startTime, endTime, el("date").value, el("endDate").value);
  return {
    ...(existing || {}),
    id: existing?.id || createId(),
    engineer: technician?.name || technicianName,
    engineerId: technician ? String(technician.agentId) : "",
    endUserName: el("endUserName").value.trim(),
    endUserEmail: el("endUserEmail").value.trim(),
    endUserPhone: el("endUserPhone").value.trim(),
    location: el("location").value.trim(),
    date: el("date").value,
    endDate: el("endDate").value || el("date").value,
    startTime,
    endTime,
    durationMinutes,
    durationManual: el("durationManual").checked,
    status: el("status").value,
    parentTicketId: el("parentTicketId").value.trim(),
    description: el("description").value.trim(),
    freshdeskTicketId: existing?.freshdeskTicketId || null,
    createdAt: existing?.createdAt || Date.now(),
    updatedAt: Date.now()
  };
}

function validateRecord(record) {
  if (!record.engineer) return "Technician is required.";
  if (!record.endUserName) return "End user name is required.";
  if (!record.endUserEmail) return "End user email is required.";
  if (!validEmail(record.endUserEmail)) return "End user email is invalid.";
  if (!record.date) return "Date is required.";
  if (!record.startTime || !record.endTime) return "Start and end time are required.";
  if (!record.endDate) return "End date is required.";
  if (record.endDate < record.date) return "End date cannot be before the start date.";
  if (!record.description) return "Description is required.";
  if (record.durationManual && (!Number.isFinite(record.durationMinutes) || record.durationMinutes <= 0)) return "Enter a valid manual duration.";
  return "";
}

// ---- Rendering ----
function renderRecords() {
  const query = el("filter-input").value.trim().toLowerCase();
  const records = state.records
    .filter((record) => {
      if (!query) return true;
      return [record.engineer, record.endUserName, record.endUserEmail, record.location, record.description, record.parentTicketId, record.date, record.freshdeskTicketId]
        .join(" ")
        .toLowerCase()
        .includes(query);
    })
    .sort((a, b) => new Date(`${b.endDate || b.date}T${b.endTime || "00:00"}`) - new Date(`${a.endDate || a.date}T${a.endTime || "00:00"}`));

  el("record-count").textContent = `${records.length} of ${state.records.length} records`;
  const container = el("records");
  container.innerHTML = "";
  el("empty-state").hidden = records.length > 0;

  records.forEach((record) => container.append(recordCard(record)));
}

function recordCard(record) {
  const card = document.createElement("article");
  card.className = "record-card";
  const duration = record.durationManual ? `${record.durationMinutes}m manual` : formatDuration(computeMinutes(record.startTime, record.endTime));
  const syncLabel = record.freshdeskTicketId ? `Freshdesk #${record.freshdeskTicketId}` : "Not synced";

  const header = document.createElement("div");
  header.className = "record-header";
  const title = document.createElement("div");
  const endTimeLabel = record.endDate && record.endDate !== record.date
    ? `${escapeHtml(record.endDate)} ${escapeHtml(record.endTime)}`
    : escapeHtml(record.endTime);
  title.innerHTML = `<strong>${escapeHtml(record.engineer)}</strong><span>${escapeHtml(record.date)} · ${escapeHtml(record.startTime)}-${endTimeLabel}</span>`;
  const chips = document.createElement("div");
  chips.className = "chips";
  chips.innerHTML = `<span class="chip ${record.freshdeskTicketId ? "ok" : "warn"}">${escapeHtml(syncLabel)}</span><span class="chip ${statusClass(record.status)}">${escapeHtml(record.status)}</span>`;
  header.append(title, chips);

  const meta = document.createElement("div");
  meta.className = "record-meta";
  meta.innerHTML = [
    pill("End user", record.endUserName),
    pill("Email", record.endUserEmail),
    pill("Phone", record.endUserPhone || "-"),
    pill("Duration", duration),
    pill("Location", record.location || "-"),
    record.parentTicketId ? pill("Parent", record.parentTicketId) : ""
  ].filter(Boolean).join("");

  const description = document.createElement("p");
  description.className = "record-description";
  description.textContent = record.description;

  const actions = document.createElement("div");
  actions.className = "record-actions";
  const edit = document.createElement("button");
  edit.className = "secondary-button compact";
  edit.textContent = "Edit";
  edit.addEventListener("click", () => openForm(record));
  const remove = document.createElement("button");
  remove.className = "secondary-button compact danger";
  remove.textContent = "Delete";
  remove.addEventListener("click", () => deleteRecord(record.id));
  actions.append(edit, remove);

  card.append(header, meta, description, actions);
  return card;
}

function pill(label, value) {
  return `<span class="pill"><b>${escapeHtml(label)}</b>${escapeHtml(value || "-")}</span>`;
}

function statusClass(status) {
  return { Open: "open", Pending: "pending", Resolved: "resolved", Closed: "closed" }[status] || "open";
}

// ---- Settings ----
function bindSettings() {
  el("save-settings").addEventListener("click", saveSettings);
  el("test-connection").addEventListener("click", testConnection);
  el("refresh-technicians-settings").addEventListener("click", loadTechnicians);
  el("sync-endpoint").value = state.settings.syncEndpoint;
  el("manual-technicians").value = state.settings.manualTechnicians || "";
}

function saveSettings() {
  state.settings.syncEndpoint = normalizeEndpoint(el("sync-endpoint").value);
  state.settings.manualTechnicians = el("manual-technicians").value.trim();
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  el("sync-endpoint").value = state.settings.syncEndpoint;
  state.technicians = loadTechniciansFromSettings();
  renderTechnicians();
  showToast("Settings saved.", "success");
}

async function testConnection() {
  const endpoint = normalizeEndpoint(el("sync-endpoint").value);
  state.settings.syncEndpoint = endpoint;
  el("sync-endpoint").value = endpoint;
  const status = el("connection-status");
  status.textContent = "Testing…";
  status.classList.remove("success", "error");
  try {
    const response = await fetch(`${endpoint}/test`, { headers: { Accept: "application/json" } });
    const payload = await response.json();
    if (payload.ok) {
      status.textContent = "Freshdesk connection OK.";
      status.classList.add("success");
    } else {
      status.textContent = `Connection failed: ${payload.error || "unknown"}`;
      status.classList.add("error");
    }
  } catch (error) {
    status.textContent = `Connection failed: ${error.message}`;
    status.classList.add("error");
  }
}

async function loadTechnicians() {
  const endpoint = normalizeEndpoint(el("sync-endpoint")?.value || state.settings.syncEndpoint);
  showToast("Loading technicians from Freshdesk…");
  try {
    const response = await fetch(`${endpoint}/agents`, { headers: { Accept: "application/json" } });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    state.technicians = payload.technicians.map((tech) => ({ name: tech.name, agentId: tech.id }));
    state.settings.manualTechnicians = "";
    el("manual-technicians").value = "";
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    renderTechnicians();
    showToast(`Loaded ${state.technicians.length} technicians.`, "success");
  } catch (error) {
    showToast(`Could not load technicians: ${error.message}`, "error");
  }
}

function loadSettings() {
  try {
    return { syncEndpoint: DEFAULT_ENDPOINT, manualTechnicians: "", lastTechnicianId: "", ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") };
  } catch {
    return { syncEndpoint: DEFAULT_ENDPOINT, manualTechnicians: "", lastTechnicianId: "" };
  }
}

function loadTechniciansFromSettings(settings = state.settings) {
  const manual = (settings.manualTechnicians || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseTechnicianLine)
    .filter(Boolean);
  return manual.length ? manual : FALLBACK_TECHNICIANS;
}

function parseTechnicianLine(line) {
  const [name, id] = line.split("|").map((part) => part.trim());
  const agentId = Number(id);
  if (!name || !Number.isFinite(agentId) || agentId <= 0) return null;
  return { name, agentId };
}

function renderTechnicians(selectedId = "") {
  const select = el("engineer");
  select.innerHTML = "";
  state.technicians.forEach((tech) => {
    const option = document.createElement("option");
    option.value = tech.name;
    option.textContent = tech.name;
    select.append(option);
  });
  const remembered = state.technicians.find((tech) => String(tech.agentId) === String(selectedId || state.settings.lastTechnicianId));
  select.value = remembered?.name || state.technicians[0]?.name || "";
  if (select.value) state.settings.lastTechnicianId = findTechnician(select.value)?.agentId || "";
}

function findTechnician(name) {
  return state.technicians.find((tech) => tech.name === name);
}

// ---- Export: snapshot of the live list (records themselves live in Freshdesk) ----
function exportRecords() {
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), source: "freshdesk", records: state.records }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `commverge-onsitelog-${todayISO()}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

// ---- Helpers ----
function normalizeEndpoint(value) {
  const fallback = DEFAULT_ENDPOINT;
  const input = String(value || fallback).trim() || fallback;
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol)) return fallback;
    url.pathname = url.pathname.replace(/\/+$/, "");
    return url.toString().replace(/\/$/, "");
  } catch {
    return fallback;
  }
}

function computeMinutes(start, end, startDate = "", endDate = "") {
  const s = parseTime(start);
  const e = parseTime(end);
  if (s === null || e === null) return 0;
  // When both dates are given (new records / records with endDate), cross-midnight
  // work is computed from real datetimes so multi-day spans are exact.
  if (startDate && endDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate) && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    const startMs = new Date(`${startDate}T${start}:00`).getTime();
    const endMs = new Date(`${endDate}T${end}:00`).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
      const diff = Math.round((endMs - startMs) / 60000);
      return diff > 0 ? diff : 0;
    }
  }
  let diff = e - s;
  if (diff < 0) diff += 24 * 60;
  return diff;
}

function parseTime(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value || "").trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function formatDuration(minutes) {
  const safe = Math.max(0, Number(minutes) || 0);
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  if (hours && mins) return `${hours}h ${mins}m`;
  if (hours) return `${hours}h`;
  return `${mins}m`;
}

function parseManualDuration(value) {
  const input = String(value || "").trim().toLowerCase();
  if (!input) return 0;
  let match = /^(\d+(?:\.\d+)?)h(?:\s*(\d+)m?)?$/.exec(input);
  if (match) return Math.floor(Number(match[1]) * 60 + (Number(match[2]) || 0));
  match = /^(\d+)m$/.exec(input);
  if (match) return Number(match[1]);
  match = /^(\d+(?:\.\d+)?)$/.exec(input);
  if (match) return Math.floor(Number(match[1]));
  return 0;
}

function calculateDuration() {
  const minutes = computeMinutes(el("startTime").value, el("endTime").value, el("date").value, el("endDate").value);
  el("duration").value = minutes ? formatDuration(minutes) : "";
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function todayISO() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function createId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `rec-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function text(value) {
  return String(value ?? "").trim();
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

let toastTimer = null;
function showToast(message, type = "") {
  const toast = el("toast");
  toast.textContent = message;
  toast.classList.remove("error", "success");
  if (type) toast.classList.add(type);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3600);
}