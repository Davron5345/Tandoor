import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let testDir;

before(() => {
  testDir = mkdtempSync(join(tmpdir(), 'razdelka-cost-test-'));
  process.env.DATA_DIR = testDir;
  process.env.DISABLE_DEMO_SEED = 'true';
  process.env.NODE_ENV = 'test';
  process.env.TELEGRAM_ENABLED = 'false';
});

after(() => {
  if (testDir) rmSync(testDir, { recursive: true, force: true });
});

test('razdelka output cost = actual issued raw cost, split by sales value; no retail fallback', async () => {
  const { default: db, initDb } = await import('../db.js');
  const { initPermissions } = await import('../permissions.js');
  const { seedDefaultUsers } = await import('../auth.js');
  const svc = await import('../services.js');
  const { createCalculation } = await import('../calculations.js');
  const { createDepartment, getDefaultDepartmentId } = await import('../departments.js');
  const { getDepartmentAvgCost } = await import('../inventoryCost.js');
  const { enrichRazdelkaItemPrices } = await import('../services/documentRazdelka.js');

  await initDb();
  initPermissions(db);
  seedDefaultUsers();

  const rawDept = getDefaultDepartmentId('main');
  const shopDept = createDepartment({ branch_id: 'main', name: 'Цех разделки' }).id;

  const carcass = svc.createProduct({ name: 'Туша', sku: 'RZ-1', unit: 'кг', price: 999999, product_kind: 'raw', branch_id: 'main' });
  const fillet = svc.createProduct({ name: 'Вырезка', sku: 'RZ-2', unit: 'кг', price: 200000, product_kind: 'semi_finished', branch_id: 'main' });
  const bones = svc.createProduct({ name: 'Кости', sku: 'RZ-3', unit: 'кг', price: 20000, product_kind: 'semi_finished', branch_id: 'main' });
  const waste = svc.createProduct({ name: 'Отход', sku: 'RZ-4', unit: 'кг', price: 0, product_kind: 'semi_finished', branch_id: 'main' });

  const calc = createCalculation({
    name: 'Разделка туши',
    sources: [{ product_id: carcass.id, quantity: 1 }],
    items: [
      { product_id: fillet.id, quantity: 0.2 },
      { product_id: bones.id, quantity: 0.7 },
      { product_id: waste.id, quantity: 0.1, is_waste: true },
    ],
  }, 'main');

  const razdelkaPayload = (status) => ({
    type: 'razdelka',
    date: '2026-10-02',
    calculation_id: calc.id,
    from_department_id: rawDept,
    to_department_id: shopDept,
    input_items: [{
      product_id: carcass.id,
      quantity: 10,
      outputs: [
        { product_id: fillet.id, quantity: 2 },
        { product_id: bones.id, quantity: 7 },
        { product_id: waste.id, quantity: 1 },
      ],
    }],
    status,
  });

  svc.createDocument({
    type: 'prihod',
    date: '2026-10-01',
    to_department_id: rawDept,
    items: [{ product_id: carcass.id, quantity: 10, price: 50000 }],
    status: 'confirmed',
  }, 'test-user', 'main');

  // Черновик сохранён при avg 50 000; к проведению сырьё подорожало (avg → 60 000)
  const draft = svc.createDocument(razdelkaPayload('draft'), 'test-user', 'main');
  svc.createDocument({
    type: 'prihod',
    date: '2026-10-01',
    to_department_id: rawDept,
    items: [{ product_id: carcass.id, quantity: 10, price: 70000 }],
    status: 'confirmed',
  }, 'test-user', 'main');
  svc.confirmDocument(draft.id, 'test-user');

  // Списано 10 кг × 60 000 = 600 000 — вся сумма уходит в выход
  const doc = svc.getDocument(draft.id, 'main');
  assert.equal(Math.round(doc.total_amount), 600000);
  const out = (pid) => doc.items.find((i) => i.item_role === 'output' && i.product_id === pid);
  // По стоимости продаж: вырезка 2×200 000 = 400 000, кости 7×20 000 = 140 000 → 400/540 и 140/540
  const filletCost = (600000 * 400000) / 540000 / 2;
  const bonesCost = (600000 * 140000) / 540000 / 7;
  assert.ok(Math.abs(out(fillet.id).price - filletCost) < 0.01);
  assert.ok(Math.abs(out(bones.id).price - bonesCost) < 0.01);
  assert.ok(Math.abs(getDepartmentAvgCost(shopDept, fillet.id) - filletCost) < 0.01);
  const stockValue = 2 * getDepartmentAvgCost(shopDept, fillet.id) + 7 * getDepartmentAvgCost(shopDept, bones.id);
  assert.ok(Math.abs(stockValue - 600000) < 1);

  // Отмена возвращает всё по той же себестоимости
  svc.cancelDocument(draft.id, 'test-user');
  assert.equal(getDepartmentAvgCost(shopDept, fillet.id), 0);

  // Сырьё без себестоимости: розничная цена справочника (999 999) не подставляется
  const free = svc.createProduct({ name: 'Туша без цены', sku: 'RZ-5', unit: 'кг', price: 999999, product_kind: 'raw', branch_id: 'main' });
  const [priced] = enrichRazdelkaItemPrices([{ product_id: free.id, quantity: 1 }], rawDept);
  assert.equal(priced.price, 0);
});
