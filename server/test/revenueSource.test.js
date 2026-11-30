import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let testDir;

before(() => {
  testDir = mkdtempSync(join(tmpdir(), 'revenue-source-test-'));
  process.env.DATA_DIR = testDir;
  process.env.DISABLE_DEMO_SEED = 'true';
  process.env.NODE_ENV = 'test';
  process.env.TELEGRAM_ENABLED = 'false';
});

after(() => {
  if (testDir) rmSync(testDir, { recursive: true, force: true });
});

test('P&L revenue by documents or by money, cash sales never double-counted', async () => {
  const { default: db, initDb } = await import('../db.js');
  const { initPermissions } = await import('../permissions.js');
  const { seedDefaultUsers } = await import('../auth.js');
  const svc = await import('../services.js');
  const { getPnLReport, getDebtorsReport } = await import('../services/reports.js');
  const { ensureRetailClientSetup } = await import('../services/retailAcquiring.js');
  const { getCounterparties, getCounterpartyFirms } = await import('../services/counterparties.js');
  const { setRevenueSource, getRevenueSource } = await import('../revenueSource.js');
  const { cashArticleId } = await import('../cashArticleDefaults.js');

  await initDb();
  initPermissions(db);
  seedDefaultUsers();

  ensureRetailClientSetup('main');
  const retail = getCounterparties('client', 'main').find((c) => c.name === 'Клиент');
  const firms = getCounterpartyFirms(retail.id, 'main');
  const click = firms.find((f) => f.name === 'Click');
  const inkasso = firms.find((f) => f.name === 'Инкассо');
  assert.ok(click && inkasso);

  const date = '2026-09-10';
  const pay = (data) => svc.createPayment({ date, ...data }, 'admin', 'main', 'admin');
  pay({ type: 'other_income', amount: 1000000, article_id: cashArticleId('main', 'inc_sales') });
  pay({ type: 'other_income', amount: 50000, article_id: cashArticleId('main', 'inc_other') });
  pay({ type: 'customer_income', amount: 400000, counterparty_id: retail.id, firm_id: click.id });
  pay({ type: 'customer_income', amount: 900000, counterparty_id: retail.id, firm_id: inkasso.id });

  // По документам (по умолчанию): выручка без денег, «Выручка» кассы не прочий доход
  assert.equal(getRevenueSource('main'), 'documents');
  const docs = getPnLReport('main', date, date);
  assert.equal(docs.revenue.total, 0);
  assert.equal(docs.other_income.total, 50000);
  assert.equal(docs.revenue.sources.cash_sales, 1000000);
  assert.equal(docs.revenue.sources.acquiring.cards, 400000);
  assert.equal(docs.revenue.sources.acquiring.inkasso, 900000);
  assert.ok(getDebtorsReport('main', true, true).rows.some((r) => r.id === retail.id));

  // По деньгам: касса + карты, Инкассо не считается
  setRevenueSource('main', 'money');
  const money = getPnLReport('main', date, date);
  assert.equal(money.revenue.total, 1400000);
  assert.equal(money.other_income.total, 50000);
  assert.equal(money.net_profit, 1450000);
  assert.ok(!getDebtorsReport('main', true, true).rows.some((r) => r.id === retail.id));

  assert.throws(() => setRevenueSource('main', 'wrong'));
});
