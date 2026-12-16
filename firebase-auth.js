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

if (!firebaseConfigured) {
  loading.classList.add('hidden');
  screen.classList.remove('hidden'); screen.classList.add('flex');
  document.getElementById('firebase-setup-notice').classList.remove('hidden');
}
else onAuthStateChanged(auth, async user => {
  activeUid=user?.uid||null; cloudReady=false;
  document.getElementById('sign-out').classList.toggle('hidden',!user);
  if (!user) {
    loading.classList.add('hidden');
    screen.classList.remove('hidden'); screen.classList.add('flex');
    return;
  }
  screen.classList.add('hidden'); screen.classList.remove('flex');
  loading.classList.remove('hidden'); loading.classList.add('flex');
  try {
    const ref=doc(db,'users',user.uid); const snap=await getDoc(ref);
    if(snap.exists()) {
      const data=snap.data();
      if(Array.isArray(data.banks)) window.banks=data.banks;
      if(Array.isArray(data.transactions)) window.transactions=data.transactions;
      if(typeof data.monthlyBudget==='number') window.monthlyBudget=data.monthlyBudget;
      if(typeof data.includeVaultsInTotal==='boolean') window.includeVaultsInTotal=data.includeVaultsInTotal;
      localStorage.setItem('finflow_banks_v6',JSON.stringify(window.banks)); localStorage.setItem('finflow_tx_v6',JSON.stringify(window.transactions)); localStorage.setItem('finflow_budget_v6',String(window.monthlyBudget)); localStorage.setItem('finflow_include_vaults_v6',String(window.includeVaultsInTotal));
      localStorage.setItem('finflow_migrated_uid_v1',user.uid);
    } else {
      // Every account starts with an empty ledger, independent of browser-local demo data.
      window.banks=[];
      window.transactions=[]; window.monthlyBudget=0; window.includeVaultsInTotal=false;
      localStorage.setItem('finflow_migrated_uid_v1',user.uid);
      await setDoc(ref,{banks:window.banks,transactions:window.transactions,monthlyBudget:window.monthlyBudget,includeVaultsInTotal:window.includeVaultsInTotal,createdAt:serverTimestamp(),updatedAt:serverTimestamp()});
    }
    cloudReady=true;
    loading.classList.add('hidden'); loading.classList.remove('flex');
    window.renderApp();
  } catch(err) {
    console.error(err);
    loading.classList.add('hidden'); loading.classList.remove('flex');
    window.renderApp();
    window.showToast('Não foi possível atualizar os dados agora. Sua sessão continua ativa; confira a conexão.', 'error');
  }
});

window.persistFinflowState = data => {
  if(!firebaseConfigured||!activeUid||!cloudReady) return;
  clearTimeout(writeTimer);
  writeTimer=setTimeout(()=>setDoc(doc(db,'users',activeUid),{...data,updatedAt:serverTimestamp()},{merge:true}).catch(err=>{console.error(err); window.showToast('Falha ao sincronizar com a nuvem.','error');}),500);
};
