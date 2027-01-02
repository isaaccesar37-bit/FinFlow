import { auth, db, firebaseConfigured } from './firebase-config.js';
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail, signOut, onAuthStateChanged, updateProfile, setPersistence, browserLocalPersistence } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import { collection, doc, getDocFromServer, getDocs, onSnapshot, setDoc, serverTimestamp, writeBatch } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';

let mode = 'login';
let activeUid = null;
let cloudReady = false;
let cloudWriteQueue = Promise.resolve();
let pendingCloudWrites = 0;
let localSnapshot = null;
let cloudSnapshot = null;
let unsubscribeCloud = null;
let unsubscribeHistory = null;
let historyReadTimer;
let historySubscription = 0;
let historyWriteTimer;
const pendingHistorySync = new Map();
let confirmedHistory = null;
let historyResetInProgress = false;
const localProfileOwnerKey = 'finflow_local_profile_owner_v1';
const localProfileCacheKey = uid => `finflow_local_profile_cache_v1_${uid}`;
let activeLocalProfileUid = (() => { try { return localStorage.getItem(localProfileOwnerKey) || null; } catch { return null; } })();
let skipDeviceUnlockUidOnce = null;
let deviceUnlockAttemptActive = false;
const preservedLocalKey = uid => `finflow_preserved_local_v1_${uid}`;
function preserveLocalBeforeCloud(uid, data) {
  try {
    const key = preservedLocalKey(uid);
    // Keep the first recovery copy until the user explicitly resolves it.
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data }));
    return true;
  } catch (error) { console.error('Não foi possível preservar a cópia local.', error); return false; }
}
const pendingCloudStateKey = uid => `finflow_pending_cloud_state_v1_${uid}`;
const pendingHistoryResetKey = uid => `finflow_pending_history_reset_v1_${uid}`;
function readPendingCloudState(uid) {
  try {
    const pending = JSON.parse(localStorage.getItem(pendingCloudStateKey(uid)) || 'null');
    return pending?.uid === uid && Number.isFinite(pending.savedAt) ? pending : null;
  } catch { return null; }
}
function markPendingCloudState(uid) {
  const pending = { uid, savedAt: Date.now(), token: `${Date.now()}_${Math.random().toString(36).slice(2, 10)}` };
  try { localStorage.setItem(pendingCloudStateKey(uid), JSON.stringify(pending)); } catch (error) { console.warn('Não foi possível marcar a sincronização pendente.', error); }
  return pending;
}
function clearPendingCloudState(uid, token) {
  const key = pendingCloudStateKey(uid);
  try {
    const pending = JSON.parse(localStorage.getItem(key) || 'null');
    if (!token || pending?.token === token) localStorage.removeItem(key);
  } catch { localStorage.removeItem(key); }
}
const displayPreferenceFields = ['balance', 'income', 'expense', 'reserves', 'credit'];
const normalizeDisplayPreferences = value => Array.isArray(value)
  ? displayPreferenceFields.filter(field => value.includes(field))
  : null;
const normalizeCyclePreferences = value => {
  if (!value || typeof value !== 'object') return null;
  const mode = value.mode === 'custom' ? 'custom' : value.mode === 'calendar' ? 'calendar' : null;
  const startDay = Number(value.startDay);
  return mode && Number.isInteger(startDay) && startDay >= 1 && startDay <= 31 ? { mode, startDay } : null;
};
const bankOrderPendingKey = uid => `finflow_pending_bank_order_v1_${uid}`;
const normalizeBankOrder = value => Array.isArray(value) ? [...new Set(value.filter(id => id != null).map(String))] : null;
function readPendingBankOrder(uid) {
  try {
    const pending = JSON.parse(localStorage.getItem(bankOrderPendingKey(uid)) || 'null');
    return pending?.uid === uid && Number.isFinite(pending.savedAt) ? pending : null;
  } catch { return null; }
}
function markPendingBankOrder(uid) {
  const pending = { uid, savedAt: Date.now(), token: `${Date.now()}_${Math.random().toString(36).slice(2, 10)}` };
  try { localStorage.setItem(bankOrderPendingKey(uid), JSON.stringify(pending)); } catch (error) { console.warn('Não foi possível marcar a ordem dos bancos pendente.', error); }
  return pending;
}
function clearPendingBankOrder(uid, token) {
  try {
    const key = bankOrderPendingKey(uid);
    const pending = JSON.parse(localStorage.getItem(key) || 'null');
    if (!token || pending?.token === token) localStorage.removeItem(key);
  } catch { localStorage.removeItem(bankOrderPendingKey(uid)); }
}
const screen = document.getElementById('auth-screen');
const loading = document.getElementById('app-loading');
const showError = message => { const el=document.getElementById('auth-error'); el.textContent=message; el.classList.remove('hidden','text-emerald-600'); el.classList.add('text-rose-600'); };
const knownAccountsStorageKey = 'finflow_known_accounts_v1';
const knownAccountNamesStorageKey = 'finflow_known_account_names_v1';
const preferredAccountStorageKey = 'finflow_preferred_account_v1';
const finflowDeviceIdKey = 'finflow_device_id_v1';
const finflowDeviceNameKey = uid => `finflow_device_name_v1_${uid}`;
function getFinflowDeviceId() {
  try {
    let id = localStorage.getItem(finflowDeviceIdKey);
    if (!id) {
      id = globalThis.crypto?.randomUUID?.() || `device_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(finflowDeviceIdKey, id);
    }
    return id;
  } catch { return `session_${Date.now().toString(36)}`; }
}
function getFinflowDeviceKind() {
  const ua = navigator.userAgent || '';
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua)) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'Tablet';
  if (/Android|iPhone|iPod|Mobile/i.test(ua)) return 'Celular';
  return 'Computador';
}
function getFinflowDeviceName(uid) {
  try { return localStorage.getItem(finflowDeviceNameKey(uid))?.trim() || getFinflowDeviceKind(); }
  catch { return getFinflowDeviceKind(); }
}
function formatDeviceTimestamp(value) {
  const date = value?.toDate?.() || (value ? new Date(value) : null);
  return date && Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(date)
    : '';
}
async function refreshFinflowDeviceList(uid = activeUid) {
  const list = document.getElementById('finflow-device-list');
  if (!list || !uid || uid !== activeUid) return;
  try {
    const snapshot = await getDocs(collection(db, 'users', uid, 'devices'));
    if (uid !== activeUid) return;
    const ownId = getFinflowDeviceId();
    const devices = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    list.replaceChildren();
    if (!devices.some(device => device.id === ownId)) devices.push({ id: ownId, name: getFinflowDeviceName(uid), kind: getFinflowDeviceKind() });
    devices.sort((a, b) => (a.id === ownId ? -1 : b.id === ownId ? 1 : (b.lastSeenAt?.toMillis?.() || 0) - (a.lastSeenAt?.toMillis?.() || 0)));
    devices.forEach(device => {
      const row = document.createElement('div');
      row.className = 'rounded-xl border border-slate-200 bg-white px-3 py-2.5 dark:border-slate-700 dark:bg-slate-900';
      const top = document.createElement('div');
      top.className = 'flex items-start justify-between gap-3';
      const left = document.createElement('div');
      left.className = 'min-w-0';
      const title = document.createElement('p');
      title.className = 'truncate text-xs font-semibold text-slate-800 dark:text-slate-100';
      title.textContent = device.name || device.kind || 'Aparelho';
      const detail = document.createElement('p');
      detail.className = 'mt-0.5 text-[10px] text-slate-500 dark:text-slate-400';
      const sentAt = formatDeviceTimestamp(device.lastSyncAt);
      detail.textContent = sentAt ? `Último envio à nuvem: ${sentAt}` : 'Ainda não enviou alterações à nuvem';
      left.append(title, detail);
      top.append(left);
      const right = document.createElement('div');
      right.className = 'flex shrink-0 items-center gap-2';
      const badge = device.id === ownId ? document.createElement('span') : null;
      if (badge) {
        badge.className = 'finflow-current-device-badge rounded-full px-2 py-1 text-[10px] font-bold';
        badge.textContent = 'Este aparelho';
        right.append(badge);
      }
      if (device.id === ownId) {
        const editButton = document.createElement('button');
        editButton.type = 'button';
        editButton.className = 'inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[10px] font-semibold text-slate-700 transition hover:border-brand-400 hover:text-brand-600 dark:border-slate-700 dark:text-slate-200 dark:hover:text-brand-300';
        editButton.setAttribute('aria-label', `Editar nome de ${device.name || device.kind || 'aparelho'}`);
        editButton.innerHTML = '<i class="ph ph-pencil-simple text-sm" aria-hidden="true"></i><span>Editar</span>';
        editButton.addEventListener('click', () => {
        if (row.querySelector('.finflow-device-editor')) return;
        const editor = document.createElement('div');
        editor.className = 'finflow-device-editor mt-2 flex flex-wrap gap-2';
        const input = document.createElement('input');
        input.type = 'text';
        input.maxLength = 40;
        input.value = device.name || device.kind || '';
        input.setAttribute('aria-label', 'Nome do aparelho');
        input.className = 'min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 outline-none focus:border-brand-400 dark:border-slate-700 dark:bg-slate-950 dark:text-white';
        const save = document.createElement('button');
        save.type = 'button';
        save.textContent = 'Salvar';
        save.className = 'rounded-lg bg-brand-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-brand-500';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = 'Cancelar';
        cancel.className = 'rounded-lg px-2 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800';
        cancel.addEventListener('click', () => editor.remove());
        save.addEventListener('click', async () => {
          const name = input.value.trim();
          if (!name) { input.focus(); return; }
          save.disabled = true;
          save.textContent = 'Salvando…';
          try {
            if (device.id === ownId) localStorage.setItem(finflowDeviceNameKey(uid), name);
            await setDoc(doc(db, 'users', uid, 'devices', device.id), { name }, { merge: true });
            window.showToast?.('Nome do aparelho atualizado.');
            await refreshFinflowDeviceList(uid);
          } catch (error) {
            console.warn('Não foi possível salvar o nome do aparelho.', error);
            save.disabled = false;
            save.textContent = 'Salvar';
            window.showToast?.('Não foi possível salvar o nome. Confira a conexão e tente novamente.', 'error');
          }
        });
        input.addEventListener('keydown', event => {
          if (event.key === 'Enter') save.click();
          if (event.key === 'Escape') editor.remove();
        });
        editor.append(input, save, cancel);
        row.append(editor);
        input.focus();
        input.select();
        });
        right.append(editButton);
      }
      top.append(left, right);
      row.append(top);
      list.append(row);
    });
  } catch (error) {
    console.warn('Não foi possível consultar os aparelhos conectados.', error);
    list.innerHTML = '<p class="text-xs text-slate-500 dark:text-slate-400">Não foi possível consultar os aparelhos agora.</p>';
  }
}
async function registerFinflowDevice(uid = activeUid) {
  if (!uid || uid !== activeUid || !cloudReady) return;
  const id = getFinflowDeviceId();
  const kind = getFinflowDeviceKind();
  const name = getFinflowDeviceName(uid);
  try {
    await setDoc(doc(db, 'users', uid, 'devices', id), { name, kind, lastSeenAt: serverTimestamp() }, { merge: true });
    await refreshFinflowDeviceList(uid);
  } catch (error) { console.warn('Não foi possível registrar este aparelho na nuvem.', error); }
}
async function recordFinflowDeviceSync(uid = activeUid) {
  if (!uid || uid !== activeUid || !cloudReady) return;
  try {
    await setDoc(doc(db, 'users', uid, 'devices', getFinflowDeviceId()), {
      name: getFinflowDeviceName(uid), kind: getFinflowDeviceKind(), lastSeenAt: serverTimestamp(), lastSyncAt: serverTimestamp()
    }, { merge: true });
    refreshFinflowDeviceList(uid);
  } catch (error) { console.warn('Não foi possível registrar o envio deste aparelho.', error); }
}
function readKnownDeviceAccounts() {
  try {
    const values = JSON.parse(localStorage.getItem(knownAccountsStorageKey) || '[]');
    return Array.isArray(values) ? [...new Set(values.filter(value => typeof value === 'string').map(value => value.trim().toLowerCase()).filter(Boolean))] : [];
  } catch { return []; }
}
function renderKnownDeviceAccounts(preferredInput = '') {
  const wrap = document.getElementById('known-accounts-wrap');
  const select = document.getElementById('known-accounts-select');
  const list = document.getElementById('known-accounts-list');
  const count = document.getElementById('known-account-count');
  if (!wrap || !select || !list) return;
  const accounts = readKnownDeviceAccounts();
  let accountNames = {};
  try {
    const savedNames = JSON.parse(localStorage.getItem(knownAccountNamesStorageKey) || '{}');
    if (savedNames && typeof savedNames === 'object' && !Array.isArray(savedNames)) accountNames = savedNames;
  } catch {}
  const emailInput = document.getElementById('auth-email');
  const currentEmail = (preferredInput || emailInput?.value || '').trim().toLowerCase();
  let preferredAccount = '';
  try { preferredAccount = (localStorage.getItem(preferredAccountStorageKey) || '').trim().toLowerCase(); } catch {}
  select.replaceChildren(new Option('Escolher conta…', ''));
  accounts.forEach(email => select.add(new Option(email, email)));
  const selected = accounts.includes(currentEmail) ? currentEmail : !emailInput?.value && accounts.includes(preferredAccount) ? preferredAccount : '';
  select.value = selected;
  list.replaceChildren();
  if (count) {
    count.textContent = `${accounts.length} contas`;
    count.setAttribute('aria-label', `Gerenciar ${accounts.length} contas salvas neste dispositivo`);
  }
  accounts.forEach((email, index) => {
    const displayName = typeof accountNames[email] === 'string' ? accountNames[email].trim() : '';
    const accountLabel = displayName || `Conta ${index + 1}`;
    const button = document.createElement('button');
    const isSelected = email === selected;
    button.type = 'button';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(isSelected));
    button.setAttribute('aria-label', `Selecionar ${accountLabel}`);
    button.className = `group flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${isSelected ? 'border-indigo-400 bg-indigo-50/80 ring-1 ring-indigo-200' : 'border-slate-200 bg-white hover:border-indigo-200 hover:bg-slate-50'}`;
    const avatar = document.createElement('span');
    avatar.className = `flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold ${isSelected ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-500'}`;
    avatar.textContent = accountLabel.charAt(0).toUpperCase();
    const details = document.createElement('span');
    details.className = 'min-w-0 flex-1';
    const address = document.createElement('span');
    address.className = 'block break-all text-sm font-semibold text-slate-800';
    address.textContent = accountLabel;
    const caption = document.createElement('span');
    caption.className = 'mt-0.5 block text-[11px] font-medium text-slate-500';
    caption.textContent = isSelected ? 'Selecionada para entrar' : 'Conta salva neste dispositivo';
    details.append(address, caption);
    const marker = document.createElement('span');
    marker.className = `flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${isSelected ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 bg-white text-transparent'}`;
    marker.innerHTML = '<i class="ph-bold ph-check text-xs"></i>';
    button.append(avatar, details, marker);
    button.addEventListener('click', () => {
      select.value = email;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      renderKnownDeviceAccounts(email);
    });
    list.appendChild(button);
  });
  if (selected && !emailInput?.value) emailInput.value = selected;
  wrap.classList.toggle('hidden', mode !== 'login' || accounts.length < 2);
}
function accountNameForEmail(email, index = 0) {
  try {
    const names = JSON.parse(localStorage.getItem(knownAccountNamesStorageKey) || '{}');
    return (typeof names?.[email] === 'string' && names[email].trim()) || `Conta ${index + 1}`;
  } catch { return `Conta ${index + 1}`; }
}
function renderKnownAccountManager() {
  const list = document.getElementById('known-accounts-manager-list');
  if (!list) return;
  const accounts = readKnownDeviceAccounts();
  list.replaceChildren();
  if (!accounts.length) {
    const empty = document.createElement('p');
    empty.className = 'rounded-xl border border-dashed border-slate-300 px-3 py-4 text-center text-sm text-slate-500';
    empty.textContent = 'Nenhuma conta salva neste dispositivo.';
    list.appendChild(empty);
    return;
  }
  accounts.forEach((email, index) => {
    const row = document.createElement('div');
    row.className = 'flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-800';
    const details = document.createElement('div');
    details.className = 'min-w-0 flex-1';
    const name = document.createElement('p');
    name.className = 'truncate text-sm font-semibold text-slate-800 dark:text-slate-100';
    name.textContent = accountNameForEmail(email, index);
    const address = document.createElement('p');
    address.className = 'mt-0.5 break-all text-xs text-slate-500 dark:text-slate-400';
    address.textContent = email;
    details.append(name, address);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'shrink-0 rounded-lg border border-rose-300 px-2.5 py-2 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 dark:border-rose-500/40 dark:text-rose-300 dark:hover:bg-rose-500/10';
    remove.textContent = 'Remover';
    remove.setAttribute('aria-label', `Remover ${accountNameForEmail(email, index)} deste dispositivo`);
    remove.addEventListener('click', () => removeKnownDeviceAccount(email));
    row.append(details, remove);
    list.appendChild(row);
  });
}
window.openFinflowAccountManager = () => {
  if (readKnownDeviceAccounts().length < 2) return;
  let dialog = document.getElementById('known-accounts-manager');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'known-accounts-manager';
    dialog.className = 'known-account-manager m-auto w-[min(92vw,30rem)] rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-white';
    dialog.setAttribute('aria-labelledby', 'known-accounts-manager-title');
    dialog.innerHTML = '<div class="mb-4 flex items-start justify-between gap-3"><div><h2 id="known-accounts-manager-title" class="text-base font-bold">Contas neste dispositivo</h2><p class="mt-1 text-xs text-slate-500 dark:text-slate-400">Remover uma conta apaga apenas o atalho salvo aqui. A conta e os dados na nuvem não serão excluídos.</p></div><button type="button" class="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Fechar" data-close><i class="ph ph-x"></i></button></div><div id="known-accounts-manager-list" class="space-y-2"></div><div class="mt-4 flex justify-end"><button type="button" class="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800" data-close>Fechar</button></div>';
    dialog.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => dialog.close()));
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    document.body.appendChild(dialog);
  }
  renderKnownAccountManager();
  if (!dialog.open) dialog.showModal();
};
function removeKnownDeviceAccount(email) {
  const normalized = String(email || '').trim().toLowerCase();
  const accounts = readKnownDeviceAccounts();
  if (!normalized || !accounts.includes(normalized)) return;
  if (!window.confirm(`Remover ${normalized} da lista deste dispositivo? Isso não exclui a conta nem os dados da nuvem.`)) return;
  const next = accounts.filter(value => value !== normalized);
  try {
    localStorage.setItem(knownAccountsStorageKey, JSON.stringify(next));
    const names = JSON.parse(localStorage.getItem(knownAccountNamesStorageKey) || '{}');
    if (names && typeof names === 'object') { delete names[normalized]; localStorage.setItem(knownAccountNamesStorageKey, JSON.stringify(names)); }
    if ((localStorage.getItem(preferredAccountStorageKey) || '').trim().toLowerCase() === normalized) localStorage.removeItem(preferredAccountStorageKey);
  } catch (error) { console.warn('Não foi possível remover o atalho desta conta.', error); return; }
  const emailInput = document.getElementById('auth-email');
  if (emailInput?.value.trim().toLowerCase() === normalized) {
    emailInput.value = '';
    document.getElementById('auth-password').value = '';
  }
  renderKnownDeviceAccounts();
  renderKnownAccountManager();
  if (next.length < 2) document.getElementById('known-accounts-manager')?.close();
}
function rememberDeviceAccount(email, name = '') {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return;
  const accounts = readKnownDeviceAccounts();
  if (!accounts.includes(normalized)) accounts.push(normalized);
  try {
    localStorage.setItem(knownAccountsStorageKey, JSON.stringify(accounts));
    const displayName = String(name || '').trim();
    if (displayName) {
      const savedNames = JSON.parse(localStorage.getItem(knownAccountNamesStorageKey) || '{}');
      const accountNames = savedNames && typeof savedNames === 'object' && !Array.isArray(savedNames) ? savedNames : {};
      accountNames[normalized] = displayName;
      localStorage.setItem(knownAccountNamesStorageKey, JSON.stringify(accountNames));
    }
  } catch (error) { console.warn('Não foi possível guardar a lista de contas deste dispositivo.', error); }
  renderKnownDeviceAccounts(normalized);
}
window.updateFinflowPreferredAccountUi = user => {
  const button = document.getElementById('account-preference-switch');
  if (!button) return;
  const email = String((user || auth.currentUser)?.email || '').trim().toLowerCase();
  let preferred = '';
  try { preferred = (localStorage.getItem(preferredAccountStorageKey) || '').trim().toLowerCase(); } catch {}
  const active = !!email && preferred === email;
  button.disabled = !email;
  button.setAttribute('aria-checked', String(active));
  button.setAttribute('title', active ? 'Esta conta será selecionada por padrão neste dispositivo' : 'Selecionar esta conta como padrão neste dispositivo');
};
window.toggleFinflowPreferredAccount = () => {
  const email = String(auth.currentUser?.email || '').trim().toLowerCase();
  if (!email) return;
  let preferred = '';
  try { preferred = (localStorage.getItem(preferredAccountStorageKey) || '').trim().toLowerCase(); } catch {}
  try {
    if (preferred === email) localStorage.removeItem(preferredAccountStorageKey);
    else localStorage.setItem(preferredAccountStorageKey, email);
  } catch (error) { console.warn('Não foi possível salvar a conta padrão deste dispositivo.', error); return; }
  window.updateFinflowPreferredAccountUi();
  renderKnownDeviceAccounts();
};
window.saveFinflowAccountName = async () => {
  const user = auth.currentUser;
  const input = document.getElementById('account-name-input');
  const button = document.getElementById('account-name-save');
  const status = document.getElementById('account-name-status');
  const name = String(input?.value || '').trim();
  if (!user || !input || !button || !status) return;
  if (!name) {
    status.textContent = 'Informe um nome ou apelido.';
    status.className = 'mt-1.5 min-h-4 text-[11px] text-rose-600';
    input.focus();
    return;
  }
  const connectedName = document.getElementById('connected-account-name');
  const previousName = user.displayName?.trim() || 'Nome não informado';
  button.disabled = true;
  button.textContent = 'Salvando…';
  if (connectedName) connectedName.textContent = name;
  status.textContent = 'Salvando nome…';
  status.className = 'mt-1.5 min-h-4 text-[11px] text-slate-500 dark:text-slate-400';
  try {
    await updateProfile(user, { displayName: name });
    await user.reload();
    const savedName = auth.currentUser?.displayName?.trim() || name;
    if (connectedName) connectedName.textContent = savedName;
    input.value = savedName;
    rememberDeviceAccount(user.email, savedName);
    status.textContent = 'Nome atualizado.';
    status.className = 'mt-1.5 min-h-4 text-[11px] text-emerald-600 dark:text-emerald-400';
  } catch (error) {
    console.warn('Não foi possível atualizar o nome da conta.', error);
    if (connectedName) connectedName.textContent = previousName;
    status.textContent = 'Não foi possível salvar. Verifique sua conexão e tente novamente.';
    status.className = 'mt-1.5 min-h-4 text-[11px] text-rose-600';
  } finally {
    button.disabled = false;
    button.textContent = 'Salvar';
  }
};
document.getElementById('known-accounts-select')?.addEventListener('change', event => {
  const email = event.currentTarget.value;
  if (!email) return;
  document.getElementById('auth-email').value = email;
  document.getElementById('auth-password').value = '';
  document.getElementById('auth-error').classList.add('hidden');
});
document.getElementById('auth-email')?.addEventListener('input', () => renderKnownDeviceAccounts());
renderKnownDeviceAccounts();
window.setAuthMode = next => {
  mode=next; document.getElementById('auth-error').classList.add('hidden');
  document.getElementById('password-recovery-screen').classList.add('hidden');
  document.getElementById('auth-mode-tabs').classList.remove('hidden');
  document.getElementById('auth-form').classList.remove('hidden');
  const reg=next==='register'; document.getElementById('auth-name-wrap').classList.toggle('hidden',!reg);
  document.getElementById('demo-login-wrap')?.classList.toggle('hidden', reg);
  document.getElementById('forgot-password-wrap').classList.toggle('hidden',reg);
  document.getElementById('auth-submit').textContent=reg?'Criar conta':'Entrar';
  document.getElementById('login-tab').className=reg?'rounded-lg py-2 text-sm font-semibold text-slate-500':'rounded-lg bg-white py-2 text-sm font-semibold text-slate-800';
  document.getElementById('register-tab').className=reg?'rounded-lg bg-white py-2 text-sm font-semibold text-slate-800':'rounded-lg py-2 text-sm font-semibold text-slate-500';
  document.getElementById('auth-password').autocomplete=reg?'new-password':'current-password';
  renderKnownDeviceAccounts();
};
window.openFinflowPasswordRecovery = () => {
  document.getElementById('auth-form').classList.add('hidden');
  document.getElementById('auth-mode-tabs').classList.add('hidden');
  document.getElementById('password-recovery-screen').classList.remove('hidden');
  const loginEmail = document.getElementById('auth-email').value.trim();
  document.getElementById('password-recovery-email').value = loginEmail;
  const message = document.getElementById('password-recovery-message');
  message.textContent = '';
  message.classList.add('hidden');
  document.getElementById('password-recovery-email').focus();
};
window.returnToFinflowLogin = () => {
  document.getElementById('password-recovery-screen').classList.add('hidden');
  document.getElementById('auth-mode-tabs').classList.remove('hidden');
  document.getElementById('auth-form').classList.remove('hidden');
  document.getElementById('auth-email').focus();
};
window.sendFinflowPasswordReset = async () => {
  const email = document.getElementById('password-recovery-email').value.trim();
  const message = document.getElementById('password-recovery-message');
  message.classList.add('hidden');
  if (!firebaseConfigured) { message.textContent = 'A recuperação de senha não está configurada no Firebase.'; message.className = 'text-sm text-rose-600'; return; }
  const button = document.getElementById('password-recovery-submit');
  if (button) { button.disabled = true; button.textContent = 'Enviando…'; }
  try {
    auth.languageCode = 'pt-BR';
    await sendPasswordResetEmail(auth, email);
    message.textContent = 'Solicitação enviada. Se houver uma conta com esse e-mail, o Firebase enviará o link. Confira também Spam e Promoções.';
    message.className = 'text-sm text-emerald-600';
  } catch (error) {
    const resetErrors = {
      'auth/invalid-email': 'Informe um endereço de e-mail válido.',
      'auth/too-many-requests': 'Muitas tentativas. Aguarde alguns minutos e tente novamente.',
      'auth/quota-exceeded': 'O limite de envio de e-mails foi atingido. Tente novamente mais tarde.',
      'auth/operation-not-allowed': 'A redefinição por e-mail não está habilitada no Firebase.'
    };
    message.textContent = resetErrors[error.code] || 'Não foi possível enviar a solicitação. Verifique a conexão e tente novamente.';
    message.className = 'text-sm text-rose-600';
  } finally {
    if (button) { button.disabled = false; button.textContent = 'Enviar link de recuperação'; }
  }
};
window.finflowSignOut = async () => {
  if (window.isFinflowDemoMode) { window.exitFinflowDemo?.(); return true; }
  try {
    if (auth?.currentUser) {
      await signOut(auth);
      return true;
    }
  } catch (error) {
    console.error('Não foi possível encerrar a sessão.', error);
    window.showToast?.('Não foi possível sair agora. Tente novamente.', 'error');
    return false;
  }
  const loading = document.getElementById('app-loading');
  loading?.classList.add('hidden'); loading?.classList.remove('flex');
  screen.classList.remove('hidden'); screen.classList.add('flex');
  window.setAuthMode?.('login');
  return true;
};

const deviceUnlockKey = uid => `finflow_device_unlock_v1_${uid}`;
const readDeviceUnlock = uid => {
  try { return JSON.parse(localStorage.getItem(deviceUnlockKey(uid)) || 'null'); }
  catch { return null; }
};
const randomChallenge = () => crypto.getRandomValues(new Uint8Array(32));
const toBase64Url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
const fromBase64Url = value => {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(base64), char => char.charCodeAt(0));
};

function showDeviceLock(user) {
  const loading = document.getElementById('app-loading');
  const authScreen = document.getElementById('auth-screen');
  const lockScreen = document.getElementById('device-lock-screen');
  loading.classList.add('hidden'); loading.classList.remove('flex');
  authScreen.classList.add('hidden'); authScreen.classList.remove('flex');
  lockScreen.classList.remove('hidden'); lockScreen.classList.add('flex');
  document.getElementById('device-lock-error')?.classList.add('hidden');
  document.getElementById('device-unlock-button')?.focus();
}

function closeDeviceLock() {
  const lockScreen = document.getElementById('device-lock-screen');
  lockScreen?.classList.add('hidden'); lockScreen?.classList.remove('flex');
}

async function verifyDeviceCredential(user, record) {
  if (!window.PublicKeyCredential || !navigator.credentials) throw new Error('Este navegador não oferece autenticação segura do aparelho.');
  const result = await navigator.credentials.get({
    publicKey: {
      challenge: randomChallenge(),
      allowCredentials: [{ type: 'public-key', id: fromBase64Url(record.credentialId) }],
      userVerification: 'required',
      timeout: 60000
    }
  });
  if (!result) throw new Error('A confirmação do aparelho não foi concluída.');
  return result;
}

window.enableFinflowDeviceUnlock = async () => {
  const user = auth.currentUser;
  if (!user) return window.showToast('Entre na sua conta antes de ativar o desbloqueio.', 'error');
  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) {
    return window.showToast('Este navegador não permite usar o bloqueio seguro do aparelho.', 'error');
  }
  const button = document.getElementById('device-unlock-enable');
  if (button) { button.disabled = true; button.textContent = 'Aguardando confirmação…'; }
  try {
    const existing = readDeviceUnlock(user.uid);
    let record = existing;
    if (existing?.credentialId) {
      await verifyDeviceCredential(user, existing);
    } else {
      const userId = new TextEncoder().encode(user.uid).slice(0, 64);
      const credential = await navigator.credentials.create({
        publicKey: {
          challenge: randomChallenge(),
          rp: { name: 'FinFlow', id: location.hostname },
          user: { id: userId, name: user.email || user.uid, displayName: user.displayName || user.email || 'Usuário FinFlow' },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
          authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'discouraged', userVerification: 'required' },
          timeout: 60000,
          attestation: 'none'
        }
      });
      if (!credential) throw new Error('Não foi possível cadastrar este aparelho.');
      record = { credentialId: toBase64Url(credential.rawId), enabled: true };
    }
    record.enabled = true;
    localStorage.setItem(deviceUnlockKey(user.uid), JSON.stringify(record));
    window.updateFinflowDeviceUnlockUi?.();
    window.showToast('Desbloqueio do aparelho ativado neste dispositivo.');
  } catch (error) {
    console.error('Falha ao ativar desbloqueio do aparelho.', error);
    const message = error.name === 'NotAllowedError'
      ? 'A confirmação foi cancelada ou não foi concluída.'
      : error.message || 'Não foi possível ativar o desbloqueio neste aparelho.';
    window.showToast(message, 'error');
  } finally {
    if (button) { button.disabled = false; button.textContent = 'Ativar neste aparelho'; }
  }
};

window.disableFinflowDeviceUnlock = () => {
  const user = auth.currentUser;
  if (!user) return;
  localStorage.removeItem(deviceUnlockKey(user.uid));
  window.updateFinflowDeviceUnlockUi?.();
  window.showToast('Desbloqueio do aparelho desativado.');
};

window.recoverFinflowWithPassword = async () => {
  const user = auth.currentUser;
  if (user) skipDeviceUnlockUidOnce = user.uid;
  await signOut(auth);
};

window.updateFinflowDeviceUnlockUi = () => {
  const user = auth.currentUser;
  const settings = document.getElementById('device-unlock-settings');
  const supportsHandheld = navigator.maxTouchPoints > 0 && (window.matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent));
  settings?.classList.toggle('hidden', !supportsHandheld);
  const record = user ? readDeviceUnlock(user.uid) : null;
  const enabled = !!record?.enabled;
  const status = document.getElementById('device-unlock-status');
  const enable = document.getElementById('device-unlock-enable');
  const disable = document.getElementById('device-unlock-disable');
  if (status) status.textContent = enabled
    ? 'Ativo neste aparelho. A biometria ou o bloqueio de tela será solicitado ao abrir o app.'
    : 'Use biometria ou o PIN de tela para abrir o app neste dispositivo.';
  enable?.classList.toggle('hidden', enabled);
  disable?.classList.toggle('hidden', !enabled);
};

window.unlockFinflowWithDevice = async () => {
  if (deviceUnlockAttemptActive) return;
  const user = auth.currentUser;
  const record = user ? readDeviceUnlock(user.uid) : null;
  const button = document.getElementById('device-unlock-button');
  const error = document.getElementById('device-lock-error');
  if (!user || !record?.credentialId) return signOut(auth);
  deviceUnlockAttemptActive = true;
  if (button) { button.disabled = true; button.textContent = 'Confirme no aparelho…'; }
  error?.classList.add('hidden');
  try {
    await verifyDeviceCredential(user, record);
    closeDeviceLock();
    await loadUserData(user);
  } catch (err) {
    console.error('Falha ao desbloquear FinFlow.', err);
    if (err.name === 'NotAllowedError') {
      await window.recoverFinflowWithPassword();
      return;
    }
    if (error) { error.textContent = err.message || 'Não foi possível confirmar. Tente novamente.'; error.classList.remove('hidden'); }
  } finally {
    if (button) { button.disabled = false; button.textContent = 'Desbloquear com este aparelho'; }
    deviceUnlockAttemptActive = false;
  }
};

document.getElementById('auth-form').addEventListener('submit', async e => {
  e.preventDefault(); if (!firebaseConfigured) { showError('Configure firebase-config.js e publique o app em um servidor HTTPS.'); return; }
  const button=document.getElementById('auth-submit'); button.disabled=true;
  try {
    await setPersistence(auth, browserLocalPersistence);
    const email=document.getElementById('auth-email').value.trim(); const password=document.getElementById('auth-password').value;
    const name=document.getElementById('auth-name').value.trim();
    if(mode==='register') { const cred=await createUserWithEmailAndPassword(auth,email,password); if(name) await updateProfile(cred.user,{displayName:name}); }
    else await signInWithEmailAndPassword(auth,email,password);
    rememberDeviceAccount(email, mode === 'register' ? name : auth.currentUser?.displayName);
  } catch(err) { showError(({ 'auth/email-already-in-use':'Este e-mail já está cadastrado.','auth/invalid-email':'Informe um e-mail válido.','auth/weak-password':'A senha precisa ter pelo menos 6 caracteres.','auth/invalid-credential':'E-mail ou senha incorretos.','auth/too-many-requests':'Muitas tentativas. Aguarde e tente novamente.'})[err.code] || 'Não foi possível entrar. Verifique sua conexão e as configurações do Firebase.'); }
  finally { button.disabled=false; }
});

document.getElementById('password-recovery-form').addEventListener('submit', async e => {
  e.preventDefault();
  await window.sendFinflowPasswordReset();
});

let loadGeneration = 0;
const withTimeout = (promise, timeoutMs = 12000) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('Firebase request timed out')), timeoutMs))
]);

async function loadUserData(user) {
  if (window.isFinflowDemoMode) return;
  const generation = ++loadGeneration;
  let remoteCategoriesNeedMigration = false;
  let displayPreferencesNeedMigration = false;
  let cyclePreferencesNeedMigration = false;
  activeUid = user.uid;
  cloudReady = false;
  screen.classList.add('hidden'); screen.classList.remove('flex');
  loading.classList.remove('hidden'); loading.classList.add('flex');
  document.getElementById('app-loading-message').textContent = 'Carregando os dados da sua conta…';
  localSnapshot = currentLocalData();
  const pendingCloudState = readPendingCloudState(user.uid);
  if (window.isFinflowStarterData?.(localSnapshot)) {
    localSnapshot = { ...localSnapshot, banks: [], transactions: [] };
    applyData(localSnapshot);
  }
  window.renderApp();
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await withTimeout(getDocFromServer(ref));
    if (generation !== loadGeneration || auth.currentUser?.uid !== user.uid) return;
    if (snap.exists()) {
      const data = snap.data();
      const displayPreferences = normalizeDisplayPreferences(data.displayPreferences);
      if (displayPreferences) window.applyFinflowDisplayPreferences?.(displayPreferences, { render: false });
      else displayPreferencesNeedMigration = true;
      const savedCyclePreferences = normalizeCyclePreferences(data.cyclePreferences);
      if (savedCyclePreferences) window.applyFinflowCyclePreferences?.(savedCyclePreferences, { render: false });
      else cyclePreferencesNeedMigration = true;
      const savedBankOrder = normalizeBankOrder(data.bankOrder);
      const localBankOrder = window.getFinflowBankOrder?.() || [];
      const pendingBankOrder = readPendingBankOrder(user.uid);
      const remoteBankOrderAt = data.bankOrderUpdatedAt?.toMillis?.() || 0;
      const pendingBankOrderIsNewer = pendingBankOrder && pendingBankOrder.savedAt >= remoteBankOrderAt - 3000;
      if (pendingBankOrderIsNewer) {
        await withTimeout(setDoc(ref, { bankOrder: localBankOrder, bankOrderUpdatedAt: serverTimestamp(), updatedAt: serverTimestamp() }, { merge: true }));
        clearPendingBankOrder(user.uid, pendingBankOrder.token);
      } else if (savedBankOrder) {
        window.applyFinflowBankOrder?.(savedBankOrder, { render: false });
        if (pendingBankOrder) clearPendingBankOrder(user.uid, pendingBankOrder.token);
      } else {
        window.applyFinflowBankOrder?.([], { render: false });
      }
      const mergedCategories = window.mergeFinflowCategories?.(data.categories || null) || data.categories || null;
      remoteCategoriesNeedMigration = JSON.stringify(data.categories || null) !== JSON.stringify(mergedCategories);
      cloudSnapshot = { banks: data.banks || [], transactions: data.transactions || [], monthlyBudget: data.monthlyBudget || 0, includeVaultsInTotal: !!data.includeVaultsInTotal, categories: mergedCategories };
      const sameState = JSON.stringify(localSnapshot) === JSON.stringify(cloudSnapshot);
      if (sameState) {
        if (pendingCloudState) clearPendingCloudState(user.uid, pendingCloudState.token);
        window._finflowConflict = null;
      } else if (pendingCloudState) {
        // Never replay an entire local snapshot over a different cloud snapshot.
        window.showFinflowConflicts?.(localSnapshot, cloudSnapshot, 'Há alterações locais ainda não sincronizadas. Escolha quais manter.');
      } else if ((localSnapshot?.banks?.length || localSnapshot?.transactions?.length) && !cloudSnapshot.banks.length && !cloudSnapshot.transactions.length) {
        if (preserveLocalBeforeCloud(user.uid, localSnapshot)) {
          window.showFinflowConflicts?.(localSnapshot, cloudSnapshot, 'Este dispositivo tem dados, mas a cópia da nuvem está vazia. Os dados locais foram mantidos; escolha qual versão preservar.');
        } else {
          window.showFinflowConflicts?.(localSnapshot, cloudSnapshot, 'A nuvem está vazia e não foi possível preservar os dados locais. Nada foi substituído.');
        }
      } else if (preserveLocalBeforeCloud(user.uid, localSnapshot)) {
        applyData(cloudSnapshot);
        window._finflowConflict = null;
      } else {
        window.showFinflowConflicts?.(localSnapshot, cloudSnapshot, 'Não foi possível preservar a cópia local. Escolha quais dados manter.');
      }

    } else {
      if (pendingCloudState) {
        const recoveredLocal = { ...localSnapshot, categories: localSnapshot.categories || null };
        await withTimeout(setDoc(ref, { ...recoveredLocal, updatedAt: serverTimestamp() }, { merge: true }));
        if (generation !== loadGeneration || auth.currentUser?.uid !== user.uid) return;
        clearPendingCloudState(user.uid, pendingCloudState.token);
        cloudSnapshot = recoveredLocal;
        applyData(recoveredLocal);
        window.showToast('Compras recentes recuperadas e sincronizadas com a nuvem.');
      } else if (localSnapshot && (localSnapshot.banks?.length || localSnapshot.transactions?.length)) {
        displayPreferencesNeedMigration = true;
        cloudSnapshot = { banks: [], transactions: [], monthlyBudget: 0, includeVaultsInTotal: false, categories: null };
        window.showFinflowConflicts?.(localSnapshot, cloudSnapshot);
      } else {
        cloudSnapshot = currentLocalData();
        await withTimeout(setDoc(ref, { ...cloudSnapshot, displayPreferences: window.getFinflowDisplayPreferences?.() || [], cyclePreferences: window.getFinflowCyclePreferences?.() || { mode: 'calendar', startDay: 10 }, bankOrder: [], bankOrderUpdatedAt: serverTimestamp(), createdAt: serverTimestamp(), updatedAt: serverTimestamp() }));
        window.applyFinflowBankOrder?.([], { render: false });
      }
      if (generation !== loadGeneration || auth.currentUser?.uid !== user.uid) return;
    }
    if (generation !== loadGeneration || auth.currentUser?.uid !== user.uid) return;
    cloudReady = true;
    registerFinflowDevice(user.uid);
    // Once this profile's cloud state has been fetched and reconciled, its
    // temporary account-switch cache is redundant. Keep the active local state
    // in the normal app storage; only remove the per-profile handoff copy.
    try { localStorage.removeItem(localProfileCacheKey(user.uid)); }
    catch (error) { console.warn('Não foi possível limpar o cache temporário desta conta.', error); }
    if (localStorage.getItem(pendingHistoryResetKey(user.uid)) === 'true') await window.clearFinflowAccountHistory?.();
    window.renderApp();
    if (displayPreferencesNeedMigration) await window.persistFinflowDisplayPreferences?.(window.getFinflowDisplayPreferences?.() || []);
    if (cyclePreferencesNeedMigration) await window.persistFinflowCyclePreferences?.(window.getFinflowCyclePreferences?.() || { mode: 'calendar', startDay: 10 });
    loading.classList.add('hidden'); loading.classList.remove('flex');
    subscribeToCloudChanges(user, generation);
    subscribeToFinflowHistory(user, generation);
    window.refreshFinflowConflicts?.();
  } catch (err) {
    if (generation !== loadGeneration) return;
    console.error(err);
    loading.classList.add('hidden'); loading.classList.remove('flex');
    window.showFinflowConflicts?.(localSnapshot, null, 'Sem conexão com a nuvem. O app está usando os últimos dados salvos neste dispositivo.');
  }
}

function historyHash(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function normalizeHistoryEntries(entries) {
  const normalized = (Array.isArray(entries) ? entries : []).map(entry => {
    if (entry?.id) return entry;
    const fingerprint = `${entry?.at || ''}|${entry?.summary || ''}|${JSON.stringify(entry?.after || {})}`;
    const safeTime = String(entry?.at || '').replace(/\D/g, '').slice(0, 20) || 'legacy';
    return { ...entry, id: `legacy_${safeTime}_${historyHash(fingerprint)}` };
  });
  return normalized.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
}

function readLocalFinflowHistory() {
  try { return normalizeHistoryEntries(window.readFinflowHistory()); }
  catch { return []; }
}

function readDeletedHistoryIds() {
  try { return [...new Set(JSON.parse(localStorage.getItem('finflow_history_deleted_v1') || '[]'))]; }
  catch { return []; }
}

function writeLocalFinflowHistory(entries, deletedIds = readDeletedHistoryIds()) {
  localStorage.setItem('finflow_history_v1', window.encodeFinflowHistory(normalizeHistoryEntries(entries)));
  localStorage.setItem('finflow_history_deleted_v1', JSON.stringify([...new Set(deletedIds)]));
  window.dispatchEvent(new CustomEvent('finflow-history-updated'));
}

function scheduleFinflowHistorySync() {
  const uid = activeUid, generation = loadGeneration;
  if (!firebaseConfigured || !cloudReady || !historyProfileActive(uid, generation)) return;
  clearTimeout(historyWriteTimer);
  const revision = Symbol();
  pendingHistorySync.set(uid, revision);
  historyWriteTimer = setTimeout(async () => {
    if (!historyProfileActive(uid, generation)) return;
    try {
      const historyRef = collection(db, 'users', uid, 'history');
      const existing = await getDocs(historyRef);
      if (!historyProfileActive(uid, generation) || existing.metadata.fromCache) return;
      // A partial local list is never evidence of deletion on another device.
      const remote = new Map(existing.docs.map(item => [item.id, item.data().deleted]));
      const removed = new Set(readDeletedHistoryIds());
      const entries = readLocalFinflowHistory().slice(0, window.finflowHistoryLimit).filter(entry => !remote.has(entry.id) && !removed.has(entry.id));
      const deletedIds = [...removed].filter(id => !remote.get(id));
      const operations = [];
      entries.forEach(entry => operations.push({ type: 'set', ref: doc(db, 'users', uid, 'history', entry.id), value: { ...entry, deleted: false } }));
      deletedIds.forEach(id => operations.push({ type: 'set', ref: doc(db, 'users', uid, 'history', id), value: { id, deleted: true, deletedAt: serverTimestamp() } }));
      for (let start = 0; start < operations.length; start += 450) {
        const batch = writeBatch(db);
        if (!historyProfileActive(uid, generation)) return;
        operations.slice(start, start + 450).forEach(operation => batch.set(operation.ref, operation.value));
        await batch.commit();
      }
    if (pendingHistorySync.get(uid) === revision) pendingHistorySync.delete(uid);
    } catch (error) {
      console.error('Falha ao sincronizar o histórico com a nuvem.', error);
      window.showToast('Falha ao sincronizar o histórico com a nuvem.', 'error');
    }
  }, 450);
}

function historyProfileActive(uid, generation) {
  return !!uid && generation === loadGeneration && auth?.currentUser?.uid === uid &&
    activeUid === uid && activeLocalProfileUid === uid && localStorage.getItem(localProfileOwnerKey) === uid &&
    !historyResetInProgress && localStorage.getItem(pendingHistoryResetKey(uid)) !== 'true';
}

function historyStatus(message, retry = false) {
  document.getElementById('history-status').textContent = message;
  document.getElementById('history-retry').classList.toggle('hidden', !retry);
  window.dispatchEvent(new CustomEvent('finflow-history-updated'));
}

window.refreshFinflowHistory = () => {
  const user = auth?.currentUser;
  if (!user) return;
  if (historyProfileActive(user.uid, loadGeneration)) subscribeToFinflowHistory(user, loadGeneration);
  else if (localStorage.getItem(pendingHistoryResetKey(user.uid)) === 'true') historyStatus('A limpeza do histórico aguarda sincronização.');
  else historyStatus('Aguardando o carregamento da conta.', true);
};
window.canReadFinflowHistory = () => !firebaseConfigured || (!!auth?.currentUser && auth.currentUser.uid === activeLocalProfileUid && localStorage.getItem(localProfileOwnerKey) === activeLocalProfileUid);

function subscribeToFinflowHistory(user, generation) {
  if (!historyProfileActive(user.uid, generation)) return;
  unsubscribeHistory?.();
  const subscription = ++historySubscription;
  const current = () => subscription === historySubscription && historyProfileActive(user.uid, generation);
  clearTimeout(historyReadTimer);
  historyStatus('Consultando o histórico da conta…');
  const fail = error => {
    if (!current()) return;
    clearTimeout(historyReadTimer);
    historyStatus(error?.code === 'permission-denied'
      ? 'Sem permissão para consultar o histórico desta conta na nuvem.'
      : 'Não foi possível atualizar o histórico da nuvem. Confira a conexão.', true);
  };
  historyReadTimer = setTimeout(fail, 12000);
  unsubscribeHistory = onSnapshot(collection(db, 'users', user.uid, 'history'), { includeMetadataChanges: true }, snapshot => {
    if (!current() || snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
    clearTimeout(historyReadTimer);
    try {
      confirmedHistory = { uid: user.uid, active: new Set(), deleted: new Set() };
      snapshot.docs.forEach(item => (item.data().deleted ? confirmedHistory.deleted : confirmedHistory.active).add(item.id));
      mergeHistorySnapshot(snapshot);
      historyStatus('');
    } catch (error) {
      console.error('Falha ao carregar o histórico.', error);
      historyStatus('Não foi possível carregar o histórico neste dispositivo.', true);
    }
  }, fail);
}

function mergeHistorySnapshot(snapshot) {
    const remoteEntries = [];
    const deletedIds = new Set(readDeletedHistoryIds());
    snapshot.docs.forEach(item => {
      const value = item.data();
      if (value.deleted) deletedIds.add(item.id);
      else remoteEntries.push({ ...value, id: item.id });
    });

    const localEntries = readLocalFinflowHistory();
    const merged = new Map();
    [...localEntries, ...remoteEntries].forEach(entry => {
      if (entry.id && !deletedIds.has(entry.id) && !merged.has(entry.id)) merged.set(entry.id, entry);
    });
    const sorted = [...merged.values()].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    sorted.slice(window.finflowHistoryLimit).forEach(entry => deletedIds.add(entry.id));
    const nextEntries = sorted.slice(0, window.finflowHistoryLimit);
    const rawLocalHistory = (() => { try { return window.readFinflowHistory(); } catch { return []; } })();
    const before = JSON.stringify([rawLocalHistory, readDeletedHistoryIds()]);
    const after = JSON.stringify([nextEntries, [...deletedIds].sort()]);
    if (before !== after) writeLocalFinflowHistory(nextEntries, [...deletedIds]);

    const remoteActiveIds = new Set(remoteEntries.map(entry => entry.id));
    const needsSync = nextEntries.some(entry => !remoteActiveIds.has(entry.id)) || [...deletedIds].some(id => !snapshot.docs.some(item => item.id === id && item.data().deleted));
    if (needsSync || snapshot.docs.some(item => !item.data().deleted && !nextEntries.some(entry => entry.id === item.id))) scheduleFinflowHistorySync();
}

window.markFinflowAccountResetPending = () => {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  markPendingCloudState(uid);
  markPendingBankOrder(uid);
  // Do not let a stale account-switch snapshot restore data after this profile
  // has explicitly been reset.
  try { localStorage.removeItem(localProfileCacheKey(uid)); } catch {}
  try { localStorage.setItem(pendingHistoryResetKey(uid), 'true'); } catch {}
};

window.clearFinflowAccountHistory = async () => {
  if (window.isFinflowDemoMode) return false;
  const uid = auth.currentUser?.uid;
  if (!uid) return false;
  clearTimeout(historyWriteTimer);
  historyResetInProgress = true;
  writeLocalFinflowHistory([], []);
  try { localStorage.setItem(pendingHistoryResetKey(uid), 'true'); } catch {}
  if (!firebaseConfigured || !cloudReady || activeUid !== uid) {
    historyResetInProgress = false;
    return null;
  }
  pendingCloudWrites++;
  try {
    const snapshots = await getDocs(collection(db, 'users', uid, 'history'));
    for (let start = 0; start < snapshots.docs.length; start += 450) {
      const batch = writeBatch(db);
      snapshots.docs.slice(start, start + 450).forEach(item => batch.delete(item.ref));
      await batch.commit();
    }
    localStorage.removeItem(pendingHistoryResetKey(uid));
    if (auth.currentUser?.uid === uid && activeLocalProfileUid === uid && window.canReadFinflowHistory()) historyStatus('');
    return true;
  } catch (error) {
    console.error('Falha ao apagar o histórico da nuvem.', error);
    return false;
  } finally {
    historyResetInProgress = false;
    pendingCloudWrites = Math.max(0, pendingCloudWrites - 1);
  }
};

window.persistFinflowHistory = entries => {
  if (window.isFinflowDemoMode) return Promise.resolve(true);
  const normalized = normalizeHistoryEntries(entries);
  writeLocalFinflowHistory(normalized.slice(0, window.finflowHistoryLimit), readDeletedHistoryIds());
  scheduleFinflowHistorySync();
};

function normalizeCloudData(data) {
  const categories = window.mergeFinflowCategories?.(data.categories || null) || data.categories || null;
  return {
    banks: data.banks || [],
    transactions: data.transactions || [],
    monthlyBudget: data.monthlyBudget || 0,
    includeVaultsInTotal: !!data.includeVaultsInTotal,
    categories
  };
}

function subscribeToCloudChanges(user, generation) {
  unsubscribeCloud?.();
  unsubscribeCloud = onSnapshot(doc(db, 'users', user.uid), { includeMetadataChanges: true }, snap => {
    if (generation !== loadGeneration || auth.currentUser?.uid !== user.uid || !cloudReady || snap.metadata.fromCache || snap.metadata.hasPendingWrites || !snap.exists()) return;
    const profileData = snap.data();
    const displayPreferences = normalizeDisplayPreferences(profileData.displayPreferences);
    if (displayPreferences) {
      const localPreferences = window.getFinflowDisplayPreferences?.() || [];
      if (JSON.stringify(normalizeDisplayPreferences(localPreferences)) !== JSON.stringify(displayPreferences)) {
        window.applyFinflowDisplayPreferences?.(displayPreferences);
      }
    }
    const remoteCyclePreferences = normalizeCyclePreferences(profileData.cyclePreferences);
    if (remoteCyclePreferences && JSON.stringify(window.getFinflowCyclePreferences?.() || null) !== JSON.stringify(remoteCyclePreferences)) {
      window.applyFinflowCyclePreferences?.(remoteCyclePreferences, { render: true });
    }
    const remoteBankOrder = normalizeBankOrder(profileData.bankOrder);
    if (remoteBankOrder) {
      const pendingBankOrder = readPendingBankOrder(user.uid);
      const remoteBankOrderAt = profileData.bankOrderUpdatedAt?.toMillis?.() || 0;
      const pendingIsNewer = pendingBankOrder && pendingBankOrder.savedAt >= remoteBankOrderAt - 3000;
      if (!pendingIsNewer && JSON.stringify(window.getFinflowBankOrder?.() || []) !== JSON.stringify(remoteBankOrder)) {
        window.applyFinflowBankOrder?.(remoteBankOrder);
      }
      if (!pendingIsNewer && pendingBankOrder) clearPendingBankOrder(user.uid, pendingBankOrder.token);
    }
    const remote = normalizeCloudData(profileData);
    let local = currentLocalData();
    // Category appearance can be synchronized independently of financial records.
    // Only accept the remote copy when the local categories still match the last
    // acknowledged cloud state and there are no pending writes.
    if (cloudSnapshot && remote.categories && !pendingCloudWrites &&
        !readPendingCloudState(user.uid) &&
        JSON.stringify(local.categories) === JSON.stringify(cloudSnapshot.categories) &&
        JSON.stringify(local.categories) !== JSON.stringify(remote.categories)) {
      window.setFinflowCategories?.(remote.categories);
      cloudSnapshot = { ...cloudSnapshot, categories: remote.categories };
      local = currentLocalData();
      window.renderApp();
    }
    const remoteJson = JSON.stringify(remote);
    const localJson = JSON.stringify(local);
    if (remoteJson === localJson) {
      cloudSnapshot = remote;
      localSnapshot = local;
      return;
    }

    // Apply changes from another device only when this device has no unsynced edits.
    if (JSON.stringify(local) === JSON.stringify(cloudSnapshot)) {
      applyData(remote);
      cloudSnapshot = remote;
      localSnapshot = currentLocalData();
      window._finflowConflict = null;
      window.refreshFinflowConflicts?.();
      window.showToast('Dados atualizados pela nuvem.');
      return;
    }

    window.showFinflowConflicts?.(local, remote, 'Há alterações feitas em outro dispositivo. Escolha qual versão manter.');
  }, err => {
    console.error('Falha ao acompanhar alterações na nuvem.', err);
  });
}

function currentLocalData() {
  return { banks: window.banks || [], transactions: window.transactions || [], monthlyBudget: window.monthlyBudget || 0, includeVaultsInTotal: !!window.includeVaultsInTotal, categories: JSON.parse(localStorage.getItem('finflow_categories_v1') || 'null') };
}
function applyData(data) {
  if (data.banks) window.banks = data.banks;
  if (data.transactions) window.transactions = data.transactions;
  if (typeof data.monthlyBudget === 'number') window.monthlyBudget = data.monthlyBudget;
  if (typeof data.includeVaultsInTotal === 'boolean') window.includeVaultsInTotal = data.includeVaultsInTotal;
  if (data.categories) window.setFinflowCategories?.(data.categories);
  localStorage.setItem('finflow_banks_v6', JSON.stringify(window.banks));
  localStorage.setItem('finflow_tx_v6', JSON.stringify(window.transactions));
  localStorage.setItem('finflow_budget_v6', String(window.monthlyBudget));
  localStorage.setItem('finflow_include_vaults_v6', String(window.includeVaultsInTotal));
  localStorage.setItem('finflow_last_snapshot_v1', JSON.stringify({ banks: window.banks, transactions: window.transactions, monthlyBudget: window.monthlyBudget, includeVaultsInTotal: window.includeVaultsInTotal }));
  window.renderApp();
}

function releaseLocalProfile() {
  const uid = activeLocalProfileUid;
  if (!uid || localStorage.getItem(localProfileOwnerKey) !== uid) return;
  const confirmed = confirmedHistory?.uid === uid ? confirmedHistory : null;
  const historySafe = readLocalFinflowHistory().every(entry => confirmed?.active.has(entry.id)) &&
    readDeletedHistoryIds().every(id => confirmed?.deleted.has(id));
  confirmedHistory = null;
  const synced = historySafe && activeUid === uid && cloudReady && cloudSnapshot &&
    !pendingCloudWrites && !readPendingCloudState(uid) && !readPendingBankOrder(uid) &&
    !pendingHistorySync.has(uid) && !window._finflowConflict &&
    localStorage.getItem(pendingHistoryResetKey(uid)) !== 'true' &&
    JSON.stringify(currentLocalData()) === JSON.stringify(cloudSnapshot);
  if (synced) localStorage.removeItem(localProfileCacheKey(uid));
  else saveLocalProfileCache(uid);
}

function saveLocalProfileCache(uid) {
  if (!uid) return;
  const cached = {
    ...currentLocalData(),
    bankOrder: window.getFinflowBankOrder?.() || [],
    displayPreferences: window.getFinflowDisplayPreferences?.() || [],
    cyclePreferences: window.getFinflowCyclePreferences?.() || { mode: 'calendar', startDay: 10 },
    encodedHistory: window.encodeFinflowHistory(readLocalFinflowHistory()),
    historyDeletedIds: readDeletedHistoryIds()
  };
  try { localStorage.setItem(localProfileCacheKey(uid), JSON.stringify(cached)); }
  catch (error) { console.warn('Não foi possível guardar o cache local desta conta.', error); }
}

function clearActiveLocalProfile() {
  const emptyCategories = window.mergeFinflowCategories?.(null) || null;
  applyData({ banks: [], transactions: [], monthlyBudget: 0, includeVaultsInTotal: false, categories: emptyCategories });
  window.applyFinflowBankOrder?.([], { persist: false, render: false });
  window.applyFinflowDisplayPreferences?.(['income', 'reserves'], { persist: false, render: false });
  window.applyFinflowCyclePreferences?.({ mode: 'calendar', startDay: 10 }, { persist: false, render: false });
  writeLocalFinflowHistory([], []);
}

function prepareLocalProfileForUser(uid) {
  if (!uid || activeLocalProfileUid === uid) return;
  releaseLocalProfile();
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(localProfileCacheKey(uid)) || 'null'); } catch {}
  if (cached && Array.isArray(cached.banks) && Array.isArray(cached.transactions)) {
    applyData(cached);
    window.applyFinflowBankOrder?.(Array.isArray(cached.bankOrder) ? cached.bankOrder : [], { persist: false, render: false });
    window.applyFinflowDisplayPreferences?.(Array.isArray(cached.displayPreferences) ? cached.displayPreferences : ['income', 'reserves'], { persist: false, render: false });
    window.applyFinflowCyclePreferences?.(cached.cyclePreferences || { mode: 'calendar', startDay: 10 }, { persist: false, render: false });
    writeLocalFinflowHistory(cached.encodedHistory ? window.readFinflowHistory(cached.encodedHistory) : Array.isArray(cached.history) ? cached.history : [], Array.isArray(cached.historyDeletedIds) ? cached.historyDeletedIds : []);
  } else {
    // Unassigned legacy localStorage is not trusted for any account. The matching
    // account's cloud document remains the source used to rebuild its workspace.
    clearActiveLocalProfile();
  }
  activeLocalProfileUid = uid;
  try { localStorage.setItem(localProfileOwnerKey, uid); } catch {}
}

function clearLocalProfileAfterSignOut() {
  const owner = localStorage.getItem(localProfileOwnerKey);
  if (owner && owner !== activeLocalProfileUid) {
    activeLocalProfileUid = null;
    location.reload();
    return;
  }
  releaseLocalProfile();
  clearActiveLocalProfile();
  activeLocalProfileUid = null;
  try { localStorage.removeItem(localProfileOwnerKey); } catch {}
}

window.showFinflowConflicts = (localData, remoteData, message) => {
  localSnapshot = localData; cloudSnapshot = remoteData;
  window._finflowConflict = { localData, remoteData };
  window._finflowConflictMessage = message || '';
  window.refreshFinflowConflicts?.();
};
window.refreshFinflowConflicts = () => {
  const status = document.getElementById('conflict-status'), list = document.getElementById('conflict-list'), actions = document.getElementById('conflict-actions');
  if (!status || !list || !actions) return;
  const c = window._finflowConflict;
  if (!c) { status.textContent = 'Nenhuma diferença encontrada. O app continuará usando os dados locais mais recentes.'; list.innerHTML = ''; actions.classList.add('hidden'); return; }
  if (!c.remoteData) { status.textContent = window._finflowConflictMessage || 'A nuvem está indisponível. Os dados locais continuam acessíveis.'; list.innerHTML = ''; actions.classList.add('hidden'); return; }
  const fields = [['Contas e cartões', 'banks'], ['Lançamentos', 'transactions'], ['Orçamento mensal', 'monthlyBudget'], ['Reservas no saldo total', 'includeVaultsInTotal'], ['Categorias', 'categories']];
  const diffs = fields.filter(([, key]) => JSON.stringify(c.localData?.[key] ?? null) !== JSON.stringify(c.remoteData?.[key] ?? null));
  status.textContent = diffs.length ? `Encontramos ${diffs.length} grupos de informações diferentes entre este dispositivo e a nuvem. Escolha qual conjunto manter.` : 'Nenhuma diferença encontrada.';
  list.innerHTML = diffs.map(([label, key]) => `<div class="p-3 rounded-xl border border-slate-200 dark:border-slate-700"><div class="text-xs font-bold">${label}</div><div class="grid grid-cols-2 gap-2 mt-2 text-[10px]"><label class="text-slate-500"><input type="radio" name="conflict-${key}" value="local" checked> Neste dispositivo: ${describe(c.localData?.[key])}</label><label class="text-slate-500"><input type="radio" name="conflict-${key}" value="cloud"> Na nuvem: ${describe(c.remoteData?.[key])}</label></div></div>`).join('');
  actions.classList.toggle('hidden', !diffs.length);
};
window.searchFinflowCloudLatest = async () => {
  const button = document.getElementById('conflict-cloud-search');
  const label = button?.querySelector('span');
  const result = document.getElementById('conflict-cloud-search-result');
  const user = auth?.currentUser;
  if (!user || !firebaseConfigured) {
    if (result) { result.textContent = 'Entre na sua conta para verificar os dados na nuvem.'; result.classList.remove('hidden'); }
    return;
  }

  const originalLabel = label?.textContent || 'Verificar dados na nuvem';
  if (button) button.disabled = true;
  if (label) label.textContent = 'Buscando na nuvem…';
  if (result) { result.textContent = ''; result.classList.add('hidden'); }
  try {
    const snap = await withTimeout(getDocFromServer(doc(db, 'users', user.uid)));
    if (auth.currentUser?.uid !== user.uid) return;
    const localData = currentLocalData();
    localSnapshot = localData;
    if (!snap.exists()) {
      cloudSnapshot = null;
      window.showFinflowConflicts?.(localData, null, 'Nenhuma sincronização foi encontrada na nuvem para esta conta.');
      if (result) { result.textContent = 'Nenhuma sincronização encontrada na nuvem.'; result.classList.remove('hidden'); }
      return;
    }

    const data = snap.data();
    const categories = window.mergeFinflowCategories?.(data.categories || null) || data.categories || null;
    cloudSnapshot = {
      banks: data.banks || [],
      transactions: data.transactions || [],
      monthlyBudget: data.monthlyBudget || 0,
      includeVaultsInTotal: !!data.includeVaultsInTotal,
      categories
    };
    window.showFinflowConflicts?.(localData, cloudSnapshot);
    const syncedAt = data.updatedAt?.toDate?.();
    const dateText = syncedAt
      ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(syncedAt)
      : 'data não informada';
    if (result) { result.textContent = `Última sincronização encontrada: ${dateText}. Os dados locais não foram alterados.`; result.classList.remove('hidden'); }
  } catch (err) {
    console.error(err);
    if (result) { result.textContent = 'Não foi possível buscar agora. Verifique sua conexão e tente novamente.'; result.classList.remove('hidden'); }
  } finally {
    if (button) button.disabled = false;
    if (label) label.textContent = originalLabel;
  }
};
function describe(value) {
  if (Array.isArray(value)) return `${value.length} itens`;
  if (value && typeof value === 'object') return `${Object.keys(value).length} grupos`;
  return value == null ? 'não configurado' : String(value);
}
window.resolveFinflowConflict = async source => {
  if (source === 'cloud') {
    const user = auth?.currentUser;
    if (!user || activeUid !== user.uid || pendingCloudWrites) {
      window.showToast('Aguarde a sincronização antes de aplicar a nuvem.', 'error'); return;
    }
    try {
      const snap = await withTimeout(getDocFromServer(doc(db, 'users', user.uid)));
      if (auth.currentUser?.uid !== user.uid || activeUid !== user.uid || pendingCloudWrites) return;
      if (!snap.exists()) { window.showToast('Nenhuma cópia encontrada na nuvem.', 'error'); return; }
      if (!preserveLocalBeforeCloud(user.uid, currentLocalData())) {
        window.showToast('Não foi possível preservar a cópia local. Nada foi alterado.', 'error'); return;
      }
      const remote = normalizeCloudData(snap.data());
      const pending = readPendingCloudState(user.uid);
      const wasReady = cloudReady;
      cloudReady = false;
      try { applyData(remote); } finally { cloudReady = wasReady; }
      if (pending) clearPendingCloudState(user.uid, pending.token);
      cloudSnapshot = remote; localSnapshot = currentLocalData();
      if (!wasReady) {
        cloudReady = true;
        subscribeToCloudChanges(user, loadGeneration);
        subscribeToFinflowHistory(user, loadGeneration);
      }
      window._finflowConflict = null;
      window.refreshFinflowConflicts?.();
      window.showToast('Dados atuais da nuvem aplicados neste dispositivo.');
    } catch (error) {
      console.error('Falha ao aplicar dados da nuvem.', error);
      window.showToast('Não foi possível consultar a nuvem. Nada foi enviado.', 'error');
    }
    return;
  }
  let data = source === 'local' ? localSnapshot : cloudSnapshot;
  if (source === 'selected' && localSnapshot && cloudSnapshot) {
    data = { ...localSnapshot };
    for (const key of ['banks', 'transactions', 'monthlyBudget', 'includeVaultsInTotal', 'categories']) {
      const choice = document.querySelector(`input[name="conflict-${key}"]:checked`)?.value;
      if (choice === 'cloud') data[key] = cloudSnapshot[key];
    }
  }
  if (!data) return;
  applyData(data); window._finflowConflict = null;
  if (cloudReady && activeUid) window.persistFinflowState(data);
  window.refreshFinflowConflicts?.();
  const message = source === 'local'
    ? 'Dados deste dispositivo enviados à nuvem.'
    : source === 'cloud'
      ? 'Dados da nuvem aplicados neste dispositivo.'
      : 'Seleção aplicada e sincronizada.';
  window.showToast(message);
};

window.retryFirebaseSync = () => {
  if (window.isFinflowDemoMode) return;
  if (auth?.currentUser) loadUserData(auth.currentUser);
};

window.addEventListener('online', () => {
  if (window.isFinflowDemoMode) return;
  window.showToast?.('Conexão de rede restabelecida.');
  if (auth?.currentUser && !cloudReady) { loadUserData(auth.currentUser); return; }
  const user = auth?.currentUser;
  let pendingHistoryReset = false;
  try { pendingHistoryReset = localStorage.getItem(pendingHistoryResetKey(user?.uid)) === 'true'; } catch {}
  if (!user || (!readPendingCloudState(user.uid) && !readPendingBankOrder(user.uid) && !pendingHistoryReset)) return;
  // Aguarda gravações já enfileiradas terminarem antes de reconciliar a cópia local.
  cloudWriteQueue.catch(() => {}).then(() => {
    let historyPending = false;
    try { historyPending = localStorage.getItem(pendingHistoryResetKey(user.uid)) === 'true'; } catch {}
    if (auth?.currentUser?.uid === user.uid && (readPendingCloudState(user.uid) || readPendingBankOrder(user.uid) || historyPending)) loadUserData(user);
  });
});

if (!firebaseConfigured) {
  loading.classList.add('hidden');
  screen.classList.remove('hidden'); screen.classList.add('flex');
  document.getElementById('firebase-setup-notice').classList.remove('hidden');
}
else onAuthStateChanged(auth, user => {
  if (window.isFinflowDemoMode) return;
  if (window.finflowForceLoginOnce) {
    window.finflowForceLoginOnce = false;
    loading.classList.add('hidden'); loading.classList.remove('flex');
    screen.classList.remove('hidden'); screen.classList.add('flex');
    if (user) signOut(auth).catch(error => console.warn('Não foi possível encerrar a sessão após a demonstração.', error));
    return;
  }
  clearTimeout(historyReadTimer);
  clearTimeout(historyWriteTimer);
  historySubscription++;
  unsubscribeHistory?.();
  unsubscribeHistory = null;
  document.getElementById('history-status').textContent = '';
  document.getElementById('history-retry').classList.add('hidden');
  if (user) prepareLocalProfileForUser(user.uid);
  else clearLocalProfileAfterSignOut();
  if (user?.email) rememberDeviceAccount(user.email, user.displayName);
  window.updateFinflowPreferredAccountUi(user);
  const connectedEmail = document.getElementById('connected-account-email');
  if (connectedEmail) connectedEmail.textContent = user?.email || '';
  const connectedName = document.getElementById('connected-account-name');
  if (connectedName) connectedName.textContent = user?.displayName?.trim() || 'Nome não informado';
  const accountNameInput = document.getElementById('account-name-input');
  if (accountNameInput && document.activeElement !== accountNameInput) accountNameInput.value = user?.displayName?.trim() || '';
  if (!user) {
    loadGeneration++;
    unsubscribeCloud?.(); unsubscribeCloud = null;
    unsubscribeHistory?.(); unsubscribeHistory = null;
    activeUid = null; cloudReady = false; localSnapshot = null; cloudSnapshot = null;
    window._finflowConflict = null;
    closeDeviceLock();
    loading.classList.add('hidden');
    screen.classList.remove('hidden'); screen.classList.add('flex');
    return;
  }
  if (skipDeviceUnlockUidOnce === user.uid) {
    skipDeviceUnlockUidOnce = null;
    closeDeviceLock();
    loadUserData(user);
    return;
  }
  const localUnlock = readDeviceUnlock(user.uid);
  if (localUnlock?.enabled && localUnlock.credentialId) {
    showDeviceLock(user);
    return;
  }
  closeDeviceLock();
  loadUserData(user);
});

window.persistFinflowState = data => {
  if (window.isFinflowDemoMode) return Promise.resolve(true);
  if (window._finflowConflict) return Promise.resolve(false);
  if (firebaseConfigured && !window.canReadFinflowHistory()) return Promise.resolve(false);
  let payload;
  try { payload = JSON.parse(JSON.stringify({ ...currentLocalData(), ...data })); }
  catch (error) { console.error('Falha ao preparar os dados para sincronização.', error); return Promise.resolve(false); }
  localSnapshot = payload;
  if (!firebaseConfigured || !activeUid || !cloudReady) return Promise.resolve(null);
  const uid = activeUid;
  const pending = markPendingCloudState(uid);
  pendingCloudWrites++;
  const write = cloudWriteQueue.catch(() => {}).then(() => withTimeout(setDoc(doc(db, 'users', uid), { ...payload, updatedAt: serverTimestamp() }, { merge: true }), 20000));
  cloudWriteQueue = write;
  return write.then(() => {
    if (activeUid === uid) {
      cloudSnapshot = payload;
      localSnapshot = readPendingCloudState(uid)?.token === pending.token ? payload : currentLocalData();
      window._finflowConflict = null;
      window.refreshFinflowConflicts?.();
    }
    clearPendingCloudState(uid, pending.token);
    recordFinflowDeviceSync(uid);
    return true;
  }).catch(err => {
    console.error('Falha ao salvar os lançamentos na nuvem.', err);
    window.showToast('Lançamento salvo neste aparelho, mas ainda não foi sincronizado. Verifique a conexão antes de atualizar.', 'error');
    return false;
  }).finally(() => { pendingCloudWrites = Math.max(0, pendingCloudWrites - 1); });
};

window.persistFinflowDisplayPreferences = preferences => {
  if (window.isFinflowDemoMode) return Promise.resolve(true);
  const safePreferences = normalizeDisplayPreferences(preferences) || [];
  if (!firebaseConfigured || !activeUid || !cloudReady) return Promise.resolve(false);
  const uid = activeUid;
  pendingCloudWrites++;
  const write = cloudWriteQueue.catch(() => {}).then(() => setDoc(doc(db, 'users', uid), { displayPreferences: safePreferences, updatedAt: serverTimestamp() }, { merge: true }));
  cloudWriteQueue = write;
  return write.then(() => { recordFinflowDeviceSync(uid); return true; }).catch(error => {
    console.error('Falha ao sincronizar as preferências de exibição.', error);
    window.showToast('Preferências salvas neste aparelho; ainda não foi possível sincronizá-las com a nuvem.', 'error');
    return false;
  }).finally(() => { pendingCloudWrites = Math.max(0, pendingCloudWrites - 1); });
};

window.persistFinflowCyclePreferences = preferences => {
  if (window.isFinflowDemoMode) return Promise.resolve(true);
  const safePreferences = normalizeCyclePreferences(preferences);
  if (!safePreferences || !firebaseConfigured || !activeUid || !cloudReady) return Promise.resolve(false);
  const uid = activeUid;
  pendingCloudWrites++;
  const write = cloudWriteQueue.catch(() => {}).then(() => setDoc(doc(db, 'users', uid), { cyclePreferences: safePreferences, updatedAt: serverTimestamp() }, { merge: true }));
  cloudWriteQueue = write;
  return write.then(() => { recordFinflowDeviceSync(uid); return true; }).catch(error => {
    console.error('Falha ao sincronizar as preferências de ciclo.', error);
    window.showToast('Ciclo salvo neste aparelho; ainda não foi possível sincronizá-lo com a nuvem.', 'error');
    return false;
  }).finally(() => { pendingCloudWrites = Math.max(0, pendingCloudWrites - 1); });
};

window.persistFinflowBankOrder = order => {
  if (window.isFinflowDemoMode) return Promise.resolve(true);
  const safeOrder = normalizeBankOrder(order) || [];
  if (!firebaseConfigured || !activeUid || !cloudReady) return Promise.resolve(null);
  const uid = activeUid;
  const pending = markPendingBankOrder(uid);
  pendingCloudWrites++;
  const write = cloudWriteQueue.catch(() => {}).then(() => setDoc(doc(db, 'users', uid), {
    bankOrder: safeOrder,
    bankOrderUpdatedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  }, { merge: true }));
  cloudWriteQueue = write;
  return write.then(() => {
    clearPendingBankOrder(uid, pending.token);
    recordFinflowDeviceSync(uid);
    return true;
  }).catch(error => {
    console.error('Falha ao sincronizar a ordem dos bancos.', error);
    window.showToast('Ordem salva neste aparelho; a sincronização com a nuvem será tentada novamente.', 'error');
    return false;
  }).finally(() => { pendingCloudWrites = Math.max(0, pendingCloudWrites - 1); });
};

window.addEventListener('beforeunload', event => {
  if (pendingCloudWrites > 0) {
    event.preventDefault();
    event.returnValue = '';
  }
});

let refreshFromServerInFlight = false;
async function refreshFromServerOnResume() {
  if (window.isFinflowDemoMode) return;
  const user = auth?.currentUser, generation = loadGeneration;
  if (!user || activeUid !== user.uid || !cloudReady || refreshFromServerInFlight ||
      pendingCloudWrites || readPendingCloudState(user.uid) || window._finflowConflict || !cloudSnapshot) return;
  if (JSON.stringify(currentLocalData()) !== JSON.stringify(cloudSnapshot)) return;
  refreshFromServerInFlight = true;
  try {
    const snap = await withTimeout(getDocFromServer(doc(db, 'users', user.uid)));
    if (!snap.exists() || generation !== loadGeneration || auth.currentUser?.uid !== user.uid ||
        pendingCloudWrites || readPendingCloudState(user.uid) || window._finflowConflict) return;
    const remote = normalizeCloudData(snap.data()), local = currentLocalData();
    if (JSON.stringify(local) !== JSON.stringify(cloudSnapshot) || JSON.stringify(local) === JSON.stringify(remote)) return;
    if (!preserveLocalBeforeCloud(user.uid, local)) return;
    const wasReady = cloudReady; cloudReady = false;
    try { applyData(remote); } finally { cloudReady = wasReady; }
    cloudSnapshot = remote; localSnapshot = currentLocalData();
    window.refreshFinflowConflicts?.();
  } catch (error) { console.warn('Não foi possível atualizar a cópia da nuvem.', error); }
  finally { refreshFromServerInFlight = false; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshFromServerOnResume(); });
window.addEventListener('pageshow', () => { refreshFromServerOnResume(); });
window.openPreservedFinflowCopy = async () => {
  const user = auth?.currentUser;
  if (!user || activeUid !== user.uid) return;
  try {
    const saved = JSON.parse(localStorage.getItem(preservedLocalKey(user.uid)) || 'null');
    if (!saved?.data) { window.showToast('Nenhuma cópia local preservada.'); return; }
    const snap = await withTimeout(getDocFromServer(doc(db, 'users', user.uid)));
    if (auth.currentUser?.uid !== user.uid || !snap.exists()) return;
    window.showFinflowConflicts?.(saved.data, normalizeCloudData(snap.data()), 'Cópia local preservada para comparação.');
  } catch { window.showToast('Não foi possível consultar a cópia preservada.', 'error'); }
};
