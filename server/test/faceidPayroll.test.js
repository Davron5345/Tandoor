import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let testDir;

before(() => {
  testDir = mkdtempSync(join(tmpdir(), 'warehouse-payroll-'));
  process.env.DATA_DIR = testDir;
  process.env.DISABLE_DEMO_SEED = 'true';
  process.env.NODE_ENV = 'test';
  delete process.env.DATABASE_URL;
  delete process.env.DB_ENGINE;
});

after(() => {
  if (testDir) {
    rmSync(testDir, { recursive: true, force: true });
  }
});

test('payroll accrue and partial pay accumulates debt', async () => {
  const { initDb } = await import('../db.js');
  await initDb();

  const { setSetting } = await import('../services/telegram.js');
  setSetting('faceid_config_main', JSON.stringify({
    enabled: true,
    base_url: 'https://faceid.example.test',
    device_key: 'test-key',
    webhook_secret: 'wh-secret',
  }));

  const payroll = await import('../services/faceidPayroll.js');
  const imported = payroll.importPayrollEmployees('main', [
    {
      full_name: 'Тестов Тест',
      department: 'АУП',
      position: 'Кассир',
      base_salary: 1_000_000,
      active: true,
    },
  ]);
  assert.equal(imported.created, 1);
  const list = payroll.listPayrollEmployees('main');
  const found = list.items.find((e) => e.full_name === 'Тестов Тест');
  assert.ok(found);
  assert.equal(found.base_salary, 1_000_000);
  assert.equal(found.department, 'АУП');

  const empId = payroll.recordAttendanceEvent('main', {
    employeeId: 'face-1',
    tabNo: 'T1',
    fullName: 'Иванов Иван',
    department: 'Кухня',
    type: 'in',
    eventId: 'ev-1',
  }).employee.id;

  const accrued = payroll.accruePayroll(empId, 1000000, {
    branchId: 'main',
    date: '2026-09-20',
  });
  assert.equal(accrued.balance, 1000000);

  const paid = payroll.payPayroll(empId, {
    branchId: 'main',
    pay_amount: 400000,
    accrue_amount: 0,
    date: '2026-09-20',
    userRole: 'admin',
  });
  assert.equal(paid.paid, 400000);
  assert.equal(paid.balance, 600000);

  const again = payroll.payPayroll(empId, {
    branchId: 'main',
    pay_amount: 200000,
    accrue_amount: 500000,
    date: '2026-09-20',
    userRole: 'admin',
  });
  assert.equal(again.balance, 900000);

  // P&L по начислению: начислено 1 500 000, выплаты 600 000 — не расход (погашение долга)
  const { createPayment } = await import('../services/payments.js');
  const { cashArticleId } = await import('../cashArticleDefaults.js');
  // Ручной кассовый расход «Зарплата» без ведомости — остаётся расходом
  createPayment({
    type: 'other_expense', amount: 70000, date: '2026-09-20', article_id: cashArticleId('main', 'exp_salary'),
  }, null, 'main', 'admin');
  const { getPnLReport } = await import('../services/reports.js');
  const pnl = getPnLReport('main', '2026-09-20', '2026-09-20');
  const accrualItem = pnl.operating_expenses.items.find((i) => i.source === 'payroll_accrual');
  assert.equal(accrualItem?.amount, 1500000);
  const cashSalary = pnl.operating_expenses.items.find((i) => i.code === 'exp_salary' && !i.source);
  assert.equal(cashSalary?.amount, 70000);
  assert.equal(pnl.operating_expenses.total, 1570000);

  const { getBusinessBalanceSummary } = await import('../openingBalance.js');
  assert.equal(getBusinessBalanceSummary('main').payroll_debt, 900000);

  // Выплату из ведомости нельзя поменять по сумме; удаление возвращает долг
  const { updatePayment, deletePayment } = await import('../services/payments.js');
  assert.throws(() => updatePayment(again.payment_id, { amount: 1 }, 'main', 'admin'), /ведомости/);
  updatePayment(again.payment_id, { date: '2026-09-21' }, 'main', 'admin');
  const dbm = (await import('../db.js')).default;
  assert.equal(
    dbm.queryOne("SELECT date FROM payroll_ledger WHERE payment_id = ? AND entry_type = 'payout'", [again.payment_id]).date,
    '2026-09-21',
  );
  deletePayment(again.payment_id, 'admin', 'main');
  const restored = payroll.listPayrollEmployees('main').items.find((e) => e.id === empId);
  assert.equal(restored.balance, 1100000);
  assert.equal(
    dbm.queryOne('SELECT COUNT(*) as c FROM payroll_ledger WHERE payment_id = ?', [again.payment_id]).c,
    0,
  );

  const afterPay = payroll.listPayrollEmployees('main');
  assert.ok(afterPay.departments.some((d) => d.name === 'Кухня'));
  assert.equal(afterPay.total_debt, 1100000);

  const cook = afterPay.items.find((e) => e.full_name === 'Иванов Иван');
  assert.ok(cook.view_path?.startsWith('/e/'));
  const token = cook.view_path.slice(3);
  const cabinet = payroll.getPayrollCabinetByToken(token);
  assert.equal(cabinet.full_name, 'Иванов Иван');
  assert.equal(cabinet.balance, 1100000);

  const dbMod = await import('../db.js');
  dbMod.default.run(
    `INSERT INTO users (id, username, password_hash, name, role, active, branch_id, login_token)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    ['u-ivan', 'ivanov', 'x', 'Иванов Иван', 'cashier', 'main', 'tok-ivan-login-abcdefgh'],
  );
  const mine = payroll.getPayrollCabinetForUser({ id: 'u-ivan' });
  assert.equal(mine.full_name, 'Иванов Иван');
  assert.equal(mine.balance, 1100000);

  const rotated = payroll.rotatePayrollViewToken(cook.id, 'main');
  assert.notEqual(rotated.view_path, cook.view_path);
  assert.throws(() => payroll.getPayrollCabinetByToken(token), /недействительна/);
});

test('face id base url: old Railway address is treated as unset', async () => {
  const { setSetting } = await import('../services/telegram.js');
  const payroll = await import('../services/faceidPayroll.js');
  setSetting('faceid_config_main', JSON.stringify({ enabled: true, base_url: 'https://faceid.up.railway.app/', device_key: 'k' }));
  assert.equal(payroll.getFaceIdConfig('main').base_url, '');
  const saved = payroll.saveFaceIdConfig('main', { base_url: 'https://faceid.example.test/' });
  assert.equal(saved.base_url, 'https://faceid.example.test');
  assert.equal(payroll.saveFaceIdConfig('main', { base_url: '' }).base_url, '');
});
