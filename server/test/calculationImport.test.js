import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import * as XLSX from 'xlsx';

let testDir;

before(() => {
  testDir = mkdtempSync(join(tmpdir(), 'calc-import-test-'));
  process.env.DATA_DIR = testDir;
  process.env.DISABLE_DEMO_SEED = 'true';
  process.env.NODE_ENV = 'test';
  process.env.TELEGRAM_ENABLED = 'false';
});

after(() => {
  if (testDir) rmSync(testDir, { recursive: true, force: true });
});

function workbookBuffer(rows) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Калькуляции');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

test('Excel import creates calculations, pending lines block sale until mapped', async () => {
  const { initDb } = await import('../db.js');
  const { initPermissions } = await import('../permissions.js');
  const { seedDefaultUsers } = await import('../auth.js');
  const svc = await import('../services.js');
  const db = (await import('../db.js')).default;
  const { getDefaultDepartmentId } = await import('../departments.js');
  const calculations = await import('../calculations.js');
  const { parseCalculationWorkbook, importCalculations } = await import('../calculationImport.js');

  await initDb();
  initPermissions(db);
  seedDefaultUsers();
  const deptId = getDefaultDepartmentId('main');

  const rice = svc.createProduct({ name: 'Гуруч', unit: 'кг', price: 0, product_kind: 'raw', branch_id: 'main' });
  const carrot = svc.createProduct({ name: 'Sabzi', unit: 'кг', price: 0, product_kind: 'raw', branch_id: 'main' });
  svc.createProduct({ name: 'Темпурная мука', unit: 'кг', price: 0, product_kind: 'raw', branch_id: 'main' });

  svc.createDocument({
    type: 'prihod',
    date: '2026-08-01',
    to_department_id: deptId,
    items: [
      { product_id: rice.id, quantity: 10, price: 20000 },
      { product_id: carrot.id, quantity: 10, price: 5000 },
    ],
    status: 'confirmed',
  }, 'test-user', 'main');

  const calcs = parseCalculationWorkbook(workbookBuffer([
    ['Калькуляция', 'Назначение', 'Выход', 'Ед. выхода', 'Ингредиент', 'Кол-во', 'Ед.', 'Комментарий'],
    ['Ош', 'Блюдо', 1, 'порц', 'Гуруч', 0.15, 'кг', 'Норма на 1 порцию'],
    ['', '', '', '', 'Сабзи', 0.2, 'кг', ''],
    ['', '', '', '', 'Зарчава', '0,002', 'кг', ''],
    ['Кляр (п/ф)', 'Полуфабрикат', 1, 'кг', 'Темпурная мука', 0.4, 'кг', ''],
    ['Хрустящий баклажан', 'Блюдо', 1, 'порц', 'Кляр', 0.1, 'кг', ''],
  ]));
  assert.equal(calcs.length, 3);

  const result = importCalculations(calcs, 'main', { canCreateProducts: true });
  assert.equal(result.skipped.length, 0, JSON.stringify(result.skipped));
  assert.equal(result.created.length, 3);

  const osh = result.created.find((c) => c.name === 'Ош');
  assert.equal(osh.mapped, 2, 'Гуруч и Sabzi (латиница) сопоставлены по названию');
  assert.equal(osh.pending, 1);

  const eggplant = calculations.getCalculation(result.created.find((c) => c.name === 'Хрустящий баклажан').id, 'main');
  assert.equal(eggplant.pending_count, 0, 'Кляр из того же файла привязан к полуфабрикату');
  const klyar = db.queryOne("SELECT product_kind FROM products WHERE name = 'Кляр'");
  assert.equal(klyar.product_kind, 'semi_finished');

  const oshCalc = calculations.getCalculation(osh.id, 'main');
  assert.equal(oshCalc.pending_lines[0].raw_name, 'Зарчава');
  const dish = db.queryOne("SELECT id, product_kind FROM products WHERE name = 'Ош'");
  assert.equal(dish.product_kind, 'dish');

  assert.throws(() => svc.createDocument({
    type: 'dish_sale',
    date: '2026-08-10',
    from_department_id: deptId,
    items: [{ product_id: dish.id, quantity: 10, price: 30000 }],
    status: 'confirmed',
  }, 'test-user', 'main'), /не сопоставлены ингредиенты: «Зарчава»/);

  // Повторный импорт не дублирует калькуляции.
  const again = importCalculations(calcs, 'main', { canCreateProducts: true });
  assert.equal(again.created.length, 0);
  assert.equal(again.skipped.length, 3);

  // «Воду» убрали из несопоставленных — калькуляция готова к продаже.
  calculations.updateCalculation(osh.id, {
    kind: 'recipe',
    sources: oshCalc.sources.map((s) => ({ product_id: s.product_id, variant_id: s.variant_id, quantity: s.quantity })),
    pending_lines: [],
    items: oshCalc.items.map((i) => ({ product_id: i.product_id, quantity: i.quantity })),
  }, 'main');

  svc.createDocument({
    type: 'dish_sale',
    date: '2026-08-10',
    from_department_id: deptId,
    items: [{ product_id: dish.id, quantity: 10, price: 30000 }],
    status: 'confirmed',
  }, 'test-user', 'main');

  const riceStock = db.queryOne(
    'SELECT stock FROM product_department_stock WHERE department_id = ? AND product_id = ?',
    [deptId, rice.id],
  );
  assert.equal(Math.round(riceStock.stock * 1000) / 1000, 8.5);
});
