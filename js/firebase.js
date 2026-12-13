import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';
import { getFunctions } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js';
import { getAnalytics, isSupported } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-analytics.js';

// HaniTech School Management Platform - Firebase Web App configuration.
export const firebaseConfig = {
  apiKey: 'AIzaSyAiMJdiDqlpcg8JWx60XtJMjaLNRK0ZUDE',
  authDomain: 'hanitech-digital.firebaseapp.com',
  projectId: 'hanitech-digital',
  storageBucket: 'hanitech-digital.firebasestorage.app',
  messagingSenderId: '905849494991',
  appId: '1:905849494991:web:5d7a489d5aeb24bd5546ba',
  measurementId: 'G-BF86F73M2Q'
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});
export const functions = getFunctions(app, 'us-central1');
// Analytics is optional and may be unsupported in some browsers or local environments.
export const analyticsPromise = isSupported()
  .then(supported => supported ? getAnalytics(app) : null)
  .catch(() => null);
