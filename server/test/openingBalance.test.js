import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let testDir;

before(() => {
  testDir = mkdtempSync(join(tmpdir(), 'opening-balance-test-'));
  process.env.DATA_DIR = testDir;
  process.env.DISABLE_DEMO_SEED = 'true';
  process.env.NODE_ENV = 'test';
  process.env.TELEGRAM_ENABLED = 'false';
});

after(() => {
  if (testDir) rmSync(testDir, { recursive: true, force: true });
});

test('opening balance document affects reports and money balances', async () => {
  const { default: db, initDb } = await import('../db.js');
  const { initPermissions } = await import('../permissions.js');
  const { seedDefaultUsers } = await import('../auth.js');
  const { createCounterparty } = await import('../services/counterparties.js');
  const { getDebtorsReport, getCreditorsReport } = await import('../services/reports.js');
  const { getBusinessBalanceSummary, getMoneyBalances } = await import('../openingBalance.js');
  const { createOpeningBalanceDocument, confirmOpeningBalanceDocument } = await import('../services/openingBalanceDocuments.js');
  const { getDefaultDepartmentId } = await import('../departments.js');
  const svc = await import('../services.js');

  await initDb();
  initPermissions(db);
  seedDefaultUsers();

  const client = createCounterparty({ name: 'Клиент А', type: 'client' }, 'main');
  const supplier = createCounterparty({ name: 'Поставщик Б', type: 'supplier' }, 'main');
  const deptId = getDefaultDepartmentId('main');
  const product = svc.createProduct({
    name: 'Товар нач. сальdo',
    sku: 'OB-1',
    unit: 'шт',
    price: 1000,
    branch_id: 'main',
  });

  const { createBankAccount } = await import('../services/bankAccounts.js');
  const bankAcc = createBankAccount({
    name: 'Основной',
    account_number: '20208000707073001001',
    currency: 'UZS',
    is_default: true,
  }, 'main');

  const draft = createOpeningBalanceDocument({
    date: '2026-01-01',
    comment: 'Старт учёта',
    lines: [
      { line_type: 'cash', amount: 1000000 },
      { line_type: 'bank', amount: 500000, bank_account_id: bankAcc.id },
      { line_type: 'debtor', counterparty_id: client.id, amount: 500000 },
      { line_type: 'creditor', counterparty_id: supplier.id, amount: 300000 },
      {
        line_type: 'stock',
        product_id: product.id,
        department_id: deptId,
        quantity: 10,
        unit_cost: 1000,
      },
    ],
  }, 'test-user', 'main');

  assert.equal(
    draft.title,
    'Сальдо товаров, Сальдо кассы, Сальдо банка, Клиенты нам должны, Долг поставщикам',
  );

  const cashOnly = createOpeningBalanceDocument({
    date: '2026-01-02',
    lines: [{ line_type: 'cash', amount: 1 }],
  }, 'test-user', 'main');
  assert.equal(cashOnly.title, 'Сальдо кассы');

  confirmOpeningBalanceDocument(draft.id, 'test-user', 'main');

  const debtors = getDebtorsReport('main', true, true);
  const clientRow = debtors.rows.find((r) => r.id === client.id);
  assert.ok(clientRow);
  assert.equal(clientRow.opening_balance, 500000);
  assert.equal(clientRow.balance, 500000);

  const creditors = getCreditorsReport('main', true, true);
  const supplierRow = creditors.rows.find((r) => r.id === supplier.id);
  assert.ok(supplierRow);
  assert.equal(supplierRow.opening_balance, 300000);
  assert.equal(supplierRow.balance, 300000);

  const money = getMoneyBalances('main');
  assert.equal(money.opening_cash, 1000000);
  assert.equal(money.opening_bank, 500000);
  assert.equal(money.current_cash, 1000000);
  assert.equal(money.current_bank, 500000);
  assert.equal(money.start_date, '2026-01-01');

  const summary = getBusinessBalanceSummary('main');
  assert.equal(summary.debtors.total, 500000);
  assert.equal(summary.creditors.total, 300000);
  assert.equal(summary.money.current_total, 1500000);
  assert.ok(summary.stock.value >= 10000);
});

test('money cards split cash and bank; debts split into owed and overpaid', async () => {
  const { createCounterparty } = await import('../services/counterparties.js');
  const { getBusinessBalanceSummary, getMoneyBalances } = await import('../openingBalance.js');
  const { createOpeningBalanceDocument, confirmOpeningBalanceDocument } = await import('../services/openingBalanceDocuments.js');
  const { createBankAccount } = await import('../services/bankAccounts.js');
  const { getCashShiftSummary } = await import('../services/payments.js');
  const { createBranch } = await import('../branches.js');
  const svc = await import('../services.js');

  const branch = createBranch({ name: 'Филиал сальдо' });
  const bid = branch.id;
  const bankAcc = createBankAccount({ name: 'Р/с', account_number: '20208000900000000001', currency: 'UZS' }, bid);
  const supplier = createCounterparty({ name: 'Поставщик С', type: 'supplier' }, bid);
  const prepaid = createCounterparty({ name: 'Поставщик аванс', type: 'supplier' }, bid);
  const client = createCounterparty({ name: 'Клиент переплата', type: 'client' }, bid);

  // Ранний НС только с долгом поставщику — не должен задавать начало учёта кассы
  const debtDoc = createOpeningBalanceDocument({
    date: '2026-03-01',
    lines: [{ line_type: 'creditor', counterparty_id: supplier.id, amount: 200000 }],
  }, 'test-user', bid);
  confirmOpeningBalanceDocument(debtDoc.id, 'test-user', bid);

  const moneyDoc = createOpeningBalanceDocument({
    date: '2026-04-01',
    lines: [
      { line_type: 'cash', amount: 100000 },
      { line_type: 'bank', amount: 1000000, bank_account_id: bankAcc.id },
    ],
  }, 'test-user', bid);
  confirmOpeningBalanceDocument(moneyDoc.id, 'test-user', bid);

  const pay = (data) => svc.createPayment(data, 'test-user', bid, 'admin');
  // Наличные до НС кассы — не учитываются
  pay({ type: 'other_income', amount: 5000, date: '2026-03-15', comment: 'до НС кассы' });
  // Наличные после НС кассы
  pay({ type: 'other_income', amount: 20000, date: '2026-04-02' });
  pay({ type: 'other_expense', amount: 7000, date: '2026-04-03' });
  // Банк: оплата поставщику и эквайринг-приход от клиента без расхода
  pay({ type: 'supplier_payment', amount: 300000, date: '2026-04-02', bank_account_id: bankAcc.id, counterparty_id: prepaid.id });
  pay({ type: 'customer_income', amount: 50000, date: '2026-04-02', bank_account_id: bankAcc.id, counterparty_id: client.id });

  const money = getMoneyBalances(bid);
  assert.equal(money.cash_start_date, '2026-04-01');
  assert.equal(money.current_cash, 100000 + 20000 - 7000);
  assert.equal(money.current_bank, 1000000 - 300000 + 50000);

  const shift = getCashShiftSummary(bid, '2026-04-03');
  assert.equal(shift.opening_balance, 100000 + 20000);
  assert.equal(shift.closing_balance, 113000);

  const summary = getBusinessBalanceSummary(bid);
  assert.equal(summary.debtors.total, 0);
  assert.equal(summary.debtors.overpaid, 50000);
  assert.equal(summary.creditors.total, 200000);
  assert.equal(summary.creditors.prepaid, 300000);
  assert.equal(
    summary.net_position,
    summary.stock.value - 50000 - 200000 + 300000 + money.current_total,
  );
});
