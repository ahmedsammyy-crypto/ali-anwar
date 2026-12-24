// عمليات المشتريات والمرتجعات وتعديل المخزن.
// كل عملية transaction: يا تتسجل كلها يا متتسجلش، فالمخزن والحساب عمرهم ما يتلخبطوا.
import { getApp } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js';
import { getFirestore, collection, doc, runTransaction, updateDoc } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js';

const db = () => getFirestore(getApp());
const money = n => Math.round(n * 100) / 100;
const text = (v, max = 80) => String(v ?? '').trim().slice(0, max);
const fmt = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' ج';
function num(v, label, { min = 0, int = false } = {}) {
  const n = Number(v);
  if (v === '' || v === null || v === undefined || !Number.isFinite(n) || n < min || n > 1e9 || (int && !Number.isInteger(n))) throw new Error('قيمة غلط: ' + label);
  return int ? n : money(n);
}
// سطر جديد في حساب الموردين جوه نفس الـ transaction
const ledgerRow = (d, t, row) => t.set(doc(collection(d, 'supplierLedger')), { date: new Date().toISOString(), note: '', ...row });
// فرق على حساب المورد: موجب = عليك زيادة، سالب = بقى عليك أقل
function adjustLedger(d, t, supplier, adj, note) {
  if (!adj) return;
  if (!supplier) throw new Error('اكتب اسم المورد عشان يتعدل حسابه');
  ledgerRow(d, t, adj > 0 ? { supplier, amount: adj, type: 'debt', note } : { supplier, amount: -adj, type: 'credit', settle: 'credit', note });
}

// شرا جديد (لصنف موجود أو صنف جديد) + الباقي على المورد
export function buy(f) {
  const d = db();
  const qty = num(f.qty, 'الكمية', { min: 1, int: true }), cost = num(f.cost, 'سعر الشرا');
  const total = money(qty * cost);
  const paid = f.paid === '' || f.paid == null ? total : num(f.paid, 'المدفوع');
  if (paid > total) throw new Error('اللي دفعته أكبر من الإجمالي');
  const owed = money(total - paid), supplier = text(f.supplier);
  if (owed > 0 && !supplier) throw new Error('اكتب اسم المورد عشان الباقي يتسجل عليك');
  const np = f.newProduct ? {
    name: text(f.newProduct.name), car: text(f.newProduct.car), category: text(f.newProduct.category, 30) || 'متنوع',
    price: num(f.newProduct.price, 'سعر البيع', { min: 0.01 }),
  } : null;
  if (np && !np.name) throw new Error('اكتب اسم الصنف الجديد');
  if (!np && !f.id) throw new Error('اختار الصنف');
  return runTransaction(d, async t => {
    const cRef = doc(d, 'meta', 'counters');
    const c = (await t.get(cRef)).data() || {};
    let pRef, p = null;
    if (!np) {
      pRef = doc(d, 'products', f.id);
      const s = await t.get(pRef);
      if (!s.exists()) throw new Error('الصنف مش موجود');
      p = s.data();
    }
    const no = c.purchase || 1, now = new Date().toISOString();
    let name;
    if (np) {
      name = np.name; pRef = doc(collection(d, 'products'));
      t.set(pRef, { name, car: np.car, category: np.category, cost, price: np.price, min: 3, qty, addedAt: now, lastStockAt: now });
    } else {
      name = p.name;
      t.update(pRef, { lastStockAt: now, qty: p.qty + qty, cost: money((p.cost * p.qty + cost * qty) / (p.qty + qty)) });
    }
    t.set(doc(d, 'purchases', String(no)), { no, date: now, supplier, name, productId: pRef.id, qty, cost, total, paid });
    if (owed > 0) ledgerRow(d, t, { supplier, amount: owed, type: 'debt', purchase: no, note: `شرا رقم ${no}: ${qty} × ${name} | الإجمالي ${fmt(total)}، دفعت ${fmt(paid)}` });
    t.set(cRef, { ...c, purchase: no + 1 });
    return { no, owed };
  });
}

// تعديل شرا قديم: الكمية والسعر والمورد، والمخزن بيتظبط بالفرق
export function editPurchase(f) {
  const d = db(), no = Number(f.no);
  const qty = num(f.qty, 'الكمية', { min: 1, int: true }), cost = num(f.cost, 'سعر الشرا'), supplier = text(f.supplier);
  const adj = money(Number(f.adjust) || 0);
  return runTransaction(d, async t => {
    const pr = doc(d, 'purchases', String(no)), ps = await t.get(pr);
    if (!ps.exists()) throw new Error('الشرا ده مش موجود');
    const old = ps.data(), pid = f.productId || old.productId;
    let pRef = null, snap = null;
    if (pid) { pRef = doc(d, 'products', pid); snap = await t.get(pRef); }
    const total = money(qty * cost), dq = qty - old.qty, dtot = money(total - old.total);
    if (snap && snap.exists()) {
      const p = snap.data(), nq = p.qty + dq;
      if (nq < 0) throw new Error(`مينفعش، اتباع من الصنف ده. المتاح ${p.qty} وإنت بتقلل ${-dq}`);
      const value = Math.max(0, p.cost * p.qty + dtot);
      t.update(pRef, { qty: nq, cost: nq > 0 ? money(value / nq) : p.cost });
    } else if (dq !== 0 || dtot !== 0) throw new Error('الصنف اتمسح من المخزن، مينفعش تعدل الكمية أو السعر');
    t.update(pr, { qty, cost, total, supplier, productId: pid || null, editedAt: new Date().toISOString() });
    adjustLedger(d, t, supplier, adj, `تعديل شرا رقم ${no}`);
  });
}

// مسح شرا: الكمية بتتشال من المخزن
export function deletePurchase(f) {
  const d = db(), no = Number(f.no), adj = money(Number(f.adjust) || 0);
  return runTransaction(d, async t => {
    const pr = doc(d, 'purchases', String(no)), ps = await t.get(pr);
    if (!ps.exists()) throw new Error('الشرا ده مش موجود');
    const old = ps.data(), pid = f.productId || old.productId;
    let pRef = null, snap = null;
    if (pid) { pRef = doc(d, 'products', pid); snap = await t.get(pRef); }
    if (snap && snap.exists()) {
      const p = snap.data();
      if (p.qty < old.qty) throw new Error(`مينفعش تمسحه، اتباع من الصنف. المتاح ${p.qty} وكمية الشرا ${old.qty}`);
      const nq = p.qty - old.qty, value = Math.max(0, p.cost * p.qty - old.total);
      t.update(pRef, { qty: nq, cost: nq > 0 ? money(value / nq) : p.cost });
    }
    t.delete(pr);
    adjustLedger(d, t, text(old.supplier), adj, `مسح شرا رقم ${no}`);
  });
}

// مرتجع للتاجر: القطع بتطلع من المخزن، والفلوس يا بتتخصم من حسابك عنده يا بترجعلك كاش
export function returnToSupplier(f) {
  const d = db();
  const qty = num(f.qty, 'الكمية', { min: 1, int: true }), amount = num(f.amount, 'قيمة المرتجع', { min: 0.01 });
  const supplier = text(f.supplier), settle = f.settle === 'cash' ? 'cash' : 'credit';
  if (!supplier) throw new Error('اكتب اسم المورد');
  return runTransaction(d, async t => {
    const pRef = doc(d, 'products', f.id), s = await t.get(pRef);
    if (!s.exists()) throw new Error('الصنف مش موجود');
    const p = s.data();
    if (qty > p.qty) throw new Error(`المتاح من "${p.name}" ${p.qty} بس`);
    t.update(pRef, { qty: p.qty - qty });
    ledgerRow(d, t, { supplier, amount, type: 'credit', settle, productId: f.id, name: p.name, qty, note: text(f.note, 120) || `مرتجع ${qty} × ${p.name}` });
  });
}

// تعديل صنف في المخزن. الكمية بتتعدل بالفرق، فلو حصل بيع وإنت بتعدل مفيش حاجة بتضيع
export function editProduct(f) {
  const d = db();
  const name = text(f.name);
  if (!name) throw new Error('اكتب اسم الصنف');
  const fields = { name, car: text(f.car), category: text(f.category, 30) || 'متنوع', cost: num(f.cost, 'سعر الشرا'), price: num(f.price, 'سعر البيع'), min: num(f.min, 'حد التنبيه', { int: true }) };
  const delta = num(f.qty, 'الكمية', { int: true }) - num(f.oldQty, 'الكمية القديمة', { int: true });
  return runTransaction(d, async t => {
    const pRef = doc(d, 'products', f.id), s = await t.get(pRef);
    if (!s.exists()) throw new Error('الصنف مش موجود');
    const nq = s.data().qty + delta;
    if (nq < 0) throw new Error('الكمية مينفعش تبقى أقل من صفر');
    t.update(pRef, { ...fields, qty: nq, ...(delta > 0 ? { lastStockAt: new Date().toISOString() } : {}) });
  });
}

// تعديل عملية أجل زبون (المبلغ والملاحظة)
export function updateDebt(f) {
  return updateDoc(doc(db(), 'debts', f.id), { amount: num(f.amount, 'المبلغ', { min: 0.01 }), note: text(f.note, 200) });
}
