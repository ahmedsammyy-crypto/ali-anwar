// كل التعامل مع Firebase هنا
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js';
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js';
import { initializeFirestore, getFirestore, persistentLocalCache, collection, doc, addDoc, updateDoc, deleteDoc, onSnapshot, query, orderBy, limit, where, getDocs, setDoc, runTransaction } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

export const configured = !firebaseConfig.apiKey.startsWith('PUT');
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let db;
try { db = initializeFirestore(app, { localCache: persistentLocalCache() }); }
catch { db = getFirestore(app); }

export const login = (email, pass) => signInWithEmailAndPassword(auth, email, pass);
export const logout = () => signOut(auth);
export const onUser = f => onAuthStateChanged(auth, f);

// تحديث مباشر: أي تغيير من أي جهاز بيظهر على طول
export function watch(onData, onError) {
  const data = {}, stop = [];
  const listen = (name, q) => stop.push(onSnapshot(q, snap => {
    data[name] = snap.docs.map(d => ({ ...d.data(), id: d.id }));
    if (data.products && data.sales && data.purchases && data.debts && data.trash && data.reports && data.shifts && data.expenses) onData(data);
  }, onError));
  listen('products', query(collection(db, 'products'), orderBy('name')));
  // آخر 300 فاتورة بس عشان منستهلكش الحصة المجانية
  listen('sales', query(collection(db, 'sales'), orderBy('no', 'desc'), limit(300)));
  listen('purchases', query(collection(db, 'purchases'), orderBy('no', 'desc'), limit(100)));
  listen('trash', query(collection(db, 'sales'), where('deleted', '==', true)));
  listen('shifts', query(collection(db, 'shifts'), orderBy('openedAt', 'desc'), limit(60)));
  listen('expenses', query(collection(db, 'expenses'), orderBy('date', 'desc'), limit(200)));
  listen('reports', query(collection(db, 'reports'), orderBy('month', 'desc')));
  listen('debts', query(collection(db, 'debts'), orderBy('date')));
  return () => stop.forEach(s => s());
}

const money = n => Math.round(n * 100) / 100;
const text = v => String(v ?? '').trim().slice(0, 80);
function num(v, label, { min = 0, int = false } = {}) {
  const n = Number(v);
  if (v === '' || !Number.isFinite(n) || n < min || n > 1e9 || (int && !Number.isInteger(n))) throw new Error('قيمة غلط: ' + label);
  return int ? n : money(n);
}
const counters = () => doc(db, 'meta', 'counters');
const productRef = id => doc(db, 'products', id);

export async function saveProduct(f) {
  const d = {
    name: text(f.name), car: text(f.car), category: text(f.category) || 'متنوع',
    cost: num(f.cost, 'سعر الشرا'), price: num(f.price, 'سعر البيع'), min: num(f.min, 'حد التنبيه', { int: true }),
  };
  if (!d.name) throw new Error('اكتب اسم الصنف');
  if (f.id) await updateDoc(productRef(f.id), d);
  else await addDoc(collection(db, 'products'), { ...d, qty: num(f.qty, 'الكمية', { int: true }), addedAt: new Date().toISOString() });
}
export const removeProduct = id => deleteDoc(productRef(id));

// العمليات دي "transaction": يا تتسجل كلها يا متتسجلش، حتى لو جهازين بيبيعوا في نفس الوقت
export function purchase(f) {
  const qty = num(f.qty, 'الكمية', { min: 1, int: true }), cost = num(f.cost, 'سعر الشرا');
  return runTransaction(db, async t => {
    const c = (await t.get(counters())).data() || {};
    const snap = await t.get(productRef(f.id));
    if (!snap.exists()) throw new Error('الصنف مش موجود');
    const p = snap.data(), no = c.purchase || 1;
    t.update(productRef(f.id), { lastStockAt: new Date().toISOString(), qty: p.qty + qty, cost: money((p.cost * p.qty + cost * qty) / (p.qty + qty)) });
    t.set(doc(db, 'purchases', String(no)), { no, date: new Date().toISOString(), supplier: text(f.supplier), name: p.name, qty, cost, total: money(cost * qty) });
    t.set(counters(), { ...c, purchase: no + 1 });
  });
}
export function sell({ items, customer, phone, discount }) {
  if (!items.length) throw new Error('الفاتورة فاضية');
  const off = num(discount || 0, 'الخصم');
  return runTransaction(db, async t => {
    const c = (await t.get(counters())).data() || {};
    const found = [];
    for (const i of items) {
      const snap = await t.get(productRef(i.id));
      if (!snap.exists()) throw new Error('فيه صنف اتمسح من المخزن');
      const p = snap.data(), qty = num(i.qty, 'الكمية', { min: 1, int: true });
      if (qty > p.qty) throw new Error(`المتاح من "${p.name}" ${p.qty} بس`);
      found.push({ id: i.id, p, qty });
    }
    const lines = found.map(({ id, p, qty }) => ({ id, name: p.name, car: p.car, price: p.price, cost: p.cost, qty, total: money(p.price * qty) }));
    const subtotal = money(lines.reduce((s, i) => s + i.total, 0));
    if (off > subtotal) throw new Error('الخصم أكبر من الإجمالي');
    const total = money(subtotal - off), no = c.sale || 1;
    const sale = { no, date: new Date().toISOString(), customer: text(customer), phone: text(phone), items: lines, subtotal, discount: off, total,
      profit: money(total - lines.reduce((s, i) => s + i.cost * i.qty, 0)), cancelled: false };
    found.forEach(({ id, p, qty }) => t.update(productRef(id), { qty: p.qty - qty }));
    t.set(doc(db, 'sales', String(no)), sale);
    t.set(counters(), { ...c, sale: no + 1 });
    return sale;
  });
}
export function cancelSale(no) {
  return runTransaction(db, async t => {
    const ref = doc(db, 'sales', String(no));
    const s = (await t.get(ref)).data();
    if (!s || s.cancelled) throw new Error('الفاتورة مش موجودة أو ملغية');
    const found = [];
    for (const i of s.items) found.push({ i, snap: await t.get(productRef(i.id)) });
    found.forEach(({ i, snap }) => { if (snap.exists()) t.update(productRef(i.id), { qty: snap.data().qty + i.qty }); });
    t.update(ref, { cancelled: true });
  });
}

// سلة المهملات: الفاتورة بتتنقل ومش بتتمسح، وبعد كده بتتمسح لوحدها بعد 7 أيام
const saleRef = no => doc(db, 'sales', String(no));
export const trashSale = no => updateDoc(saleRef(no), { deleted: true, deletedAt: new Date().toISOString() });
export const restoreSale = no => updateDoc(saleRef(no), { deleted: false, deletedAt: null });
export const purgeSale = no => deleteDoc(saleRef(no));
export function emptyOldTrash(sales) {
  const cutoff = Date.now() - 7 * 864e5;
  return Promise.all(sales.filter(s => s.deleted && s.deletedAt && new Date(s.deletedAt).getTime() < cutoff).map(s => deleteDoc(saleRef(s.no))));
}
// الأجل
export function addDebt(f) {
  const name = text(f.name);
  if (!name) throw new Error('اكتب اسم الزبون');
  const amount = num(f.amount, 'المبلغ', { min: 0.01 });
  return addDoc(collection(db, 'debts'), { name, phone: text(f.phone), type: f.type === 'pay' ? 'pay' : 'debt', sale: f.sale || null, amount, note: text(f.note), date: new Date().toISOString() });
}
export const removeDebt = id => deleteDoc(doc(db, 'debts', id));

// فواتير فترة معينة (بتتقرا مرة واحدة مش لحظي)
export async function salesBetween(fromIso, toIso) {
  const snap = await getDocs(query(collection(db, 'sales'), where('date', '>=', fromIso), where('date', '<', toIso), orderBy('date', 'desc')));
  return snap.docs.map(d => ({ ...d.data(), id: d.id }));
}

export async function purchasesBetween(fromIso, toIso) {
  const snap = await getDocs(query(collection(db, 'purchases'), where('date', '>=', fromIso), where('date', '<', toIso), orderBy('date', 'desc')));
  return snap.docs.map(d => d.data());
}
// تقرير الشهر بيتحفظ لوحده (id = السنة-الشهر) ومبيتمسحش
export const saveReport = r => setDoc(doc(db, 'reports', r.month), r);

// الورديات
export function openShift(f) {
  const by = text(f.by);
  if (!by) throw new Error('اكتب اسم اللي فاتح الوردية');
  const openingCash = num(f.cash, 'فلوس الدرج', { min: 0 });
  const id = String(Date.now());
  return setDoc(doc(db, 'shifts', id), { id, status: 'open', by, openedAt: new Date().toISOString(), openingCash });
}
export const closeShift = (id, rec) => updateDoc(doc(db, 'shifts', id), { ...rec, status: 'closed', closedAt: new Date().toISOString() });
// المصاريف
export function addExpense(f) {
  const amount = num(f.amount, 'المبلغ', { min: 0.01 });
  return addDoc(collection(db, 'expenses'), { cat: text(f.cat) || 'أخرى', amount, note: text(f.note), date: new Date().toISOString() });
}
export const removeExpense = id => deleteDoc(doc(db, 'expenses', id));
export async function expensesBetween(fromIso, toIso) {
  const snap = await getDocs(query(collection(db, 'expenses'), where('date', '>=', fromIso), where('date', '<', toIso), orderBy('date', 'desc')));
  return snap.docs.map(d => d.data());
}
