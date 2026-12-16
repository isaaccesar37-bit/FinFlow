import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';

// Copie os dados do Firebase Console > Configurações do projeto > Seus apps.
// Não coloque aqui a chave privada de uma conta de serviço.
export const firebaseConfig = {
  apiKey: 'AIzaSyAX_sSLWMaRARqEXBH-KO9vdKntY0Ki1v8',
  authDomain: 'finflow-468ea.firebaseapp.com',
  projectId: 'finflow-468ea',
  storageBucket: 'finflow-468ea.firebasestorage.app',
  messagingSenderId: '451377294441',
  appId: '1:451377294441:web:75251dcb2ada35a68ac6f8',
  measurementId: 'G-GSTHNZNGTY'
};
export const firebaseConfigured = !Object.values(firebaseConfig).some(v => String(v).includes('COLE_') || String(v).includes('SEU_'));
export const app = firebaseConfigured ? initializeApp(firebaseConfig) : null;
export const auth = app ? getAuth(app) : null;
export const db = app ? getFirestore(app) : null;
