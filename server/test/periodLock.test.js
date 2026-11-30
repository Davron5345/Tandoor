import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let testDir;

before(() => {
  testDir = mkdtempSync(join(tmpdir(), 'period-lock-test-'));
  process.env.DATA_DIR = testDir;
  process.env.DISABLE_DEMO_SEED = 'true';
  process.env.NODE_ENV = 'test';
  process.env.TELEGRAM_ENABLED = 'false';
});

after(() => {
  if (testDir) rmSync(testDir, { recursive: true, force: true });
});

test('debt correction on a chosen date goes to P&L; closed period blocks changes', async () => {
  const { default: db, initDb } = await import('../db.js');
  const { initPermissions } = await import('../permissions.js');
  const { seedDefaultUsers } = await import('../auth.js');
  const svc = await import('../services.js');
  const { createCounterparty } = await import('../services/counterparties.js');
  const { getDefaultDepartmentId } = await import('../departments.js');
  const { getPnLReport, getCounterpartyDebtAsOf } = await import('../services/reports.js');
  const {
    createOpeningBalanceDocument,
    confirmOpeningBalanceDocument,
    cancelOpeningBalanceDocument,
  } = await import('../services/openingBalanceDocuments.js');
  const { setPeriodLock, getPeriodLock } = await import('../periodLock.js');

  await initDb();
  initPermissions(db);
  seedDefaultUsers();

  const supplier = createCounterparty({ name: 'Поставщик сверка', type: 'supplier' }, 'main');
  const deptId = getDefaultDepartmentId('main');
  const product = svc.createProduct({ name: 'Товар сверка', sku: 'PL-1', unit: 'шт', price: 100, branch_id: 'main', supplier_ids: [supplier.id] });

  svc.createDocument({
    type: 'prihod',
    date: '2026-05-05',
    counterparty_id: supplier.id,
    to_department_id: deptId,
    items: [{ product_id: product.id, quantity: 10, price: 50000 }],
    status: 'confirmed',
  }, 'test-user', 'main');
  assert.equal(getCounterpartyDebtAsOf('main', supplier.id, '2026-05-31').balance, 500000);

  // Сверка на 31.05: реальный долг 300 000 → разница −200 000 в P&L как доход
  const correction = createOpeningBalanceDocument({
    date: '2026-05-31',
    pnl_correction: true,
    lines: [{ line_type: 'creditor', counterparty_id: supplier.id, balance_mode: 'set', target_amount: 300000 }],
  }, 'admin', 'main', { role: 'admin' });
  assert.equal(correction.pnl_correction, true);
  confirmOpeningBalanceDocument(correction.id, 'admin', 'main');
  assert.equal(getCounterpartyDebtAsOf('main', supplier.id, '2026-05-31').balance, 300000);

  const pnl = getPnLReport('main', '2026-05-01', '2026-05-31');
  const income = pnl.other_income.items.find((i) => i.source === 'debt_adjustment');
  assert.ok(income);
  assert.equal(income.amount, 200000);
  assert.equal(income.name, 'Корректировка расчётов с поставщиками');

  // Без галочки P&L не меняется
  const plain = createOpeningBalanceDocument({
    date: '2026-05-31',
    lines: [{ line_type: 'creditor', counterparty_id: supplier.id, balance_mode: 'set', target_amount: 350000 }],
  }, 'admin', 'main', { role: 'admin' });
  confirmOpeningBalanceDocument(plain.id, 'admin', 'main');
  const pnl2 = getPnLReport('main', '2026-05-01', '2026-05-31');
  assert.equal(pnl2.net_profit, pnl.net_profit);

  // Закрываем период по 31.05
  setPeriodLock('main', '2026-05-31');
  assert.equal(getPeriodLock('main'), '2026-05-31');

  assert.throws(
    () => svc.createPayment({ type: 'supplier_payment', amount: 1000, date: '2026-05-20', counterparty_id: supplier.id }, 'admin', 'main', 'admin'),
    /закрыт/,
  );
  assert.throws(() => cancelOpeningBalanceDocument(correction.id, 'admin', 'main', { role: 'admin' }), /закрыт/);
  const oldDraft = svc.createDocument({
    type: 'prihod',
    date: '2026-05-10',
    counterparty_id: supplier.id,
    to_department_id: deptId,
    items: [{ product_id: product.id, quantity: 1, price: 1000 }],
    status: 'draft',
  }, 'test-user', 'main');
  assert.throws(() => svc.confirmDocument(oldDraft.id, 'admin'), /закрыт/);

  // После даты закрытия всё работает
  const pay = svc.createPayment({ type: 'supplier_payment', amount: 1000, date: '2026-06-01', counterparty_id: supplier.id }, 'admin', 'main', 'admin');
  assert.ok(pay.id);
  assert.throws(() => svc.updatePayment(pay.id, { date: '2026-05-30' }, 'main', 'admin'), /закрыт/);

  // Админ снимает закрытие — снова можно
  setPeriodLock('main', null);
  svc.confirmDocument(oldDraft.id, 'admin');
});
