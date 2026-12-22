// حساب الموردين: كام عليك ولمين. بيشتغل لوحده ومش بيلمس db.js
import { getApps, getApp, initializeApp } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js';
import { getFirestore, collection, addDoc, deleteDoc, doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const COL = 'supplierLedger';
// بناخد نفس الاتصال اللي db.js فتحه، ومنطلبوش وقت تحميل الملف
const db = () => getFirestore(getApps().length ? getApp() : initializeApp(firebaseConfig));

export function watchLedger(onData, onError) {
  return onSnapshot(collection(db(), COL), snap => onData(snap.docs.map(d => ({ ...d.data(), id: d.id }))), onError);
}

export async function addEntry({ supplier, amount, type, note }) {
  const name = String(supplier ?? '').trim().slice(0, 80);
  const n = Math.round(Number(amount) * 100) / 100;
  if (!name) throw new Error('اكتب اسم المورد');
  if (!Number.isFinite(n) || n <= 0 || n > 1e9) throw new Error('اكتب مبلغ صح');
  if (type !== 'debt' && type !== 'pay') throw new Error('عملية غلط');
  await addDoc(collection(db(), COL), { date: new Date().toISOString(), supplier: name, amount: n, type, note: String(note ?? '').trim().slice(0, 120) });
}

export const removeEntry = id => deleteDoc(doc(db(), COL, id));
