// حساب الموردين: كام عليك ولمين. بيشتغل لوحده ومش بيلمس db.js
import { getApps, getApp, initializeApp } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js';
import { getFirestore, collection, addDoc, deleteDoc, updateDoc, doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const COL = 'supplierLedger';
// بناخد نفس الاتصال اللي db.js فتحه، ومنطلبوش وقت تحميل الملف
const db = () => getFirestore(getApps().length ? getApp() : initializeApp(firebaseConfig));
const clean = n => { const v = Math.round(Number(n) * 100) / 100; if (!Number.isFinite(v) || v <= 0 || v > 1e9) throw new Error('اكتب مبلغ صح'); return v; };

export function watchLedger(onData, onError) {
  return onSnapshot(collection(db(), COL), snap => onData(snap.docs.map(d => ({ ...d.data(), id: d.id }))), onError);
}

export async function addEntry({ supplier, amount, type, note }) {
  const name = String(supplier ?? '').trim().slice(0, 80);
  if (!name) throw new Error('اكتب اسم المورد');
  if (type !== 'debt' && type !== 'pay') throw new Error('عملية غلط');
  await addDoc(collection(db(), COL), { date: new Date().toISOString(), supplier: name, amount: clean(amount), type, note: String(note ?? '').trim().slice(0, 120) });
}

// تعديل المبلغ والملاحظة (القطع في المرتجع بتتعدل من المخزن مش من هنا)
export const updateEntry = (id, { amount, note, supplier }) => {
  const name = String(supplier ?? '').trim().slice(0, 80);
  if (!name) throw new Error('اكتب اسم المورد');
  return updateDoc(doc(db(), COL, id), { amount: clean(amount), note: String(note ?? '').trim().slice(0, 120), supplier: name });
};

export const removeEntry = id => deleteDoc(doc(db(), COL, id));
