import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import { initializeFirestore, type Firestore } from "firebase/firestore";
import { getAuth, type Auth } from "firebase/auth";

/**
 * Firebase 為選配：未設定環境變數時回傳 null，網站使用本機示範模式。
 * 低額度原則：課程目錄走靜態 JSON（CDN），Firestore 只存評價/彙總/快照，
 * 讀取分頁、不用即時監聽（onSnapshot）。
 */
const config = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

export const firebaseEnabled = Boolean(config.apiKey && config.projectId);

let app: FirebaseApp | null = null;
export function getFirebaseApp(): FirebaseApp | null {
  if (!firebaseEnabled) return null;
  if (!app) app = getApps()[0] ?? initializeApp(config);
  return app;
}
let db: Firestore | null = null;
export function getDb(): Firestore | null {
  const a = getFirebaseApp();
  if (!a) return null;
  // ignoreUndefinedProperties：選填欄位沒填（undefined）時整欄省略，
  // 避免 SDK 因 unsupported field value: undefined 直接 throw 擋下寫入。
  if (!db) db = initializeFirestore(a, { ignoreUndefinedProperties: true });
  return db;
}
export function getFirebaseAuth(): Auth | null {
  const a = getFirebaseApp();
  return a ? getAuth(a) : null;
}
