import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let testDir;

before(() => {
  testDir = mkdtempSync(join(tmpdir(), 'inter-branch-test-'));
  process.env.DATA_DIR = testDir;
  process.env.DISABLE_DEMO_SEED = 'true';
  process.env.NODE_ENV = 'test';
  process.env.TELEGRAM_ENABLED = 'false';
});

after(() => {
  if (testDir) rmSync(testDir, { recursive: true, force: true });
});

test('inter-branch transfer creates a receivable/payable at cost; settlement pays it off outside P&L', async () => {
  const { default: db, initDb } = await import('../db.js');
  const { initPermissions } = await import('../permissions.js');
  const { seedDefaultUsers } = await import('../auth.js');
  const svc = await import('../services.js');
  const { createBranch } = await import('../branches.js');
  const { createDepartment, getDefaultDepartmentId } = await import('../departments.js');
  const { getInterBranchBalances, createInterBranchSettlement } = await import('../services/interBranch.js');
  const { getBusinessBalanceSummary } = await import('../openingBalance.js');
  const { getPnLReport } = await import('../services/reports.js');
  const { deletePayment, updatePayment } = await import('../services/payments.js');

  await initDb();
  initPermissions(db);
  seedDefaultUsers();

  const other = createBranch({ name: 'Филиал Б' });
  if (!getDefaultDepartmentId(other.id)) createDepartment({ branch_id: other.id, name: 'Склад Б' });
  const mainDept = getDefaultDepartmentId('main');

  const product = svc.createProduct({ name: 'Мясо', sku: 'IB-1', unit: 'кг', price: 1, branch_id: 'main' });
  svc.createDocument({
    type: 'prihod',
    date: '2026-09-01',
    to_department_id: mainDept,
    items: [{ product_id: product.id, quantity: 10, price: 50000 }],
    status: 'confirmed',
  }, 'test-user', 'main');

  const netBefore = getBusinessBalanceSummary('main').net_position;
  const transfer = svc.createDocument({
    type: 'peremeshchenie',
    date: '2026-09-02',
    from_branch_id: 'main',
    to_branch_id: other.id,
    items: [{ product_id: product.id, quantity: 4, price: 0 }],
    status: 'confirmed',
  }, 'test-user', 'main');

  const mainSide = getInterBranchBalances('main');
  assert.equal(mainSide.rows.length, 1);
  assert.equal(mainSide.rows[0].sent, 200000);
  assert.equal(mainSide.rows[0].balance, 200000);
  assert.equal(mainSide.receivable, 200000);
  const otherSide = getInterBranchBalances(other.id);
  assert.equal(otherSide.rows[0].received, 200000);
  assert.equal(otherSide.payable, 200000);

  // Чистая позиция отправителя не падает: товар ушёл, но появилось требование к филиалу
  assert.equal(Math.round(getBusinessBalanceSummary('main').net_position), Math.round(netBefore));
  assert.equal(getBusinessBalanceSummary(other.id).branches.payable, 200000);

  // Филиал Б платит 150 000
  const pnlBefore = getPnLReport('main', '2026-09-01', '2026-09-30');
  const { payer_payment: payOut, receiver_payment: payIn } = createInterBranchSettlement({
    payer_branch_id: other.id,
    receiver_branch_id: 'main',
    amount: 150000,
    date: '2026-09-05',
  }, 'admin');
  assert.equal(payOut.branch_id, other.id);
  assert.equal(payIn.branch_id, 'main');
  assert.equal(getInterBranchBalances('main').rows[0].balance, 50000);
  assert.equal(getInterBranchBalances(other.id).rows[0].balance, -50000);

  const pnlAfter = getPnLReport('main', '2026-09-01', '2026-09-30');
  assert.equal(pnlAfter.net_profit ?? pnlAfter.profit, pnlBefore.net_profit ?? pnlBefore.profit);
  assert.equal(JSON.stringify(pnlAfter.other_income), JSON.stringify(pnlBefore.other_income));

  assert.throws(() => updatePayment(payIn.id, { amount: 1 }, 'main', 'admin'), /расчёт между филиалами/);
  // Удаление одной половины удаляет обе
  deletePayment(payIn.id, 'admin', 'main');
  assert.equal(db.queryOne('SELECT COUNT(*) AS c FROM payments WHERE counter_branch_id IS NOT NULL').c, 0);
  assert.equal(getInterBranchBalances('main').rows[0].balance, 200000);

  // Отмена перемещения снимает требование
  svc.cancelDocument(transfer.id, 'test-user');
  assert.equal(getInterBranchBalances('main').receivable, 0);
});
