import db from './db.js';
import { DEFAULT_BRANCH_ID } from './branches.js';
import { getDebtorsReport, getCreditorsReport, getStockReport } from './services/reports.js';
import { getConfirmedOpeningTotals } from './services/openingBalanceDocuments.js';
import { getInterBranchBalances } from './services/interBranch.js';

const { queryOne, run } = db;

/**
 * Движения денег по оплатам.
 * scope = 'cash' — только касса (без bank_account_id), scope = 'bank' — только банковские счета.
 */
function getMoneyMovements(branchId, { scope, sinceDate = null } = {}) {
  const incomeTypes = ['customer_income', 'other_income'];
  const expenseTypes = ['supplier_payment', 'other_expense'];
  const params = [
    ...incomeTypes,
    ...expenseTypes,
    branchId, branchId, DEFAULT_BRANCH_ID,
  ];
  let where = '(branch_id = ? OR (branch_id IS NULL AND ? = ?))';
  if (scope === 'cash') where += ' AND bank_account_id IS NULL';
  if (scope === 'bank') where += ' AND bank_account_id IS NOT NULL';
  if (sinceDate) {
    where += ' AND date >= ?';
    params.push(sinceDate);
  }
  const row = queryOne(
    `SELECT
      COALESCE(SUM(CASE WHEN type IN (${incomeTypes.map(() => '?').join(',')}) THEN amount ELSE 0 END), 0) as income,
      COALESCE(SUM(CASE WHEN type IN (${expenseTypes.map(() => '?').join(',')}) THEN amount ELSE 0 END), 0) as expense
     FROM payments WHERE ${where}`,
    params,
  );
  const income = Number(row?.income) || 0;
  const expense = Number(row?.expense) || 0;
  return { income, expense, net: income - expense };
}

export function getMoneyBalances(branchId = DEFAULT_BRANCH_ID) {
  const opening = getConfirmedOpeningTotals(branchId);
  // Касса: НС кассы + наличные операции с даты НС кассы (банковские выписки не трогают кассу)
  const cash = getMoneyMovements(branchId, { scope: 'cash', sinceDate: opening.cash_start_date });
  // Банк: НС по счетам + все операции по счетам (как сальдо на странице «Банк»)
  const bank = getMoneyMovements(branchId, { scope: 'bank' });

  const currentCash = (opening.cash || 0) + cash.net;
  const currentBank = (opening.bank || 0) + bank.net;

  return {
    start_date: opening.cash_start_date || opening.start_date,
    cash_start_date: opening.cash_start_date,
    opening_cash: opening.cash || 0,
    opening_bank: opening.bank || 0,
    income: cash.income,
    expense: cash.expense,
    bank_income: bank.income,
    bank_expense: bank.expense,
    current_cash: currentCash,
    current_bank: currentBank,
    current_total: currentCash + currentBank,
  };
}

/** Делит балансы контрагентов: положительные — долг, отрицательные — переплата/аванс */
function splitBalances(rows) {
  let positive = 0;
  let negative = 0;
  let positiveCount = 0;
  let negativeCount = 0;
  for (const r of rows || []) {
    const b = Number(r.balance) || 0;
    if (b > 0.005) { positive += b; positiveCount += 1; }
    else if (b < -0.005) { negative += -b; negativeCount += 1; }
  }
  return { positive, negative, positiveCount, negativeCount };
}

export function getBusinessBalanceSummary(branchId = DEFAULT_BRANCH_ID) {
  const opening = getConfirmedOpeningTotals(branchId);
  const stockRows = getStockReport(branchId, null, false);
  const stockValue = stockRows.reduce((s, r) => s + (r.total || 0), 0);
  const debtors = splitBalances(getDebtorsReport(branchId, true, true).rows);
  const creditors = splitBalances(getCreditorsReport(branchId, true, true).rows);
  const money = getMoneyBalances(branchId);
  // Долг по зарплате: остаток ведомости (начислено − выплачено), положительные балансы
  const payrollDebt = Number(queryOne(
    'SELECT COALESCE(SUM(CASE WHEN balance > 0 THEN balance ELSE 0 END), 0) as v FROM payroll_employees WHERE branch_id = ?',
    [branchId],
  )?.v) || 0;
  // Расчёты с другими филиалами (каждый филиал — отдельная фирма)
  const interBranch = getInterBranchBalances(branchId);

  return {
    opening_document_totals: opening,
    stock: {
      value: stockValue,
      sku_count: stockRows.filter((r) => r.stock > 0).length,
      opening_doc_value: opening.stock_value,
    },
    debtors: {
      // Клиенты должны нам (только положительные балансы — как отчёт «Задолженности»)
      total: debtors.positive,
      count: debtors.positiveCount,
      // Переплаты клиентов (в т.ч. эквайринг без документов расхода) — это наш долг им
      overpaid: debtors.negative,
      overpaid_count: debtors.negativeCount,
      opening_from_docs: opening.debtors,
    },
    creditors: {
      // Мы должны поставщикам
      total: creditors.positive,
      count: creditors.positiveCount,
      // Предоплаты поставщикам — их долг нам
      prepaid: creditors.negative,
      prepaid_count: creditors.negativeCount,
      opening_from_docs: opening.creditors,
    },
    money,
    payroll_debt: payrollDebt,
    branches: {
      receivable: interBranch.receivable,
      payable: interBranch.payable,
    },
    net_position: stockValue
      + interBranch.receivable - interBranch.payable
      + debtors.positive - debtors.negative
      - creditors.positive + creditors.negative
      - payrollDebt
      + money.current_total,
  };
}

export function initBranchOpeningBalance(branchId) {
  const existing = queryOne('SELECT branch_id FROM branch_opening_balances WHERE branch_id = ?', [branchId]);
  if (!existing) {
    run(
      'INSERT INTO branch_opening_balances (branch_id, cash_balance, notes) VALUES (?, 0, ?)',
      [branchId, ''],
    );
  }
}
