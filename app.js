'use strict';

/* CommVerge Onsite Log — dependency-free web version.
 * Records live in localStorage. Freshdesk writes go through the Cloudflare
 * Worker proxy (or a same-origin server proxy) and always require an
 * explicit confirmation.
 */

// Cloudflare Worker proxy that holds the Freshdesk API key server-side.
// GitHub Pages cannot run a backend, so this is the default sync endpoint.
const DEFAULT_SYNC_ENDPOINT = 'https://freshdesk-api-proxy.kssumhgc.workers.dev';

const RECORDS_KEY = 'onsiteLogRecords.v1';
const SETTINGS_KEY = 'onsiteLogSettings.v1';
// Bumped to v2 so any stale cached technician list (e.g. the old 16-agent
// list from the un-filtered /agents endpoint) is invalidated on next load.
const TECHNICIANS_KEY = 'onsiteLogTechnicians.v2';
const LAST_TECHNICIAN_KEY = 'onsiteLogLastTechnician.v1';

// Bundled fallback = active members of the Field Service Group (group_id 11000008814),
// matching the APK's group-based technician list. Kept in sync with Worker /agents.
const DEFAULT_TECHNICIANS = [
  { name: 'Shan Sum Field', id: 11046709194 },
  { name: 'Jeff Chan Field', id: 11046709196 },
  { name: 'Creighton Ho Field', id: 11046709199 },
  { name: 'Philip Li Field', id: 11048982344 },
  { name: 'Anthony.tsai.field', id: 11050912821 },
  { name: 'Ringo Cheung Field', id: 11051822557 }
];

const STATUS_TO_FRESHDESK = { Open: 2, Pending: 3, Resolved: 4, Closed: 5 };
const SYNC_STATES = new Set(['PENDING', 'SYNCED', 'FAILED']);
const $ = (id) => document.getElementById(id);

function readJSON(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch (_) {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (_) {
    showToast('Browser storage is full or unavailable. Export a JSON backup.', 'error');
    return false;
  }
}

function text(value) {
  return value == null ? '' : String(value);
}

function normalizeRecord(item) {
  const status = STATUS_TO_FRESHDESK[text(item.status)] ? text(item.status) : 'Open';
  const syncState = SYNC_STATES.has(text(item.syncState)) ? text(item.syncState) : 'PENDING';
  const ticketId = Number(item.freshdeskTicketId);
  return {
    id: text(item.id) || makeId(),
    engineer: text(item.engineer),
    engineerId: text(item.engineerId) || (Number(item.engineerId) ? String(item.engineerId) : ''),
    endUserName: text(item.endUserName),
    endUserEmail: text(item.endUserEmail),
    endUserPhone: text(item.endUserPhone),
    date: text(item.date),
    startTime: text(item.startTime),
    endTime: text(item.endTime),
    durationMinutes: Number.isFinite(Number(item.durationMinutes)) ? Number(item.durationMinutes) : 0,
    durationManual: Boolean(item.durationManual),
    description: text(item.description),
    location: text(item.location),
    parentTicketId: text(item.parentTicketId),
    status,
    syncState,
    freshdeskTicketId: Number.isFinite(ticketId) && ticketId > 0 ? ticketId : null,
    lastSyncError: item.lastSyncError ? text(item.lastSyncError) : '',
    createdAt: Number(item.createdAt) || Date.now(),
    updatedAt: Number(item.updatedAt) || Date.now()
  };
}

function loadRecords() {
  const value = readJSON(RECORDS_KEY, []);
  return Array.isArray(value) ? value.map(normalizeRecord) : [];
}

function loadSettings() {
  const value = readJSON(SETTINGS_KEY, {});
  return {
    syncEndpoint: text(value.syncEndpoint).trim() || DEFAULT_SYNC_ENDPOINT,
    manualTechnicians: text(value.manualTechnicians)
  };
}

function parseManualTechnicians(value) {
  const seen = new Set();
  const result = [];
  text(value).split(/\r?\n/).forEach((line) => {
    const parts = line.split('|');
    if (parts.length < 2) return;
    const name = parts[0].trim();
    const id = Number(parts[1].trim());
    if (!name || !Number.isFinite(id) || id <= 0 || seen.has(id)) return;
    seen.add(id);
    result.push({ name, id });
  });
  return result;
}

function loadTechnicians() {
  const manual = parseManualTechnicians(settings.manualTechnicians);
  if (manual.length) return manual;
  const cached = readJSON(TECHNICIANS_KEY, []);
  if (Array.isArray(cached) && cached.length) {
    return cached.filter((item) => item && text(item.name) && Number(item.id) > 0)
      .map((item) => ({ name: text(item.name), id: Number(item.id) }));
  }
  return DEFAULT_TECHNICIANS.map((item) => ({ ...item }));
}

let records = loadRecords();
let settings = loadSettings();
let technicians = loadTechnicians();
let toastTimer = null;

function makeId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
  return `record-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function pad(value) { return String(value).padStart(2, '0'); }

function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function localTime() {
  const now = new Date();
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function computeMinutes(start, end) {
  const parse = (value) => {
    const match = /^(\d{2}):(\d{2})$/.exec(text(value).trim());
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 23 || minutes > 59) return null;
    return hours * 60 + minutes;
  };
  const startMinutes = parse(start);
  const endMinutes = parse(end);
  if (startMinutes == null || endMinutes == null) return null;
  let difference = endMinutes - startMinutes;
  if (difference <= 0) difference += 24 * 60;
  return difference;
}

function formatDuration(minutes) {
  const value = Number(minutes) || 0;
  if (value <= 0) return '0m';
  const hours = Math.floor(value / 60);
  const mins = value % 60;
  if (hours && mins) return `${hours}h ${mins}m`;
  return hours ? `${hours}h` : `${mins}m`;
}

function parseManualDuration(value) {
  const input = text(value).trim().toLowerCase();
  if (!input) return null;
  if (/h/.test(input) && /m/.test(input)) {
    const hourMatch = /(\d+(?:\.\d+)?)\s*h/.exec(input);
    const minuteMatch = /(\d+)\s*m/.exec(input);
    if (!hourMatch && !minuteMatch) return null;
    return Math.floor((hourMatch ? Number(hourMatch[1]) * 60 : 0) + (minuteMatch ? Number(minuteMatch[1]) : 0));
  }
  if (input.endsWith('h')) {
    const hours = Number(input.slice(0, -1).trim());
    return Number.isFinite(hours) ? Math.floor(hours * 60) : null;
  }
  if (input.endsWith('m')) {
    const minutes = Number(input.slice(0, -1).trim());
    return Number.isFinite(minutes) ? Math.floor(minutes) : null;
  }
  const minutes = Number(input);
  return Number.isFinite(minutes) ? Math.floor(minutes) : null;
}

function escapeHTML(value) {
  return text(value).replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  })[character]);
}

function showToast(message, type = '') {
  const toast = $('toast');
  toast.textContent = message;
  toast.className = `toast ${type}`.trim();
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 6000);
}

function showView(view) {
  ['list', 'form', 'settings'].forEach((name) => {
    $(`${name}-view`).hidden = name !== view;
  });
  if (view === 'list') renderRecords();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderRecords() {
  const filter = $('filter-input').value.trim().toLowerCase();
  const filtered = records.filter((record) => {
    const haystack = [
      record.engineer, record.endUserName, record.endUserEmail, record.endUserPhone,
      record.location, record.description, record.parentTicketId, record.freshdeskTicketId,
      record.status
    ].join(' ').toLowerCase();
    return !filter || haystack.includes(filter);
  });
  $('record-count').textContent = `${filtered.length} of ${records.length} record${records.length === 1 ? '' : 's'}`;
  $('empty-state').hidden = filtered.length > 0;
  if (!filtered.length) {
    $('empty-state').querySelector('strong').textContent = records.length ? 'No matching records' : 'No records yet';
    $('empty-state').querySelector('p').textContent = records.length
      ? 'Try a different filter.' : 'Tap + Add record to create your first onsite work record.';
  }
  $('records').innerHTML = filtered.map((record) => {
    const statusClass = `status-${record.status.toLowerCase()}`;
    const ticket = record.freshdeskTicketId
      ? `<span class="record-ticket">Freshdesk ticket #${escapeHTML(record.freshdeskTicketId)}</span>` : '';
    const error = record.lastSyncError
      ? `<span class="record-error">Sync error: ${escapeHTML(record.lastSyncError)}</span>` : '';
    return `<article class="record-card" data-id="${escapeHTML(record.id)}">
      <div class="record-top">
        <div><h3 class="record-title">${escapeHTML(record.engineer || 'Unassigned')}</h3>
        <p class="record-customer">${escapeHTML(record.endUserName)} · ${escapeHTML(record.endUserPhone)}</p></div>
        <span class="status-badge ${statusClass}">${escapeHTML(record.status)}</span>
      </div>
      <div class="record-meta">
        <span>${escapeHTML(record.date || 'No date')} · ${escapeHTML(record.startTime || '--:--')}–${escapeHTML(record.endTime || '--:--')} · ${escapeHTML(formatDuration(record.durationMinutes))}</span>
        ${record.location ? `<span>${escapeHTML(record.location)}</span>` : ''}
        ${record.parentTicketId ? `<span>Parent ticket: ${escapeHTML(record.parentTicketId)}</span>` : ''}
        ${ticket}${error}
      </div>
      <div class="record-actions">
        <button class="secondary-button" type="button" data-action="edit">Edit</button>
        <button class="secondary-button" type="button" data-action="sync">Sync</button>
        <button class="danger-button" type="button" data-action="delete">Delete</button>
      </div>
    </article>`;
  }).join('');
}

function renderTechnicianOptions(selectedId) {
  const select = $('engineer');
  const selected = text(selectedId) || localStorage.getItem(LAST_TECHNICIAN_KEY) || '';
  select.innerHTML = technicians.map((technician) => {
    const isSelected = String(technician.id) === String(selected) ? ' selected' : '';
    return `<option value="${escapeHTML(technician.id)}"${isSelected}>${escapeHTML(technician.name)}</option>`;
  }).join('');
  if (!select.value && technicians.length) select.selectedIndex = 0;
}

function updateDuration() {
  if ($('durationManual').checked) return;
  const minutes = computeMinutes($('startTime').value, $('endTime').value);
  $('duration').value = minutes == null ? '' : formatDuration(minutes);
}

function openForm(record = null) {
  $('record-form').reset();
  $('form-error').hidden = true;
  $('record-id').value = record ? record.id : '';
  $('form-heading').textContent = record ? 'Edit record' : 'Add record';
  $('syncNow').checked = true;
  $('durationManual').checked = Boolean(record && record.durationManual);
  $('duration').readOnly = !($('durationManual').checked);
  if (record) {
    ['engineer', 'endUserName', 'endUserEmail', 'endUserPhone', 'location', 'date',
      'startTime', 'endTime', 'status', 'parentTicketId', 'description'].forEach((key) => {
      if ($(key)) $(key).value = record[key] || '';
    });
    renderTechnicianOptions(record.engineerId);
    $('duration').value = record.durationManual ? formatDuration(record.durationMinutes) : '';
  } else {
    $('date').value = localDate();
    $('startTime').value = localTime();
    $('endTime').value = localTime();
    renderTechnicianOptions();
  }
  updateDuration();
  showView('form');
}

function readForm() {
  const engineerSelect = $('engineer');
  const selected = engineersOption(engineerSelect);
  const manual = $('durationManual').checked;
  const calculated = computeMinutes($('startTime').value, $('endTime').value);
  const durationMinutes = manual ? parseManualDuration($('duration').value) : calculated;
  const record = {
    id: $('record-id').value || makeId(),
    engineer: selected ? selected.name : '',
    engineerId: selected ? String(selected.id) : '',
    endUserName: $('endUserName').value.trim(),
    endUserEmail: $('endUserEmail').value.trim(),
    endUserPhone: $('endUserPhone').value.trim(),
    date: $('date').value,
    startTime: $('startTime').value,
    endTime: $('endTime').value,
    durationMinutes: durationMinutes == null ? 0 : durationMinutes,
    durationManual: manual,
    description: $('description').value.trim(),
    location: $('location').value.trim(),
    parentTicketId: $('parentTicketId').value.trim(),
    status: $('status').value,
    syncNow: $('syncNow').checked
  };
  if (!record.engineer) throw new Error('Please select a field technician.');
  if (!record.endUserName || !record.endUserEmail || !record.endUserPhone || !record.description) {
    throw new Error('End user name, email, phone and description are required.');
  }
  if (!/^\S+@\S+\.\S+$/.test(record.endUserEmail)) throw new Error('Please enter a valid end user email.');
  if (!record.date || calculated == null) throw new Error('Please enter a valid date, start time and end time.');
  if (manual && (durationMinutes == null || durationMinutes <= 0)) {
    throw new Error('Enter a valid manual duration, for example 1.5h, 90m or 90.');
  }
  return record;
}

function engineersOption(select) {
  const option = select.options[select.selectedIndex];
  if (!option || !option.value) return null;
  return technicians.find((technician) => String(technician.id) === option.value) || {
    name: option.textContent, id: Number(option.value)
  };
}

function saveRecord(event) {
  event.preventDefault();
  let input;
  try {
    input = readForm();
  } catch (error) {
    $('form-error').textContent = error.message;
    $('form-error').hidden = false;
    return;
  }
  const existing = records.find((record) => record.id === input.id);
  const record = normalizeRecord({
    ...(existing || {}),
    ...input,
    createdAt: existing ? existing.createdAt : Date.now(),
    updatedAt: Date.now(),
    syncState: existing ? existing.syncState : 'PENDING',
    freshdeskTicketId: existing ? existing.freshdeskTicketId : null,
    lastSyncError: existing ? existing.lastSyncError : ''
  });
  delete record.syncNow;
  const index = records.findIndex((item) => item.id === record.id);
  if (index >= 0) records[index] = record; else records.unshift(record);
  if (!writeJSON(RECORDS_KEY, records)) return;
  localStorage.setItem(LAST_TECHNICIAN_KEY, record.engineerId);
  renderRecords();
  showView('list');
  showToast(existing ? 'Record updated and saved locally.' : 'Record saved locally.', 'success');
  if (input.syncNow) syncRecord(record);
}

function deleteRecord(id) {
  const record = records.find((item) => item.id === id);
  if (!record) return;
  if (!window.confirm(`Delete this local record for ${record.endUserName || 'this customer'}?\nThis does not delete the Freshdesk ticket.`)) return;
  records = records.filter((item) => item.id !== id);
  writeJSON(RECORDS_KEY, records);
  renderRecords();
  showToast('Local record deleted. Freshdesk ticket was not changed.', 'success');
}

async function responseJSON(response) {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) return response.json();
  const body = await response.text();
  if (contentType.includes('text/html') || /^\s*<!doctype html/i.test(body)) {
    throw new Error(`HTTP ${response.status} returned HTML instead of JSON. The sync endpoint may not be a deployed backend.`);
  }
  throw new Error(body.slice(0, 180) || `HTTP ${response.status}`);
}

async function syncRecord(record) {
  const action = record.freshdeskTicketId ? `update Freshdesk ticket #${record.freshdeskTicketId}` : 'create a Freshdesk ticket';
  if (!window.confirm(`Save and sync this record?\nThis will ${action}. Continue?`)) return;
  const endpoint = settings.syncEndpoint.replace(/\/$/, '');
  try {
    const response = await fetch(`${endpoint}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ record, confirmed: true })
    });
    const data = await responseJSON(response);
    if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
    const current = records.find((item) => item.id === record.id);
    if (current) {
      current.freshdeskTicketId = Number(data.ticketId) || current.freshdeskTicketId;
      current.syncState = 'SYNCED';
      current.lastSyncError = '';
      current.updatedAt = Date.now();
      writeJSON(RECORDS_KEY, records);
      renderRecords();
    }
    showToast(`Freshdesk sync successful${current && current.freshdeskTicketId ? ` · ticket #${current.freshdeskTicketId}` : ''}.`, 'success');
  } catch (error) {
    const current = records.find((item) => item.id === record.id);
    if (current) {
      current.syncState = 'FAILED';
      current.lastSyncError = text(error.message).slice(0, 500);
      current.updatedAt = Date.now();
      writeJSON(RECORDS_KEY, records);
      renderRecords();
    }
    showToast(`Saved locally, but Freshdesk sync failed: ${error.message}`, 'error');
  }
}

async function testConnection() {
  const status = $('connection-status');
  status.className = 'connection-status';
  status.textContent = 'Testing server-side Freshdesk connection…';
  try {
    const response = await fetch(`${settings.syncEndpoint.replace(/\/$/, '')}/test`, { headers: { 'Accept': 'application/json' } });
    const data = await responseJSON(response);
    if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
    status.className = 'connection-status success';
    status.textContent = 'Connection successful.';
  } catch (error) {
    status.className = 'connection-status error';
    status.textContent = `Connection failed: ${error.message}`;
  }
}

async function refreshTechnicians() {
  const manual = parseManualTechnicians(settings.manualTechnicians);
  if (manual.length) {
    showToast('A manual technician list is active; edit it in Settings instead.', 'error');
    return;
  }
  try {
    const response = await fetch(`${settings.syncEndpoint.replace(/\/$/, '')}/agents`, { headers: { 'Accept': 'application/json' } });
    const data = await responseJSON(response);
    if (!response.ok || !data.ok || !Array.isArray(data.technicians) || !data.technicians.length) {
      throw new Error(data.error || 'No technicians returned.');
    }
    technicians = data.technicians.map((item) => ({ name: text(item.name), id: Number(item.id) }))
      .filter((item) => item.name && item.id > 0);
    writeJSON(TECHNICIANS_KEY, technicians);
    renderTechnicianOptions();
    showToast(`Loaded ${technicians.length} technicians.`, 'success');
  } catch (error) {
    showToast(`Could not load technicians: ${error.message}. Bundled list retained.`, 'error');
  }
}

function exportRecords() {
  const blob = new Blob([JSON.stringify(records, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `onsite-log-records-${localDate()}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('JSON backup exported.', 'success');
}

function importRecords() {
  $('import-file').click();
}

async function handleImport(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed)) throw new Error('The backup must contain a JSON array of records.');
    const imported = parsed.map(normalizeRecord);
    if (!window.confirm(`Replace the ${records.length} local record(s) with ${imported.length} imported record(s)?`)) return;
    records = imported;
    writeJSON(RECORDS_KEY, records);
    renderRecords();
    showToast(`Imported ${imported.length} records.`, 'success');
  } catch (error) {
    showToast(`Import failed: ${error.message}`, 'error');
  }
}

function saveSettings() {
  settings = {
    syncEndpoint: $('sync-endpoint').value.trim() || DEFAULT_SYNC_ENDPOINT,
    manualTechnicians: $('manual-technicians').value.trim()
  };
  writeJSON(SETTINGS_KEY, settings);
  technicians = loadTechnicians();
  renderTechnicianOptions();
  showToast('Settings saved.', 'success');
  showView('list');
}

function bindEvents() {
  $('add-button').addEventListener('click', () => openForm());
  $('back-button').addEventListener('click', () => showView('list'));
  $('cancel-button').addEventListener('click', () => showView('list'));
  $('settings-button').addEventListener('click', () => {
    $('sync-endpoint').value = settings.syncEndpoint;
    $('manual-technicians').value = settings.manualTechnicians;
    $('connection-status').textContent = '';
    showView('settings');
  });
  $('settings-back-button').addEventListener('click', () => showView('list'));
  $('save-settings').addEventListener('click', saveSettings);
  $('test-connection').addEventListener('click', testConnection);
  $('refresh-technicians').addEventListener('click', refreshTechnicians);
  $('refresh-technicians-settings').addEventListener('click', refreshTechnicians);
  $('export-button').addEventListener('click', exportRecords);
  $('import-button').addEventListener('click', importRecords);
  $('import-file').addEventListener('change', handleImport);
  $('filter-input').addEventListener('input', renderRecords);
  $('record-form').addEventListener('submit', saveRecord);
  $('startTime').addEventListener('input', updateDuration);
  $('endTime').addEventListener('input', updateDuration);
  $('durationManual').addEventListener('change', () => {
    $('duration').readOnly = !$('durationManual').checked;
    if ($('durationManual').checked) {
      const minutes = computeMinutes($('startTime').value, $('endTime').value);
      $('duration').value = minutes == null ? '' : formatDuration(minutes);
    } else updateDuration();
  });
  $('records').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const card = button.closest('.record-card');
    const record = records.find((item) => item.id === card.dataset.id);
    if (!record) return;
    if (button.dataset.action === 'edit') openForm(record);
    if (button.dataset.action === 'delete') deleteRecord(record.id);
    if (button.dataset.action === 'sync') syncRecord(record);
  });
}

bindEvents();
renderTechnicianOptions();
renderRecords();
