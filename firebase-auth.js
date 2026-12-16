import { auth, db, firebaseConfigured } from './firebase-config.js';
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged, updateProfile, setPersistence, browserLocalPersistence } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import { doc, getDoc, setDoc, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';

let mode = 'login';
let activeUid = null;
let cloudReady = false;
let writeTimer;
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
  activeUid = user.uid;
  cloudReady = false;
  screen.classList.add('hidden'); screen.classList.remove('flex');
  loading.classList.remove('hidden'); loading.classList.add('flex');
  document.getElementById('app-loading-message').textContent = 'Atualizando suas informações…';
  document.getElementById('app-loading-retry').classList.add('hidden');
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await withTimeout(getDoc(ref));
    if (generation !== loadGeneration || auth.currentUser?.uid !== user.uid) return;
    if (snap.exists()) {
      const data = snap.data();
      if (Array.isArray(data.banks)) window.banks = data.banks;
      if (Array.isArray(data.transactions)) window.transactions = data.transactions;
      if (typeof data.monthlyBudget === 'number') window.monthlyBudget = data.monthlyBudget;
      if (typeof data.includeVaultsInTotal === 'boolean') window.includeVaultsInTotal = data.includeVaultsInTotal;
      localStorage.setItem('finflow_banks_v6', JSON.stringify(window.banks));
      localStorage.setItem('finflow_tx_v6', JSON.stringify(window.transactions));
      localStorage.setItem('finflow_budget_v6', String(window.monthlyBudget));
      localStorage.setItem('finflow_include_vaults_v6', String(window.includeVaultsInTotal));
      localStorage.setItem('finflow_migrated_uid_v1', user.uid);
    } else {
      window.banks = []; window.transactions = []; window.monthlyBudget = 0; window.includeVaultsInTotal = false;
      localStorage.setItem('finflow_migrated_uid_v1', user.uid);
      await withTimeout(setDoc(ref, { banks: window.banks, transactions: window.transactions, monthlyBudget: window.monthlyBudget, includeVaultsInTotal: window.includeVaultsInTotal, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }));
      if (generation !== loadGeneration || auth.currentUser?.uid !== user.uid) return;
    }
    cloudReady = true;
    loading.classList.add('hidden'); loading.classList.remove('flex');
    window.renderApp();
  } catch (err) {
    if (generation !== loadGeneration) return;
    console.error(err);
    document.getElementById('app-loading-message').textContent = 'Não foi possível conectar ao Firebase. Verifique a internet e tente novamente.';
    document.getElementById('app-loading-retry').classList.remove('hidden');
  }
}

window.retryFirebaseSync = () => {
  if (auth?.currentUser) loadUserData(auth.currentUser);
};

if (!firebaseConfigured) {
  loading.classList.add('hidden');
  screen.classList.remove('hidden'); screen.classList.add('flex');
  document.getElementById('firebase-setup-notice').classList.remove('hidden');
}
else onAuthStateChanged(auth, user => {
  document.getElementById('sign-out').classList.toggle('hidden',!user);
  if (!user) {
    loadGeneration++;
    activeUid = null; cloudReady = false;
    loading.classList.add('hidden');
    screen.classList.remove('hidden'); screen.classList.add('flex');
    return;
  }
  loadUserData(user);
});

window.persistFinflowState = data => {
  if(!firebaseConfigured||!activeUid||!cloudReady) return;
  clearTimeout(writeTimer);
  writeTimer=setTimeout(()=>setDoc(doc(db,'users',activeUid),{...data,updatedAt:serverTimestamp()},{merge:true}).catch(err=>{console.error(err); window.showToast('Falha ao sincronizar com a nuvem.','error');}),500);
};
