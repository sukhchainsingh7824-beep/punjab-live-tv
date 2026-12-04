import { initializeApp, getApps } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getDatabase } from 'firebase/database';

// Firebase Web config is public client configuration, not an admin credential.
const firebaseConfig = {
  apiKey: "AIzaSyDhpQwTdZTd2ipXPzXiLpfM-Cpe7YEzX50",
  authDomain: "punjab-live-tv.firebaseapp.com",
  databaseURL: "https://punjab-live-tv-default-rtdb.firebaseio.com",
  projectId: "punjab-live-tv",
  storageBucket: "punjab-live-tv.firebasestorage.app",
  messagingSenderId: "974570305500",
  appId: "1:974570305500:web:8780ffadb332c7eae54119",
  measurementId: "G-ZDSKG03PZT"
};

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);

export const firebaseReady = true;
export const auth = getAuth(app);
export const database = getDatabase(app);
