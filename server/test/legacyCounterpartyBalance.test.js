import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let testDir;

before(() => {
  testDir = mkdtempSync(join(tmpdir(), 'legacy-cp-balance-test-'));
  process.env.DATA_DIR = testDir;
  process.env.DISABLE_DEMO_SEED = 'true';
  process.env.NODE_ENV = 'test';
  process.env.TELEGRAM_ENABLED = 'false';
});

after(() => {
  if (testDir) rmSync(testDir, { recursive: true, force: true });
});

test('legacy counterparty balance is read-only and moves into an opening-balance document unchanged', async () => {
  const { default: db, initDb } = await import('../db.js');
  const { initPermissions } = await import('../permissions.js');
  const { seedDefaultUsers } = await import('../auth.js');
  const svc = await import('../services.js');
  const { createCounterparty, updateCounterparty } = await import('../services/counterparties.js');
  const { getDefaultDepartmentId } = await import('../departments.js');
  const { getCounterpartyDebtAsOf } = await import('../services/reports.js');
  const { getReconciliationAct } = await import('../services/reconciliation.js');
  const {
    listLegacyCounterpartyBalances,
    transferLegacyCounterpartyBalances,
  } = await import('../services/openingBalanceDocuments.js');

  await initDb();
  initPermissions(db);
  seedDefaultUsers();

  // Нельзя задать сальдо при создании и изменить при правке
  assert.throws(
    () => createCounterparty({ name: 'X', type: 'supplier', opening_balance: 100 }, 'main'),
    /больше не редактируется/,
  );
  const supplier = createCounterparty({ name: 'Поставщик старое сальдо', type: 'supplier' }, 'main');
  assert.equal(Number(supplier.opening_balance), 0);
  assert.throws(
    () => updateCounterparty(supplier.id, { name: supplier.name, type: 'supplier', opening_balance: 5 }, 'main'),
    /больше не редактируется/,
  );
  // То же значение / без поля — можно
  updateCounterparty(supplier.id, { name: 'Поставщик старое сальдо', type: 'supplier', opening_balance: 0 }, 'main');
  updateCounterparty(supplier.id, { name: 'Поставщик старое сальдо', type: 'supplier' }, 'main');

  // Имитируем старые данные: поле заполнено напрямую
  db.run('UPDATE counterparties SET opening_balance = 250000 WHERE id = ?', [supplier.id]);
  const deptId = getDefaultDepartmentId('main');
  const product = svc.createProduct({ name: 'Товар старое', sku: 'LG-1', unit: 'шт', price: 100, branch_id: 'main', supplier_ids: [supplier.id] });
  svc.createDocument({
    type: 'prihod',
    date: '2026-03-10',
    counterparty_id: supplier.id,
    to_department_id: deptId,
    items: [{ product_id: product.id, quantity: 2, price: 50000 }],
    status: 'confirmed',
  }, 'test-user', 'main');

  const before = getCounterpartyDebtAsOf('main', supplier.id, '2026-12-31').balance;
  assert.equal(before, 350000);
  const recon = () => getReconciliationAct('main', { counterparty_id: supplier.id, date_from: '2026-03-10', date_to: '2026-12-31' });
  const reconBefore = recon();

  assert.equal(listLegacyCounterpartyBalances('main').length, 1);
  const { document, transferred } = transferLegacyCounterpartyBalances('main', 'admin');
  assert.equal(transferred, 1);
  assert.equal(document.status, 'confirmed');
  assert.equal(document.date, '2026-03-09');
  assert.equal(listLegacyCounterpartyBalances('main').length, 0);

  assert.equal(getCounterpartyDebtAsOf('main', supplier.id, '2026-12-31').balance, before);
  const reconAfter = recon();
  assert.equal(reconAfter.opening, reconBefore.opening);
  assert.equal(reconAfter.opening, 250000);
  assert.equal(reconAfter.rows.length, reconBefore.rows.length);

  assert.throws(() => transferLegacyCounterpartyBalances('main', 'admin'), /Нет контрагентов/);
});
