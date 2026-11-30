import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let testDir;

before(() => {
  testDir = mkdtempSync(join(tmpdir(), 'supplier-debt-by-firm-'));
  process.env.DATA_DIR = testDir;
  process.env.DISABLE_DEMO_SEED = 'true';
  process.env.NODE_ENV = 'test';
  process.env.TELEGRAM_ENABLED = 'false';
});

after(() => {
  if (testDir) rmSync(testDir, { recursive: true, force: true });
});

test('supplier debt report splits each supplier by firm and sums to the supplier total', async () => {
  const { default: db, initDb } = await import('../db.js');
  const { initPermissions } = await import('../permissions.js');
  const { seedDefaultUsers } = await import('../auth.js');
  const {
    createCounterparty,
    createCounterpartyFirm,
    createCounterpartyContract,
  } = await import('../services/counterparties.js');
  const { getSupplierDebtMovementReport } = await import('../services/reports.js');
  const { createOpeningBalanceDocument, confirmOpeningBalanceDocument } = await import('../services/openingBalanceDocuments.js');
  const { getDefaultDepartmentId } = await import('../departments.js');
  const svc = await import('../services.js');

  await initDb();
  initPermissions(db);
  seedDefaultUsers();

  const supplier = createCounterparty({ name: 'Мурод', type: 'supplier' }, 'main');
  const firmA = createCounterpartyFirm(supplier.id, { name: 'ООО Альфа', inn: '300000001' }, 'main');
  const firmB = createCounterpartyFirm(supplier.id, { name: 'ООО Бета', inn: '300000002' }, 'main');
  const contractA = createCounterpartyContract(supplier.id, { number: 'A-1', firm_id: firmA.id }, 'main');
  const deptId = getDefaultDepartmentId('main');
  const product = svc.createProduct({
    name: 'Мука', sku: 'FIRM-1', unit: 'шт', price: 100, branch_id: 'main', supplier_ids: [supplier.id],
  });
  const prihod = (date, amount, contractId) => svc.createDocument({
    type: 'prihod',
    date,
    counterparty_id: supplier.id,
    contract_id: contractId,
    to_department_id: deptId,
    items: [{ product_id: product.id, quantity: 1, price: amount }],
    status: 'confirmed',
  }, 'test-user', 'main');

  // Начальное сальдо — без фирмы
  const ob = createOpeningBalanceDocument({
    date: '2026-01-01',
    lines: [{ line_type: 'creditor', counterparty_id: supplier.id, amount: 50_000 }],
  }, 'test-user', 'main');
  confirmOpeningBalanceDocument(ob.id, 'test-user', 'main');

  // До периода: приход по договору фирмы А 100 000, оплата фирмой А 40 000
  const early = prihod('2026-02-01', 100_000, contractA.id);
  svc.createPayment({ type: 'supplier_payment', date: '2026-02-05', counterparty_id: supplier.id, firm_id: firmA.id, amount: 40_000 }, 'test-user', 'main');

  // В периоде: приход по договору А 30 000 (оплата привязана к документу — фирма из документа),
  // оплата фирмой Б 20 000 без документа, приход без договора 10 000
  const docA = prihod('2026-03-10', 30_000, contractA.id);
  svc.createPayment({ type: 'supplier_payment', date: '2026-03-11', document_id: docA.id, amount: 30_000 }, 'test-user', 'main');
  svc.createPayment({ type: 'supplier_payment', date: '2026-03-12', counterparty_id: supplier.id, firm_id: firmB.id, amount: 20_000 }, 'test-user', 'main');
  prihod('2026-03-15', 10_000, null);
  assert.ok(early.id);

  const plain = getSupplierDebtMovementReport('main', '2026-03-01', '2026-03-31', [supplier.id]);
  assert.equal(plain.rows.length, 1);
  assert.equal(plain.rows[0].firms, undefined, 'без галочки разбивки нет');

  const report = getSupplierDebtMovementReport('main', '2026-03-01', '2026-03-31', [supplier.id], true, { byFirm: true });
  const row = report.rows[0];
  // 50 000 + 100 000 − 40 000 = 110 000; + 40 000 приход − 50 000 оплата = 100 000
  assert.equal(row.opening_debt, 110_000);
  assert.equal(row.prihod, 40_000);
  assert.equal(row.payment, 50_000);
  assert.equal(row.closing_debt, 100_000);

  const byName = Object.fromEntries(row.firms.map((f) => [f.name, f]));
  assert.deepEqual(Object.keys(byName).sort(), ['Без фирмы', 'ООО Альфа', 'ООО Бета'].sort());
  assert.equal(byName['ООО Альфа'].opening_debt, 60_000);
  assert.equal(byName['ООО Альфа'].prihod, 30_000);
  assert.equal(byName['ООО Альфа'].payment, 30_000);
  assert.equal(byName['ООО Альфа'].closing_debt, 60_000);
  assert.equal(byName['ООО Альфа'].inn, '300000001');
  assert.equal(byName['ООО Бета'].opening_debt, 0);
  assert.equal(byName['ООО Бета'].payment, 20_000);
  assert.equal(byName['ООО Бета'].closing_debt, -20_000);
  assert.equal(byName['Без фирмы'].id, null);
  assert.equal(byName['Без фирмы'].opening_debt, 50_000);
  assert.equal(byName['Без фирмы'].prihod, 10_000);
  assert.equal(byName['Без фирмы'].closing_debt, 60_000);

  for (const key of ['opening_debt', 'prihod', 'payment', 'saldo_adjust', 'closing_debt']) {
    const sum = row.firms.reduce((s, f) => s + f[key], 0);
    assert.ok(Math.abs(sum - (row[key] || 0)) < 0.01, `сумма фирм = итог (${key})`);
  }

  // Поставщик без фирм — пустая разбивка
  const lone = createCounterparty({ name: 'Без юрлиц', type: 'supplier' }, 'main');
  svc.createPayment({ type: 'supplier_payment', date: '2026-03-20', counterparty_id: lone.id, amount: 1_000 }, 'test-user', 'main');
  const all = getSupplierDebtMovementReport('main', '2026-03-01', '2026-03-31', null, true, { byFirm: true });
  assert.deepEqual(all.rows.find((r) => r.id === lone.id).firms, []);
});
