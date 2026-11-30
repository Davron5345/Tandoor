import { v4 as uuidv4 } from 'uuid';
import db from '../db.js';
import { DEFAULT_BRANCH_ID, getBranch } from '../branches.js';
import { assertDepartmentInBranch, syncBranchStockFromDepartments } from '../departments.js';
import {
  receiveDepartmentStock,
  reverseReceiveDepartmentStock,
  syncVariantCatalogStock,
  withForcedStockReverse,
} from '../inventoryCost.js';
import { assertNoLaterStockMovements } from '../stockMovementGuard.js';
import { getCounterparty } from './counterparties.js';
import { assertBankAccountInBranch } from './bankAccounts.js';
import { addDocumentHistory } from '../documentSnapshot.js';
import { getCounterpartyDebtAsOf } from './reports.js';
import { assertPeriodOpen } from '../periodLock.js';
import { addDaysIso, todayIso } from '../localDate.js';
import { ensureDefaultCashArticle } from '../cashArticles.js';
import { SUPPLIER_ADJUST_ARTICLE_CODE } from '../cashArticleDefaults.js';

const { queryAll, queryOne, run, transaction } = db;

export const OPENING_LINE_TYPES = new Set(['stock', 'debtor', 'creditor', 'cash', 'bank']);

function generateDocNumber(branchId = DEFAULT_BRANCH_ID) {
  const rows = queryAll(
    'SELECT number FROM documents WHERE type = ? AND branch_id = ?',
    ['opening_balance', branchId],
  );
  let max = 0;
  for (const row of rows) {
    const n = parseInt(String(row.number).replace(/\D/g, ''), 10);
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return String(max + 1);
}

function lineAmount(line) {
  if (line.line_type === 'stock') {
    return (Number(line.quantity) || 0) * (Number(line.unit_cost) || 0);
  }
  return Number(line.amount) || 0;
}

function normalizeLine(raw, branchId = DEFAULT_BRANCH_ID) {
  const lineType = String(raw.line_type || '').trim();
  if (!OPENING_LINE_TYPES.has(lineType)) {
    throw new Error(`Неизвестный тип строки: ${lineType || '(пусто)'}`);
  }

  const base = {
    line_type: lineType,
    product_id: raw.product_id || null,
    variant_id: raw.variant_id || null,
    department_id: raw.department_id || null,
    counterparty_id: raw.counterparty_id || null,
    bank_account_id: raw.bank_account_id || null,
    quantity: Number(raw.quantity) || 0,
    unit_cost: Number(raw.unit_cost) || 0,
    amount: Number(raw.amount) || 0,
    comment: String(raw.comment || '').trim(),
    balance_mode: 'add',
    target_amount: null,
  };

  if (lineType === 'stock') {
    if (!base.product_id) throw new Error('Укажите товар в строке остатка');
    if (!base.department_id) throw new Error('Укажите склад в строке остатка');
    assertDepartmentInBranch(base.department_id, branchId);
    if (base.quantity < 0) throw new Error('Количество не может быть отрицательным');
    if (base.unit_cost < 0) throw new Error('Себестоимость не может быть отрицательной');
    base.amount = base.quantity * base.unit_cost;
    return base;
  }

  if (lineType === 'debtor' || lineType === 'creditor') {
    if (!base.counterparty_id) throw new Error('Укажите контрагента');
    const cp = getCounterparty(base.counterparty_id, branchId);
    if (!cp) throw new Error('Контрагент не найден');
    if (lineType === 'debtor' && cp.type !== 'client') {
      throw new Error(`«${cp.name}» — не клиент (дебитор)`);
    }
    if (lineType === 'creditor' && cp.type !== 'supplier') {
      throw new Error(`«${cp.name}» — не поставщик (кредитор)`);
    }
    const balanceMode = raw.balance_mode === 'set' ? 'set' : 'add';
    if (balanceMode === 'set') {
      let target = Number(raw.target_amount != null ? raw.target_amount : raw.amount);
      if (!Number.isFinite(target)) target = 0;
      base.balance_mode = 'set';
      base.target_amount = target;
      base.amount = target;
      return base;
    }
    if (!Number.isFinite(base.amount)) base.amount = 0;
    return base;
  }

  if (base.amount < 0) throw new Error('Сумма кассы/банка не может быть отрицательной');
  if (lineType === 'bank') {
    if (!base.bank_account_id) {
      throw new Error('Укажите банковский счёт в строке начального сальдо');
    }
    assertBankAccountInBranch(base.bank_account_id, branchId);
  } else {
    base.bank_account_id = null;
  }
  return base;
}

function normalizeLines(lines, branchId = DEFAULT_BRANCH_ID, opts = {}) {
  if (!Array.isArray(lines)) return [];
  const normalized = lines.map((line) => normalizeLine(line, branchId));
  const bankAccounts = new Set();
  const setKeys = new Set();
  let hasSet = false;
  for (const line of normalized) {
    if (line.line_type === 'bank' && line.bank_account_id) {
      if (bankAccounts.has(line.bank_account_id)) {
        throw new Error('Один банковский счёт нельзя указать дважды в начальном сальдо');
      }
      bankAccounts.add(line.bank_account_id);
    }
    if (line.balance_mode === 'set') {
      hasSet = true;
      const key = `${line.line_type}:${line.counterparty_id}`;
      if (setKeys.has(key)) {
        throw new Error('Одного контрагента нельзя указать дважды при установке долга');
      }
      setKeys.add(key);
    }
  }
  if (hasSet && opts.role !== 'admin') {
    const err = new Error('Установить долг может только администратор');
    err.status = 403;
    throw err;
  }
  return normalized;
}

function calcTotal(lines) {
  return lines.reduce((s, line) => s + lineAmount(line), 0);
}

function insertLines(documentId, lines) {
  lines.forEach((line, index) => {
    run(
      `INSERT INTO opening_balance_lines
        (id, document_id, line_type, product_id, variant_id, department_id, counterparty_id,
         bank_account_id, quantity, unit_cost, amount, comment, sort_order, balance_mode, target_amount)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(),
        documentId,
        line.line_type,
        line.product_id,
        line.variant_id,
        line.department_id,
        line.counterparty_id,
        line.bank_account_id || null,
        line.quantity,
        line.unit_cost,
        line.amount,
        line.comment,
        index,
        line.balance_mode === 'set' ? 'set' : 'add',
        line.balance_mode === 'set' ? line.target_amount : null,
      ],
    );
  });
}

function loadLines(documentId) {
  return queryAll(`
    SELECT obl.*,
           p.name as product_name,
           p.unit as product_unit,
           pv.name as variant_name,
           d.name as department_name,
           c.name as counterparty_name,
           c.type as counterparty_type,
           ba.name as bank_account_name,
           ba.account_number as bank_account_number,
           ba.currency as bank_account_currency
    FROM opening_balance_lines obl
    LEFT JOIN products p ON p.id = obl.product_id
    LEFT JOIN product_variants pv ON pv.id = obl.variant_id
    LEFT JOIN departments d ON d.id = obl.department_id
    LEFT JOIN counterparties c ON c.id = obl.counterparty_id
    LEFT JOIN bank_accounts ba ON ba.id = obl.bank_account_id
    WHERE obl.document_id = ?
    ORDER BY obl.sort_order ASC, obl.line_type ASC
  `, [documentId]);
}

const LINE_TYPE_TITLES = {
  stock: 'Сальдо товаров',
  cash: 'Сальдо кассы',
  bank: 'Сальдо банка',
  debtor: 'Клиенты нам должны',
  creditor: 'Долг поставщикам',
};

const LINE_TYPE_TITLE_ORDER = ['stock', 'cash', 'bank', 'debtor', 'creditor'];

/** Название документа по составу строк (Склад / Касса / …). */
export function openingBalanceDocTitle(lines = []) {
  const types = new Set(
    (lines || []).map((l) => l.line_type).filter((t) => LINE_TYPE_TITLES[t]),
  );
  const parts = LINE_TYPE_TITLE_ORDER
    .filter((t) => types.has(t))
    .map((t) => LINE_TYPE_TITLES[t]);
  return parts.length ? parts.join(', ') : 'Начальное сальдо';
}

export function enrichOpeningBalanceDocument(doc) {
  if (!doc) return null;
  const lines = loadLines(doc.id);
  const totals = {
    stock: 0,
    debtor: 0,
    creditor: 0,
    cash: 0,
    bank: 0,
  };
  for (const line of lines) {
    const amt = line.line_type === 'stock'
      ? (line.quantity || 0) * (line.unit_cost || 0)
      : (line.amount || 0);
    if (totals[line.line_type] !== undefined) totals[line.line_type] += amt;
  }
  const title = openingBalanceDocTitle(lines);
  return {
    ...doc,
    pnl_correction: Boolean(doc.article_id),
    lines,
    totals,
    title,
    type_label: title,
  };
}

function getDocRow(id, branchId = null) {
  if (branchId) {
    return queryOne(
      'SELECT * FROM documents WHERE id = ? AND type = ? AND branch_id = ?',
      [id, 'opening_balance', branchId],
    );
  }
  return queryOne('SELECT * FROM documents WHERE id = ? AND type = ?', [id, 'opening_balance']);
}

export function listOpeningBalanceDocuments(branchId = DEFAULT_BRANCH_ID) {
  const rows = queryAll(`
    SELECT d.*, u.name as created_by_name
    FROM documents d
    LEFT JOIN users u ON u.id = (
      SELECT changed_by FROM document_history WHERE document_id = d.id AND action = 'created' LIMIT 1
    )
    WHERE d.type = 'opening_balance' AND d.branch_id = ?
    ORDER BY d.date DESC, d.created_at DESC
  `, [branchId]);
  return rows.map((doc) => enrichOpeningBalanceDocument(doc));
}

export function getOpeningBalanceDocument(id, branchId = DEFAULT_BRANCH_ID) {
  const doc = getDocRow(id, branchId);
  return enrichOpeningBalanceDocument(doc);
}

function assertEditable(doc) {
  if (!doc) throw new Error('Документ не найден');
  if (doc.status === 'confirmed') {
    throw new Error('Сначала отмените проведение документа');
  }
  // draft и старые cancelled — можно править
  if (doc.status !== 'draft' && doc.status !== 'cancelled') {
    throw new Error('Редактировать можно только черновик');
  }
}

function applyStockLines(lines, branchId) {
  const touchedProducts = new Set();
  const touchedVariants = new Set();

  for (const line of lines) {
    if (line.line_type !== 'stock') continue;
    assertDepartmentInBranch(line.department_id, branchId);

    const product = queryOne('SELECT id, has_variants FROM products WHERE id = ?', [line.product_id]);
    if (!product) throw new Error('Товар не найден');
    if (product.has_variants && !line.variant_id) {
      throw new Error('Укажите вариант товара');
    }

    receiveDepartmentStock(
      line.department_id,
      line.product_id,
      Number(line.quantity) || 0,
      Number(line.unit_cost) || 0,
      line.variant_id || null,
    );
    touchedProducts.add(line.product_id);
    if (line.variant_id) touchedVariants.add(line.variant_id);
  }

  for (const productId of touchedProducts) {
    syncBranchStockFromDepartments(branchId, productId);
  }
  for (const variantId of touchedVariants) {
    syncVariantCatalogStock(variantId, branchId);
  }
}

function reverseStockLines(lines, branchId) {
  for (const line of lines) {
    if (line.line_type !== 'stock') continue;
    reverseReceiveDepartmentStock(
      line.department_id,
      line.product_id,
      Number(line.quantity) || 0,
      Number(line.unit_cost) || 0,
      line.variant_id || null,
    );
    syncBranchStockFromDepartments(branchId, line.product_id);
    if (line.variant_id) syncVariantCatalogStock(line.variant_id, branchId);
  }
}

function addHistory(documentId, action, userId = null) {
  addDocumentHistory(documentId, action, userId);
}

function applySetBalanceLines(documentId, date, branchId) {
  const lines = loadLines(documentId);
  let changed = false;
  for (const line of lines) {
    if (line.balance_mode !== 'set') continue;
    if (line.line_type !== 'debtor' && line.line_type !== 'creditor') {
      throw new Error('Установить долг можно только для контрагента');
    }
    const target = Number.isFinite(Number(line.target_amount)) ? Number(line.target_amount) : 0;
    const asOf = getCounterpartyDebtAsOf(branchId, line.counterparty_id, date, {
      excludeDocumentId: documentId,
    });
    const delta = Math.round((target - asOf.balance) * 100) / 100;
    if (Math.abs(delta) < 0.005) {
      throw new Error(`Долг «${asOf.name}» уже равен указанной сумме`);
    }
    run('UPDATE opening_balance_lines SET amount = ? WHERE id = ?', [delta, line.id]);
    changed = true;
  }
  if (!changed) return loadLines(documentId);
  const updated = loadLines(documentId);
  run('UPDATE documents SET total_amount = ? WHERE id = ?', [calcTotal(updated), documentId]);
  return updated;
}

/**
 * Статья P&L для корректировки долга (только у строк «установить долг»).
 * pnl=true → статья «Корректировка расчётов с поставщиками», иначе разница только в долге.
 */
function resolvePnlArticleId(pnl, lines, branchId) {
  if (!pnl) return null;
  if (!lines.some((l) => l.balance_mode === 'set')) {
    throw new Error('В P&L можно провести только корректировку «Долг на дату»');
  }
  return ensureDefaultCashArticle(branchId, SUPPLIER_ADJUST_ARTICLE_CODE);
}

export function createOpeningBalanceDocument(data, userId = null, branchId = DEFAULT_BRANCH_ID, opts = {}) {
  if (!getBranch(branchId)) throw new Error('Филиал не найден');

  const date = String(data.date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Укажите дату документа');

  const lines = normalizeLines(data.lines || [], branchId, opts);
  if (lines.length === 0) throw new Error('Добавьте хотя бы одну строку');

  const id = uuidv4();
  const number = data.number || generateDocNumber(branchId);
  const total = calcTotal(lines);
  const status = data.status === 'confirmed' ? 'confirmed' : 'draft';
  if (status === 'confirmed') assertPeriodOpen(branchId, date);
  const articleId = resolvePnlArticleId(Boolean(data.pnl_correction), lines, branchId);

  transaction(() => {
    run(
      `INSERT INTO documents
        (id, number, type, date, comment, branch_id, total_amount, status, article_id)
       VALUES (?, ?, 'opening_balance', ?, ?, ?, ?, ?, ?)`,
      [id, number, date, String(data.comment || '').trim(), branchId, total, status, articleId],
    );
    insertLines(id, lines);
    addHistory(id, 'created', userId);
    if (status === 'confirmed') {
      const confirmedLines = applySetBalanceLines(id, date, branchId);
      applyStockLines(confirmedLines, branchId);
      addHistory(id, 'confirmed', userId);
    }
  });

  return getOpeningBalanceDocument(id, branchId);
}

export function updateOpeningBalanceDocument(id, data, userId = null, branchId = DEFAULT_BRANCH_ID, opts = {}) {
  const doc = getDocRow(id, branchId);
  assertEditable(doc);

  const date = data.date !== undefined ? String(data.date).slice(0, 10) : doc.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Укажите дату документа');

  const lines = data.lines !== undefined ? normalizeLines(data.lines, branchId, opts) : loadLines(id).map((l) => ({
    line_type: l.line_type,
    product_id: l.product_id,
    variant_id: l.variant_id,
    department_id: l.department_id,
    counterparty_id: l.counterparty_id,
    bank_account_id: l.bank_account_id,
    quantity: l.quantity,
    unit_cost: l.unit_cost,
    amount: l.amount,
    comment: l.comment,
    balance_mode: l.balance_mode === 'set' ? 'set' : 'add',
    target_amount: l.target_amount,
  }));

  if (lines.length === 0) throw new Error('Добавьте хотя бы одну строку');
  const total = calcTotal(lines);
  const pnl = data.pnl_correction !== undefined ? Boolean(data.pnl_correction) : Boolean(doc.article_id);
  const articleId = resolvePnlArticleId(pnl && lines.some((l) => l.balance_mode === 'set'), lines, branchId);

  transaction(() => {
    run(
      `UPDATE documents SET date = ?, comment = ?, total_amount = ?, status = 'draft', article_id = ?, updated_at = datetime('now') WHERE id = ?`,
      [date, String(data.comment ?? doc.comment ?? '').trim(), total, articleId, id],
    );
    run('DELETE FROM opening_balance_lines WHERE document_id = ?', [id]);
    insertLines(id, lines);
    addHistory(id, 'updated', userId);
  });

  return getOpeningBalanceDocument(id, branchId);
}

export function confirmOpeningBalanceDocument(id, userId = null, branchId = DEFAULT_BRANCH_ID) {
  const doc = getDocRow(id, branchId);
  if (!doc) throw new Error('Документ не найден');
  if (doc.status !== 'draft' && doc.status !== 'cancelled') {
    throw new Error('Провести можно только черновик');
  }

  const lines = loadLines(id);
  if (lines.length === 0) throw new Error('Нет строк для проведения');
  assertPeriodOpen(branchId, doc.date);

  transaction(() => {
    const confirmedLines = applySetBalanceLines(id, doc.date, branchId);
    run(`UPDATE documents SET status = 'confirmed', updated_at = datetime('now') WHERE id = ?`, [id]);
    applyStockLines(confirmedLines, branchId);
    addHistory(id, 'confirmed', userId);
  });

  return getOpeningBalanceDocument(id, branchId);
}

/**
 * Снятие проведения НС. opts.role === 'admin' (+ force !== false): поздние движения и
 * нехватка остатка не блокируют (остаток, которого уже нет, обнуляется).
 */
export function cancelOpeningBalanceDocument(id, userId = null, branchId = DEFAULT_BRANCH_ID, opts = {}) {
  const doc = getDocRow(id, branchId);
  if (!doc) throw new Error('Документ не найден');
  if (doc.status !== 'confirmed') throw new Error('Отменить можно только проведённый документ');
  assertPeriodOpen(branchId, doc.date);

  const force = opts.role === 'admin' && opts.force !== false;
  const lines = loadLines(id);
  if (!force) assertNoLaterStockMovements(doc, lines);

  const apply = () => transaction(() => {
    // Снова черновик — можно править и провести заново (не «отменён навсегда»)
    run(`UPDATE documents SET status = 'draft', updated_at = datetime('now') WHERE id = ?`, [id]);
    reverseStockLines(lines, branchId);
    addHistory(id, 'unconfirmed', userId);
  });
  if (force) withForcedStockReverse(apply);
  else apply();

  return getOpeningBalanceDocument(id, branchId);
}

export function deleteOpeningBalanceDocument(id, branchId = DEFAULT_BRANCH_ID) {
  const doc = getDocRow(id, branchId);
  if (!doc) throw new Error('Документ не найден');
  if (doc.status !== 'draft' && doc.status !== 'cancelled') {
    throw new Error('Удалить можно только черновик');
  }

  transaction(() => {
    run('DELETE FROM opening_balance_lines WHERE document_id = ?', [id]);
    run('DELETE FROM document_history WHERE document_id = ?', [id]);
    run('DELETE FROM documents WHERE id = ?', [id]);
  });

  return { ok: true };
}

/** Суммы из проведённых документов начального сальдо */
export function getConfirmedOpeningTotals(branchId = DEFAULT_BRANCH_ID) {
  const row = queryOne(`
    SELECT
      COALESCE(SUM(CASE WHEN obl.line_type = 'stock' THEN obl.quantity * obl.unit_cost ELSE 0 END), 0) as stock_value,
      COALESCE(SUM(CASE WHEN obl.line_type = 'debtor' THEN obl.amount ELSE 0 END), 0) as debtors,
      COALESCE(SUM(CASE WHEN obl.line_type = 'creditor' THEN obl.amount ELSE 0 END), 0) as creditors,
      COALESCE(SUM(CASE WHEN obl.line_type = 'cash' THEN obl.amount ELSE 0 END), 0) as cash,
      COALESCE(SUM(CASE WHEN obl.line_type = 'bank' THEN obl.amount ELSE 0 END), 0) as bank
    FROM opening_balance_lines obl
    JOIN documents d ON d.id = obl.document_id
    WHERE d.type = 'opening_balance' AND d.status = 'confirmed' AND d.branch_id = ?
  `, [branchId]);

  const bankRows = queryAll(`
    SELECT obl.bank_account_id as id, COALESCE(SUM(obl.amount), 0) as amount
    FROM opening_balance_lines obl
    JOIN documents d ON d.id = obl.document_id
    WHERE d.type = 'opening_balance' AND d.status = 'confirmed' AND d.branch_id = ?
      AND obl.line_type = 'bank' AND obl.bank_account_id IS NOT NULL
    GROUP BY obl.bank_account_id
  `, [branchId]);
  const bankByAccount = {};
  for (const r of bankRows) {
    bankByAccount[r.id] = Number(r.amount) || 0;
  }

  const startDate = queryOne(`
    SELECT MIN(d.date) as d FROM documents d
    WHERE d.type = 'opening_balance' AND d.status = 'confirmed' AND d.branch_id = ?
  `, [branchId])?.d || null;

  const lineStartDate = (lineType) => queryOne(`
    SELECT MIN(d.date) as d FROM documents d
    WHERE d.type = 'opening_balance' AND d.status = 'confirmed' AND d.branch_id = ?
      AND EXISTS (
        SELECT 1 FROM opening_balance_lines obl
        WHERE obl.document_id = d.id AND obl.line_type = ?
      )
  `, [branchId, lineType])?.d || null;

  return {
    stock_value: row?.stock_value || 0,
    debtors: row?.debtors || 0,
    creditors: row?.creditors || 0,
    cash: row?.cash || 0,
    bank: row?.bank || 0,
    bank_by_account: bankByAccount,
    start_date: startDate,
    /** Начало учёта кассы — самый ранний проведённый НС со строкой «касса» */
    cash_start_date: lineStartDate('cash'),
  };
}

export function getCounterpartyOpeningFromDocs(counterpartyId, branchId, lineType) {
  return queryOne(`
    SELECT COALESCE(SUM(obl.amount), 0) as v
    FROM opening_balance_lines obl
    JOIN documents d ON d.id = obl.document_id
    WHERE d.type = 'opening_balance' AND d.status = 'confirmed' AND d.branch_id = ?
      AND obl.counterparty_id = ? AND obl.line_type = ?
  `, [branchId, counterpartyId, lineType])?.v || 0;
}

/** Контрагенты филиала с ненулевым старым полем «Сальдо» (counterparties.opening_balance). */
export function listLegacyCounterpartyBalances(branchId = DEFAULT_BRANCH_ID) {
  return queryAll(
    `SELECT id, name, type, opening_balance FROM counterparties
     WHERE branch_id = ? AND ABS(COALESCE(opening_balance, 0)) > 0.005
     ORDER BY type, name`,
    [branchId],
  ).map((row) => ({ ...row, opening_balance: Number(row.opening_balance) || 0 }));
}

/**
 * Переносит старое поле «Сальдо» контрагента в проведённый документ начального сальдо
 * (строки debtor/creditor, режим add) и обнуляет поле. Цифры долгов не меняются:
 * дата документа — день до первой операции филиала (в акте сверки сумма остаётся входящим сальдо).
 * Период не проверяется: сумма только переезжает из поля в документ.
 */
export function transferLegacyCounterpartyBalances(branchId = DEFAULT_BRANCH_ID, userId = null, opts = {}) {
  let rows = listLegacyCounterpartyBalances(branchId);
  if (opts.counterparty_id) rows = rows.filter((r) => r.id === opts.counterparty_id);
  if (rows.length === 0) throw new Error('Нет контрагентов со старым сальдо для переноса');

  // Первая операция филиала (не НС): старое сальдо было «вне времени», ставим его в самое начало учёта
  const firstDoc = queryOne(
    `SELECT MIN(date) AS d FROM documents
     WHERE branch_id = ? AND type <> 'opening_balance' AND status <> 'cancelled'`,
    [branchId],
  )?.d;
  const firstPay = queryOne(
    `SELECT MIN(date) AS d FROM payments
     WHERE branch_id = ? OR (branch_id IS NULL AND ? = ?)`,
    [branchId, branchId, DEFAULT_BRANCH_ID],
  )?.d;
  const candidates = [firstDoc, firstPay]
    .map((d) => (d ? String(d).slice(0, 10) : null))
    .filter((d) => d && /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  // День до первой операции: в акте сверки сумма остаётся во «входящем» сальдо
  const date = candidates[0] ? addDaysIso(candidates[0], -1) : todayIso();

  const lines = rows.map((r) => ({
    line_type: r.type === 'supplier' ? 'creditor' : 'debtor',
    product_id: null,
    variant_id: null,
    department_id: null,
    counterparty_id: r.id,
    bank_account_id: null,
    quantity: 0,
    unit_cost: 0,
    amount: r.opening_balance,
    comment: 'Перенос из карточки контрагента',
    balance_mode: 'add',
    target_amount: null,
  }));

  const id = uuidv4();
  transaction(() => {
    run(
      `INSERT INTO documents
        (id, number, type, date, comment, branch_id, total_amount, status)
       VALUES (?, ?, 'opening_balance', ?, ?, ?, ?, 'confirmed')`,
      [id, generateDocNumber(branchId), date, 'Перенос старого сальдо из карточек контрагентов', branchId, calcTotal(lines)],
    );
    insertLines(id, lines);
    for (const r of rows) {
      run('UPDATE counterparties SET opening_balance = 0 WHERE id = ? AND branch_id = ?', [r.id, branchId]);
    }
    addHistory(id, 'created', userId);
    addHistory(id, 'confirmed', userId);
  });

  return { document: getOpeningBalanceDocument(id, branchId), transferred: rows.length };
}
