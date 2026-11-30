import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import * as XLSX from 'xlsx';

let testDir;

before(() => {
  testDir = mkdtempSync(join(tmpdir(), 'warehouse-inv-month-'));
  process.env.DATA_DIR = testDir;
  process.env.DISABLE_DEMO_SEED = 'true';
  process.env.NODE_ENV = 'test';
  process.env.TELEGRAM_ENABLED = 'false';
});

after(() => {
  if (testDir) rmSync(testDir, { recursive: true, force: true });
});

test('inventory month: start all departments, count from phone, summary, xlsx, confirm all, prev month', async () => {
  const { default: db, initDb } = await import('../db.js');
  const { initPermissions } = await import('../permissions.js');
  const { seedDefaultUsers } = await import('../auth.js');
  const svc = await import('../services.js');
  const { getDefaultDepartmentId, createDepartment } = await import('../departments.js');
  const { getDepartmentStockWithCost } = await import('../inventoryCost.js');
  const { setPeriodLock } = await import('../periodLock.js');
  const month = await import('../services/inventoryMonth.js');

  await initDb();
  initPermissions(db);
  seedDefaultUsers();

  const deptA = getDefaultDepartmentId('main');
  const deptB = createDepartment({ branch_id: 'main', name: 'Бар пересчёт' }).id;
  const deptEmpty = createDepartment({ branch_id: 'main', name: 'Пустой пересчёт' }).id;

  const meat = svc.createProduct({ name: 'Мясо пересчёт', sku: 'PM-1', unit: 'кг', price: 1500, branch_id: 'main' });
  const oil = svc.createProduct({ name: 'Масло пересчёт', sku: 'PM-2', unit: 'л', price: 3000, branch_id: 'main' });

  svc.createDocument({
    type: 'prihod', date: '2026-10-05', to_department_id: deptA, status: 'confirmed',
    items: [
      { product_id: meat.id, quantity: 10, price: 1000 },
      { product_id: oil.id, quantity: 5, price: 2000 },
    ],
  }, 'test-user', 'main');
  svc.createDocument({
    type: 'prihod', date: '2026-10-05', to_department_id: deptB, status: 'confirmed',
    items: [{ product_id: meat.id, quantity: 4, price: 1000 }],
  }, 'test-user', 'main');

  const started = month.startMonthCount('main', { date: '2026-10-31' }, 'test-user');
  const byDept = new Map(started.results.map((r) => [r.department_id, r]));
  assert.equal(byDept.get(deptA).status, 'created');
  assert.equal(byDept.get(deptB).status, 'created');
  assert.equal(byDept.get(deptEmpty).status, 'empty');

  // повторный старт не создаёт дублей
  const again = month.startMonthCount('main', { date: '2026-10-31' }, 'test-user');
  assert.equal(again.results.find((r) => r.department_id === deptA).status, 'exists');

  let summary = month.getMonthCountSummary('main', '2026-10-31');
  assert.equal(summary.totals.departments, 2);
  assert.equal(summary.totals.lines, 3);
  assert.equal(summary.totals.counted_lines, 0);
  assert.equal(summary.totals.net, 0, 'факт = учёт при старте');
  assert.equal(summary.totals.fact_amount, 10000 + 10000 + 4000);

  const docA = byDept.get(deptA).document_id;
  const docB = byDept.get(deptB).document_id;
  const draft = svc.getDocument(docA, 'main');
  assert.equal(draft.status, 'draft');
  assert.equal(draft.inventory_coverage, 'partial');

  // ввод факта с телефона: недостача мяса 2 кг
  const line = month.saveCountLine('main', { document_id: docA, product_id: meat.id, quantity: 8 });
  assert.equal(line.counted, 1);
  assert.equal(line.diff, -2);
  assert.equal(line.diff_amount, -2000);
  month.saveCountLine('main', { document_id: docA, product_id: oil.id, quantity: 5 });

  // товар без остатка в отделе найден на полке: добавляется строкой, себестоимость филиала
  const found = month.saveCountLine('main', { document_id: docB, product_id: oil.id, quantity: 1 });
  assert.equal(found.book_qty, 0);
  assert.equal(found.diff, 1);
  assert.equal(found.diff_amount, 2000);

  const sheet = month.getCountSheet('main', docA);
  assert.equal(sheet.totals.counted_lines, 2);
  assert.equal(sheet.totals.shortage, 2000);
  assert.equal(sheet.document.department_id, deptA);

  // правка через обычную карточку не сбрасывает отметку «посчитано»
  const full = svc.getDocument(docA, 'main');
  svc.updateDocument(docA, {
    items: full.items.map((i) => ({ ...i })),
  }, 'test-user', 'main');
  assert.equal(month.getCountSheet('main', docA).totals.counted_lines, 2);

  summary = month.getMonthCountSummary('main', '2026-10-31');
  assert.equal(summary.totals.shortage, 2000);
  assert.equal(summary.totals.surplus, 2000);
  assert.equal(summary.totals.counted_lines, 3);
  assert.equal(summary.rows.length, 4);

  const { buffer, filename } = month.exportMonthCountXlsx('main', '2026-10-31');
  assert.equal(filename, 'pereschet-2026-10-31.xlsx');
  const wb = XLSX.read(buffer, { type: 'buffer' });
  assert.deepEqual(wb.SheetNames, ['Сводка', 'Отделы']);
  const aoa = XLSX.utils.sheet_to_json(wb.Sheets['Сводка'], { header: 1 });
  assert.ok(aoa.some((r) => r[2] === 'Мясо пересчёт' && r[6] === -2));

  // закрытый период: проведение отдела не проходит, ошибка собирается
  setPeriodLock('main', '2026-10-31');
  const locked = month.confirmMonthCount('main', { date: '2026-10-31' }, 'test-user');
  assert.ok(locked.results.every((r) => !r.ok && /закрыт/.test(r.error)));
  setPeriodLock('main', null);

  const confirmed = month.confirmMonthCount('main', { date: '2026-10-31' }, 'test-user');
  assert.equal(confirmed.results.length, 2);
  assert.ok(confirmed.results.every((r) => r.ok));
  assert.equal(getDepartmentStockWithCost(deptA, meat.id).stock, 8);
  assert.equal(getDepartmentStockWithCost(deptB, oil.id).stock, 1);
  assert.equal(getDepartmentStockWithCost(deptB, meat.id).stock, 4);

  assert.throws(
    () => month.saveCountLine('main', { document_id: docA, product_id: meat.id, quantity: 1 }),
    /проведён/,
  );

  // следующий месяц: сравнение с прошлым пересчётом
  month.startMonthCount('main', { date: '2026-11-30' }, 'test-user');
  const next = month.getMonthCountSummary('main', '2026-11-30');
  const nextA = next.departments.find((d) => d.department_id === deptA);
  assert.equal(nextA.prev.date, '2026-10-31');
  assert.equal(nextA.prev.shortage, 2000);
  const meatRow = next.rows.find((r) => r.department_id === deptA && r.product_id === meat.id);
  assert.equal(meatRow.book_qty, 8);
  assert.equal(meatRow.prev_diff, -2);

  // чужой филиал не видит документ
  assert.throws(() => month.getCountSheet('other-branch', docA), /не найден/);
});
