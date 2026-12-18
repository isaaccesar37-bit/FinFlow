import { auth, db, firebaseConfigured } from './firebase-config.js';
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged, updateProfile, setPersistence, browserLocalPersistence } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import { doc, getDoc, setDoc, onSnapshot, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';

let mode = 'login';
let activeUid = null;
let cloudReady = false;
let writeTimer;
let localSnapshot = null;
let cloudSnapshot = null;
let unsubscribeCloud = null;
const screen = document.getElementById('auth-screen');
const loading = document.getElementById('app-loading');
const showError = message => { const el=document.getElementById('auth-error'); el.textContent=message; el.classList.remove('hidden'); };
window.setAuthMode = next => {
  mode=next; document.getElementById('auth-error').classList.add('hidden');
  const reg=next==='register'; document.getElementById('auth-name-wrap').classList.toggle('hidden',!reg);
  document.getElementById('auth-submit').textContent=reg?'Criar conta':'Entrar';
  document.getElementById('login-tab').className=reg?'rounded-lg py-2 text-sm font-semibold text-slate-500':'rounded-lg bg-white py-2 text-sm font-semibold text-slate-800';
  document.getElementById('register-tab').className=reg?'rounded-lg bg-white py-2 text-sm font-semibold text-slate-800':'rounded-lg py-2 text-sm font-semibold text-slate-500';
  document.getElementById('auth-password').autocomplete=reg?'new-password':'current-password';
};
window.finflowSignOut = () => signOut(auth);

document.getElementById('auth-form').addEventListener('submit', async e => {
  e.preventDefault(); if (!firebaseConfigured) { showError('Configure firebase-config.js e publique o app em um servidor HTTPS.'); return; }
  const button=document.getElementById('auth-submit'); button.disabled=true;
  try {
    await setPersistence(auth, browserLocalPersistence);
    const email=document.getElementById('auth-email').value.trim(); const password=document.getElementById('auth-password').value;
    if(mode==='register') { const cred=await createUserWithEmailAndPassword(auth,email,password); const name=document.getElementById('auth-name').value.trim(); if(name) await updateProfile(cred.user,{displayName:name}); }
    else await signInWithEmailAndPassword(auth,email,password);
  } catch(err) { showError(({ 'auth/email-already-in-use':'Este e-mail já está cadastrado.','auth/invalid-email':'Informe um e-mail válido.','auth/weak-password':'A senha precisa ter pelo menos 6 caracteres.','auth/invalid-credential':'E-mail ou senha incorretos.','auth/too-many-requests':'Muitas tentativas. Aguarde e tente novamente.'})[err.code] || 'Não foi possível entrar. Verifique sua conexão e as configurações do Firebase.'); }
  finally { button.disabled=false; }
});

let loadGeneration = 0;
const withTimeout = (promise, timeoutMs = 12000) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('Firebase request timed out')), timeoutMs))
]);

async function loadUserData(user) {
  const generation = ++loadGeneration;
  let remoteCategoriesNeedMigration = false;
  activeUid = user.uid;
  cloudReady = false;
  screen.classList.add('hidden'); screen.classList.remove('flex');
  loading.classList.add('hidden'); loading.classList.remove('flex');
  localSnapshot = currentLocalData();
  window.renderApp();
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await withTimeout(getDoc(ref));
    if (generation !== loadGeneration || auth.currentUser?.uid !== user.uid) return;
    if (snap.exists()) {
      const data = snap.data();
      const mergedCategories = window.mergeFinflowCategories?.(data.categories || null) || data.categories || null;
      remoteCategoriesNeedMigration = JSON.stringify(data.categories || null) !== JSON.stringify(mergedCategories);
      cloudSnapshot = { banks: data.banks || [], transactions: data.transactions || [], monthlyBudget: data.monthlyBudget || 0, includeVaultsInTotal: !!data.includeVaultsInTotal, categories: mergedCategories };
      if (!localSnapshot || !localSnapshot.banks?.length && !localSnapshot.transactions?.length) {
        applyData(cloudSnapshot);
      } else if (JSON.stringify(localSnapshot) === JSON.stringify(cloudSnapshot)) {
        // Local cache already matches the cloud copy.
      } else {
        window.showFinflowConflicts?.(localSnapshot, cloudSnapshot);
      }
    } else {
      if (localSnapshot && (localSnapshot.banks?.length || localSnapshot.transactions?.length)) {
        cloudSnapshot = { banks: [], transactions: [], monthlyBudget: 0, includeVaultsInTotal: false, categories: null };
        window.showFinflowConflicts?.(localSnapshot, cloudSnapshot);
      } else {
        cloudSnapshot = currentLocalData();
        await withTimeout(setDoc(ref, { ...cloudSnapshot, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }));
      }
      if (generation !== loadGeneration || auth.currentUser?.uid !== user.uid) return;
    }
    cloudReady = true;
    subscribeToCloudChanges(user, generation);
    if (remoteCategoriesNeedMigration && JSON.stringify(currentLocalData().categories || null) === JSON.stringify(cloudSnapshot?.categories || null)) {
      window.persistFinflowState({ categories: cloudSnapshot.categories });
    }
    window.refreshFinflowConflicts?.();
  } catch (err) {
    if (generation !== loadGeneration) return;
    console.error(err);
    window.showFinflowConflicts?.(localSnapshot, null, 'Sem conexão com a nuvem. O app está usando os últimos dados salvos neste dispositivo.');
  }
}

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
  unsubscribeCloud = onSnapshot(doc(db, 'users', user.uid), snap => {
    if (generation !== loadGeneration || auth.currentUser?.uid !== user.uid || !cloudReady || !snap.exists()) return;
    const remote = normalizeCloudData(snap.data());
    const local = currentLocalData();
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
  list.innerHTML = diffs.map(([label, key]) => `<div class="p-3 rounded-xl border border-slate-200 dark:border-slate-700"><div class="text-xs font-bold">${label}</div><div class="grid grid-cols-2 gap-2 mt-2 text-[10px]"><label class="text-slate-500"><input type="radio" name="conflict-${key}" value="local" checked> Local: ${describe(c.localData?.[key])}</label><label class="text-slate-500"><input type="radio" name="conflict-${key}" value="cloud"> Nuvem: ${describe(c.remoteData?.[key])}</label></div></div>`).join('');
  actions.classList.toggle('hidden', !diffs.length);
};
window.searchFinflowCloudLatest = async () => {
  const button = document.getElementById('conflict-cloud-search');
  const label = button?.querySelector('span');
  const result = document.getElementById('conflict-cloud-search-result');
  const user = auth?.currentUser;
  if (!user || !firebaseConfigured) {
    if (result) { result.textContent = 'Entre na sua conta para buscar a sincronização na nuvem.'; result.classList.remove('hidden'); }
    return;
  }

  const originalLabel = label?.textContent || 'Buscar última sincronização na nuvem';
  if (button) button.disabled = true;
  if (label) label.textContent = 'Buscando na nuvem…';
  if (result) { result.textContent = ''; result.classList.add('hidden'); }
  try {
    const snap = await withTimeout(getDoc(doc(db, 'users', user.uid)));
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
window.resolveFinflowConflict = source => {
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
  window.showToast(source === 'local' ? 'Dados locais enviados à nuvem.' : 'Dados da nuvem aplicados neste dispositivo.');
};

window.retryFirebaseSync = () => {
  if (auth?.currentUser) loadUserData(auth.currentUser);
};

if (!firebaseConfigured) {
  loading.classList.add('hidden');
  screen.classList.remove('hidden'); screen.classList.add('flex');
  document.getElementById('firebase-setup-notice').classList.remove('hidden');
}
else onAuthStateChanged(auth, user => {
  document.querySelectorAll('.sign-out-button').forEach(button => button.classList.toggle('hidden', !user));
  if (!user) {
    loadGeneration++;
    unsubscribeCloud?.(); unsubscribeCloud = null;
    activeUid = null; cloudReady = false;
    loading.classList.add('hidden');
    screen.classList.remove('hidden'); screen.classList.add('flex');
    return;
  }
  loadUserData(user);
});

window.persistFinflowState = data => {
  localSnapshot = { ...currentLocalData(), ...data };
  if(!firebaseConfigured||!activeUid||!cloudReady) return;
  clearTimeout(writeTimer);
  writeTimer=setTimeout(()=>setDoc(doc(db,'users',activeUid),{...data,updatedAt:serverTimestamp()},{merge:true}).then(()=>{cloudSnapshot={...currentLocalData(),...data};window._finflowConflict=null;window.refreshFinflowConflicts?.();}).catch(err=>{console.error(err); window.showToast('Falha ao sincronizar com a nuvem.','error');}),500);
};
