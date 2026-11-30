import db from '../db.js';
import { DEFAULT_BRANCH_ID } from '../branches.js';
import { PURCHASE_ARTICLE_CODE } from '../cashArticleDefaults.js';
import { getRevenueSource, getRetailClientId } from '../revenueSource.js';

const SALES_ARTICLE_SQL = "(ca.code = 'inc_sales' OR p.article_id = 'ca_inc_sales')";
const INKASSO_RE = /инкасс|inkasso/i;

const { queryAll, queryOne } = db;

function normalizeSupplierIds(supplierIds) {
  if (supplierIds == null || supplierIds === '') return [];
  const list = Array.isArray(supplierIds) ? supplierIds : String(supplierIds).split(',');
  return [...new Set(list.map((id) => String(id).trim()).filter(Boolean))];
}

export function getStockReport(branchId = DEFAULT_BRANCH_ID, departmentId = null, onlyInStock = true) {
  let sql = `
    SELECT pds.stock, COALESCE(pds.avg_cost, 0) as avg_cost, pds.variant_id,
           p.id as product_id, p.name as product_name, p.unit, p.net_weight, p.category_id,
           pv.name as variant_name,
           d.id as department_id, d.name as department_name,
           pc.name as category_name
    FROM product_department_stock pds
    JOIN departments d ON d.id = pds.department_id AND d.branch_id = ?
    JOIN products p ON p.id = pds.product_id
    LEFT JOIN product_variants pv ON pv.id = pds.variant_id
    LEFT JOIN product_categories pc ON pc.id = p.category_id
    WHERE (
      COALESCE(p.has_variants, 0) = 0 AND (pds.variant_id IS NULL OR pds.variant_id = '')
      OR COALESCE(p.has_variants, 0) = 1 AND pds.variant_id IS NOT NULL AND pds.variant_id != ''
    )
  `;
  const params = [branchId];
  if (departmentId) {
    sql += ' AND pds.department_id = ?';
    params.push(departmentId);
  }
  if (onlyInStock) {
    sql += ' AND pds.stock > 0';
  }
  sql += ' ORDER BY d.name, p.name, COALESCE(pv.sort_order, 999), pv.name';

  const rows = queryAll(sql, params);

  if (!onlyInStock && departmentId) {
    const missingProducts = queryAll(`
      SELECT p.id as product_id, p.name as product_name, p.unit, p.category_id,
             pc.name as category_name, d.id as department_id, d.name as department_name
      FROM products p
      JOIN departments d ON d.id = ? AND d.branch_id = ?
      LEFT JOIN product_categories pc ON pc.id = p.category_id
      WHERE COALESCE(p.has_variants, 0) = 0
        AND NOT EXISTS (
          SELECT 1
          FROM product_department_stock pds
          WHERE pds.department_id = d.id
            AND pds.product_id = p.id
            AND (pds.variant_id IS NULL OR pds.variant_id = '')
        )
      ORDER BY p.name
    `, [departmentId, branchId]);

    for (const product of missingProducts) {
      rows.push({
        ...product,
        variant_id: null,
        variant_name: null,
        stock: 0,
        avg_cost: 0,
      });
    }
  }

  return rows.map((row) => {
    const stock = row.stock || 0;
    const unitCost = row.avg_cost || 0;
    const name = row.variant_name
      ? `${row.product_name} — ${row.variant_name}`
      : row.product_name;
    return {
      rowKey: `${row.department_id}:${row.product_id}:${row.variant_id || ''}`,
      department_id: row.department_id,
      department_name: row.department_name,
      product_id: row.product_id,
      variant_id: row.variant_id || null,
      name,
      product_name: row.product_name,
      variant_name: row.variant_name || null,
      category_id: row.category_id,
      category_name: row.category_name,
      unit: row.unit || 'шт',
      net_weight: Number(row.net_weight) || 0,
      stock,
      unitCost,
      total: stock * unitCost,
    };
  });
}

function getCounterpartyDebtRows(branchId, counterpartyType, docType, paymentType, includeUnlinkedPayments = true) {
  const openingLineType = counterpartyType === 'client' ? 'debtor' : 'creditor';
  const rows = queryAll(`
    SELECT c.id, c.name, c.phone, c.email,
      (
        COALESCE(c.opening_balance, 0) + COALESCE((
          SELECT SUM(obl.amount)
          FROM opening_balance_lines obl
          JOIN documents d ON d.id = obl.document_id
          WHERE d.type = 'opening_balance' AND d.status = 'confirmed' AND d.branch_id = ?
            AND obl.counterparty_id = c.id AND obl.line_type = ?
        ), 0)
      ) AS opening_balance,
      COALESCE((
        SELECT SUM(d.total_amount)
        FROM documents d
        WHERE d.counterparty_id = c.id
          AND d.type = ?
          AND d.status = 'confirmed'
          AND d.branch_id = ?
      ), 0) AS charged,
      COALESCE((
        SELECT SUM(p.amount)
        FROM payments p
        LEFT JOIN documents d ON d.id = p.document_id
        WHERE (p.branch_id = ? OR (p.branch_id IS NULL AND ? = ?))
          AND p.type = ?
          AND (
            (
              p.document_id IS NOT NULL
              AND d.id IS NOT NULL
              AND d.status = 'confirmed'
              AND d.type = ?
              AND d.counterparty_id = c.id
            )
            OR (
              ? = 1
              AND p.document_id IS NULL
              AND p.counterparty_id = c.id
            )
          )
      ), 0) AS paid
    FROM counterparties c
    WHERE c.branch_id = ? AND c.type = ?
    ORDER BY c.name
  `, [
    branchId,
    openingLineType,
    docType,
    branchId,
    branchId,
    branchId,
    DEFAULT_BRANCH_ID,
    paymentType,
    docType,
    includeUnlinkedPayments ? 1 : 0,
    branchId,
    counterpartyType,
  ]);

  return rows.map((row) => {
    const charged = row.charged || 0;
    const paid = row.paid || 0;
    const openingBalance = row.opening_balance || 0;
    return {
      id: row.id,
      name: row.name,
      phone: row.phone || '',
      email: row.email || '',
      opening_balance: openingBalance,
      charged,
      paid,
      balance: charged - paid + openingBalance,
    };
  });
}

function returnedByCounterparty(branchId, returnType) {
  const rows = queryAll(`
    SELECT counterparty_id, COALESCE(SUM(total_amount), 0) as returned
    FROM documents
    WHERE branch_id = ?
      AND type = ?
      AND status = 'confirmed'
      AND counterparty_id IS NOT NULL
    GROUP BY counterparty_id
  `, [branchId, returnType]);
  return new Map(rows.map((r) => [r.counterparty_id, r.returned || 0]));
}

/**
 * Деньги, которые увеличивают долг контрагента обратно: возврат денег от поставщика
 * (`other_income` с поставщиком) или выдача клиенту (`other_expense` с клиентом — возврат, «Долг клиентам»).
 */
export const COUNTERPARTY_REFUND_TYPE = { supplier: 'other_income', client: 'other_expense' };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Живой долг контрагента на дату: НС с date ≤ asOf + начисления − возвраты − оплаты + денежные возвраты.
 * `excludeDocumentId` — не учитывать этот документ НС (черновик/текущее проведение).
 */
export function getCounterpartyDebtAsOf(branchId, counterpartyId, asOfDate, opts = {}) {
  const cp = queryOne(
    'SELECT id, name, type, opening_balance FROM counterparties WHERE id = ? AND branch_id = ?',
    [counterpartyId, branchId],
  );
  if (!cp) throw new Error('Контрагент не найден');
  const asOf = asOfDate || '9999-12-31';
  if (asOf !== '9999-12-31' && !DATE_RE.test(asOf)) throw new Error('Некорректная дата');

  const kind = cp.type === 'supplier' ? 'supplier' : 'client';
  const lineType = kind === 'client' ? 'debtor' : 'creditor';
  const docType = kind === 'client' ? 'rashod' : 'prihod';
  const returnType = kind === 'client' ? 'return_customer' : 'return_supplier';
  const paymentType = kind === 'client' ? 'customer_income' : 'supplier_payment';
  const refundType = COUNTERPARTY_REFUND_TYPE[kind];
  const excludeDocumentId = opts.excludeDocumentId || null;

  const openingRow = queryOne(`
    SELECT COALESCE(SUM(obl.amount), 0) AS v
    FROM opening_balance_lines obl
    JOIN documents d ON d.id = obl.document_id
    WHERE d.type = 'opening_balance' AND d.status = 'confirmed' AND d.branch_id = ?
      AND obl.counterparty_id = ? AND obl.line_type = ?
      AND d.date <= ?
      ${excludeDocumentId ? 'AND d.id != ?' : ''}
  `, excludeDocumentId
    ? [branchId, counterpartyId, lineType, asOf, excludeDocumentId]
    : [branchId, counterpartyId, lineType, asOf]);

  const charged = Number(queryOne(`
    SELECT COALESCE(SUM(total_amount), 0) AS v FROM documents
    WHERE branch_id = ? AND counterparty_id = ? AND type = ? AND status = 'confirmed' AND date <= ?
  `, [branchId, counterpartyId, docType, asOf])?.v) || 0;

  const returned = Number(queryOne(`
    SELECT COALESCE(SUM(total_amount), 0) AS v FROM documents
    WHERE branch_id = ? AND counterparty_id = ? AND type = ? AND status = 'confirmed' AND date <= ?
  `, [branchId, counterpartyId, returnType, asOf])?.v) || 0;

  const paid = Number(queryOne(`
    SELECT COALESCE(SUM(p.amount), 0) AS v
    FROM payments p
    LEFT JOIN documents d ON d.id = p.document_id
    WHERE (p.branch_id = ? OR (p.branch_id IS NULL AND ? = ?))
      AND p.type = ?
      AND p.date <= ?
      AND (
        (
          p.document_id IS NOT NULL
          AND d.id IS NOT NULL
          AND d.status = 'confirmed'
          AND d.type = ?
          AND d.counterparty_id = ?
        )
        OR (p.document_id IS NULL AND p.counterparty_id = ?)
      )
  `, [
    branchId, branchId, DEFAULT_BRANCH_ID,
    paymentType, asOf, docType, counterpartyId, counterpartyId,
  ])?.v) || 0;

  const refunded = Number(queryOne(`
    SELECT COALESCE(SUM(p.amount), 0) AS v
    FROM payments p
    WHERE (p.branch_id = ? OR (p.branch_id IS NULL AND ? = ?))
      AND p.type = ? AND p.document_id IS NULL AND p.counterparty_id = ? AND p.date <= ?
  `, [branchId, branchId, DEFAULT_BRANCH_ID, refundType, counterpartyId, asOf])?.v) || 0;

  const opening = (Number(cp.opening_balance) || 0) + (Number(openingRow?.v) || 0);
  const netCharged = charged - returned;
  const balance = Math.round((netCharged - paid + refunded + opening) * 100) / 100;
  return {
    counterparty_id: cp.id,
    name: cp.name,
    type: cp.type,
    date: asOfDate || null,
    opening,
    charged: netCharged,
    paid,
    refunded,
    balance,
  };
}

/** Такие оплаты — расчёты с контрагентом (меняют долг), а не доход/расход P&L. */
function counterpartySettlementSql(counterpartyType) {
  return `(p.document_id IS NULL AND p.counterparty_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM counterparties sc WHERE sc.id = p.counterparty_id AND sc.type = '${counterpartyType}'
  ))`;
}

function refundsByCounterparty(branchId, counterpartyType) {
  const rows = queryAll(`
    SELECT p.counterparty_id, COALESCE(SUM(p.amount), 0) as refunded
    FROM payments p
    JOIN counterparties c ON c.id = p.counterparty_id AND c.type = ?
    WHERE (p.branch_id = ? OR (p.branch_id IS NULL AND ? = ?))
      AND p.type = ?
      AND p.document_id IS NULL
    GROUP BY p.counterparty_id
  `, [counterpartyType, branchId, branchId, DEFAULT_BRANCH_ID, COUNTERPARTY_REFUND_TYPE[counterpartyType]]);
  return new Map(rows.map((r) => [r.counterparty_id, r.refunded || 0]));
}

function applyReturns(rows, returnedMap, refundMap = new Map()) {
  return rows.map((r) => {
    const returned = returnedMap.get(r.id) || 0;
    const refunded = refundMap.get(r.id) || 0;
    const charged = (r.charged || 0) - returned;
    const paid = r.paid || 0;
    return {
      ...r,
      returned,
      refunded,
      charged,
      balance: charged - paid + refunded + (r.opening_balance || 0),
    };
  });
}

export function getDebtorsReport(branchId = DEFAULT_BRANCH_ID, includeZero = false, includeUnlinkedPayments = true) {
  // В режиме «выручка по деньгам» розничный «Клиент» — это продажи, а не долг
  const skipRetailId = getRevenueSource(branchId) === 'money' ? getRetailClientId(branchId) : null;
  const rows = applyReturns(
    getCounterpartyDebtRows(branchId, 'client', 'rashod', 'customer_income', includeUnlinkedPayments),
    returnedByCounterparty(branchId, 'return_customer'),
    includeUnlinkedPayments ? refundsByCounterparty(branchId, 'client') : new Map(),
  ).filter((r) => !skipRetailId || r.id !== skipRetailId);
  const filtered = includeZero
    ? rows.filter((r) => r.charged > 0 || r.paid > 0 || r.returned > 0 || r.refunded > 0 || Math.abs(r.opening_balance || 0) > 0.005)
    : rows.filter((r) => r.balance > 0.005);
  const totalBalance = filtered.reduce((s, r) => s + r.balance, 0);
  return {
    kind: 'debtors',
    title: 'Дебиторы',
    subtitle: 'Клиенты, которые должны нам',
    rows: filtered,
    total_balance: totalBalance,
    count: filtered.length,
  };
}

export function getCreditorsReport(branchId = DEFAULT_BRANCH_ID, includeZero = false, includeUnlinkedPayments = true) {
  const adjusted = applyReturns(
    getCounterpartyDebtRows(branchId, 'supplier', 'prihod', 'supplier_payment', includeUnlinkedPayments),
    returnedByCounterparty(branchId, 'return_supplier'),
    includeUnlinkedPayments ? refundsByCounterparty(branchId, 'supplier') : new Map(),
  );

  const filtered = includeZero
    ? adjusted.filter((r) => r.charged > 0 || r.paid > 0 || r.returned > 0 || r.refunded > 0 || Math.abs(r.opening_balance || 0) > 0.005)
    : adjusted.filter((r) => r.balance > 0.005);
  const totalBalance = filtered.reduce((s, r) => s + r.balance, 0);
  return {
    kind: 'creditors',
    title: 'Кредиторы',
    subtitle: 'Поставщики, которым мы должны',
    rows: filtered,
    total_balance: totalBalance,
    count: filtered.length,
  };
}

/**
 * Долги сотрудников / отделов по списанию непересчитанного (полная инвентаризация):
 * начислено = сумма remainder-документа, погашено = `other_income` с `document_id` этого документа.
 */
export function getLiableDebtsReport(branchId = DEFAULT_BRANCH_ID, includeZero = false) {
  const docs = queryAll(`
    SELECT d.id, d.number, d.date, d.total_amount, d.liable_user_id, d.liable_department_id,
           d.source_document_id, parent.number AS parent_number,
           u.name AS user_name, ld.name AS liable_department_name, td.name AS department_name,
           COALESCE((
             SELECT SUM(p.amount) FROM payments p
             WHERE p.document_id = d.id AND p.type = 'other_income'
           ), 0) AS repaid
    FROM documents d
    LEFT JOIN documents parent ON parent.id = d.source_document_id
    LEFT JOIN users u ON u.id = d.liable_user_id
    LEFT JOIN departments ld ON ld.id = d.liable_department_id
    LEFT JOIN departments td ON td.id = d.to_department_id
    WHERE d.branch_id = ? AND d.type = 'inventory' AND d.status = 'confirmed'
      AND d.inventory_coverage = 'remainder'
      AND (d.liable_user_id IS NOT NULL OR d.liable_department_id IS NOT NULL)
    ORDER BY d.date ASC, d.created_at ASC
  `, [branchId]);

  const byDebtor = new Map();
  for (const doc of docs) {
    const key = doc.liable_user_id ? `user:${doc.liable_user_id}` : `dept:${doc.liable_department_id}`;
    if (!byDebtor.has(key)) {
      byDebtor.set(key, {
        id: key,
        kind: doc.liable_user_id ? 'user' : 'department',
        name: doc.liable_user_id
          ? (doc.user_name || 'Удалённый сотрудник')
          : (doc.liable_department_name || 'Удалённый отдел'),
        charged: 0,
        repaid: 0,
        balance: 0,
        documents: [],
      });
    }
    const row = byDebtor.get(key);
    const charged = Number(doc.total_amount) || 0;
    const repaid = Number(doc.repaid) || 0;
    row.charged += charged;
    row.repaid += repaid;
    row.balance += charged - repaid;
    row.documents.push({
      id: doc.id,
      number: doc.number,
      date: doc.date,
      parent_id: doc.source_document_id,
      parent_number: doc.parent_number,
      department_name: doc.department_name,
      charged,
      repaid,
      balance: charged - repaid,
    });
  }

  const rows = [...byDebtor.values()]
    .filter((r) => includeZero || r.balance > 0.005)
    .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name, 'ru'));
  return {
    rows,
    count: rows.length,
    total_balance: rows.reduce((s, r) => s + r.balance, 0),
  };
}

const MONEY_EPS = 0.005;

function emptyDebtMovement() {
  return { opening_debt: 0, prihod: 0, payment: 0, saldo_adjust: 0, closing_debt: 0 };
}

function hasDebtMovement(m) {
  return ['opening_debt', 'prihod', 'payment', 'saldo_adjust', 'closing_debt']
    .some((k) => Math.abs(m[k] || 0) > MONEY_EPS);
}

/**
 * Разбивка строк «Долгов поставщикам» по фирмам (юрлицам) поставщика: `row.firms[]`.
 * Фирма документа: `documents.firm_id` → фирма договора → (возврат) фирма исходного прихода.
 * Фирма оплаты: `payments.firm_id` → фирма привязанного прихода → фирма договора оплаты.
 * Всё, что к фирме не привязано (в т.ч. начальное сальдо), — строка «Без фирмы» = итог поставщика − сумма фирм,
 * поэтому разбивка всегда сходится с итогом поставщика.
 */
function attachSupplierFirmBreakdown(branchId, dateFrom, dateTo, rows, includeUnlinkedPayments) {
  if (!rows.length) return;
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');
  const unlinkedFlag = includeUnlinkedPayments ? 1 : 0;

  const firms = queryAll(`
    SELECT id, counterparty_id, name, inn FROM counterparty_firms
    WHERE counterparty_id IN (${ph})
    ORDER BY is_default DESC, name
  `, ids);
  const firmById = new Map(firms.map((f) => [f.id, f]));
  const validFirm = (firmId, cpId) => {
    const f = firmId ? firmById.get(firmId) : null;
    return f && f.counterparty_id === cpId ? f.id : null;
  };
  const contractFirm = new Map(queryAll(`
    SELECT id, firm_id FROM counterparty_contracts
    WHERE counterparty_id IN (${ph}) AND firm_id IS NOT NULL
  `, ids).map((c) => [c.id, c.firm_id]));

  const docs = queryAll(`
    SELECT id, counterparty_id, type, date, total_amount, firm_id, contract_id, source_document_id
    FROM documents
    WHERE branch_id = ? AND status = 'confirmed' AND type IN ('prihod', 'return_supplier')
      AND counterparty_id IN (${ph}) AND date <= ?
  `, [branchId, ...ids, dateTo]);
  const docById = new Map(docs.map((d) => [d.id, d]));
  const docFirmCache = new Map();
  const docFirm = (doc, depth = 0) => {
    if (!doc) return null;
    if (docFirmCache.has(doc.id)) return docFirmCache.get(doc.id);
    let firmId = validFirm(doc.firm_id, doc.counterparty_id)
      || validFirm(contractFirm.get(doc.contract_id), doc.counterparty_id);
    if (!firmId && doc.source_document_id && depth < 3) {
      const src = docById.get(doc.source_document_id);
      if (src && src.counterparty_id === doc.counterparty_id) firmId = docFirm(src, depth + 1);
    }
    docFirmCache.set(doc.id, firmId || null);
    return firmId || null;
  };

  const payments = queryAll(`
    SELECT p.type, p.date, p.amount, p.firm_id, p.contract_id, p.document_id,
           p.counterparty_id, d.counterparty_id AS doc_counterparty_id
    FROM payments p
    LEFT JOIN documents d ON d.id = p.document_id
    WHERE (p.branch_id = ? OR (p.branch_id IS NULL AND ? = ?))
      AND p.date <= ?
      AND (
        (p.type = 'supplier_payment' AND (
          (p.document_id IS NOT NULL AND d.id IS NOT NULL AND d.status = 'confirmed'
            AND d.type = 'prihod' AND d.counterparty_id IN (${ph}))
          OR (? = 1 AND p.document_id IS NULL AND p.counterparty_id IN (${ph}))
        ))
        OR (p.type = 'other_income' AND ? = 1 AND p.document_id IS NULL AND p.counterparty_id IN (${ph}))
      )
  `, [branchId, branchId, DEFAULT_BRANCH_ID, dateTo, ...ids, unlinkedFlag, ...ids, unlinkedFlag, ...ids]);

  /** cpId → firmId → движение */
  const acc = new Map();
  const bucket = (cpId, firmId) => {
    if (!acc.has(cpId)) acc.set(cpId, new Map());
    const byFirm = acc.get(cpId);
    if (!byFirm.has(firmId)) byFirm.set(firmId, emptyDebtMovement());
    return byFirm.get(firmId);
  };
  // debt: + увеличивает долг; inPeriodKey — колонка периода; sign — знак в колонке периода
  const add = (cpId, firmId, date, debt, periodKey, periodSign) => {
    if (!firmId || !debt) return;
    const m = bucket(cpId, firmId);
    if (date < dateFrom) m.opening_debt += debt;
    else m[periodKey] += periodSign * debt;
  };

  for (const doc of docs) {
    const amount = Number(doc.total_amount) || 0;
    const debt = doc.type === 'prihod' ? amount : -amount;
    add(doc.counterparty_id, docFirm(doc), doc.date, debt, 'prihod', 1);
  }
  for (const p of payments) {
    const cpId = p.document_id ? p.doc_counterparty_id : p.counterparty_id;
    const firmId = validFirm(p.firm_id, cpId)
      || (p.document_id ? docFirm(docById.get(p.document_id)) : null)
      || validFirm(contractFirm.get(p.contract_id), cpId);
    const amount = Number(p.amount) || 0;
    // Оплата уменьшает долг (колонка «Оплата» +), возврат денег от поставщика увеличивает (колонка «Оплата» −)
    const debt = p.type === 'supplier_payment' ? -amount : amount;
    add(cpId, firmId, p.date, debt, 'payment', -1);
  }

  for (const row of rows) {
    const byFirm = acc.get(row.id) || new Map();
    const list = [];
    const rest = {
      opening_debt: row.opening_debt,
      prihod: row.prihod,
      payment: row.payment,
      saldo_adjust: row.saldo_adjust || 0,
    };
    for (const f of firms) {
      if (f.counterparty_id !== row.id || !byFirm.has(f.id)) continue;
      const m = byFirm.get(f.id);
      m.closing_debt = m.opening_debt + m.prihod - m.payment + m.saldo_adjust;
      if (!hasDebtMovement(m)) continue;
      list.push({ id: f.id, name: f.name, inn: f.inn || null, ...m });
      rest.opening_debt -= m.opening_debt;
      rest.prihod -= m.prihod;
      rest.payment -= m.payment;
      rest.saldo_adjust -= m.saldo_adjust;
    }
    if (!list.length) {
      row.firms = [];
      continue;
    }
    const noFirm = {
      ...rest,
      closing_debt: rest.opening_debt + rest.prihod - rest.payment + rest.saldo_adjust,
    };
    if (hasDebtMovement(noFirm)) list.push({ id: null, name: 'Без фирмы', inn: null, ...noFirm });
    row.firms = list;
  }
}

/** Оборотная ведомость по поставщикам за период: долг на начало → приход → оплата → долг на конец. */
export function getSupplierDebtMovementReport(
  branchId = DEFAULT_BRANCH_ID,
  dateFrom,
  dateTo,
  supplierIds = null,
  includeUnlinkedPayments = true,
  options = {},
) {
  if (!dateFrom || !dateTo) {
    throw new Error('Укажите date_from и date_to');
  }
  if (dateFrom > dateTo) {
    throw new Error('date_from не может быть позже date_to');
  }

  const ids = normalizeSupplierIds(supplierIds);
  const supplierFilter = ids.length
    ? ` AND c.id IN (${ids.map(() => '?').join(',')})`
    : '';
  const supplierParams = ids;
  const unlinkedFlag = includeUnlinkedPayments ? 1 : 0;

  const rows = queryAll(`
    SELECT c.id, c.name,
      (
        COALESCE(c.opening_balance, 0) + COALESCE((
          SELECT SUM(obl.amount)
          FROM opening_balance_lines obl
          JOIN documents d ON d.id = obl.document_id
          WHERE d.type = 'opening_balance' AND d.status = 'confirmed' AND d.branch_id = ?
            AND obl.counterparty_id = c.id AND obl.line_type = 'creditor'
            AND d.date < ?
        ), 0)
      ) AS base_opening,
      COALESCE((
        SELECT SUM(obl.amount)
        FROM opening_balance_lines obl
        JOIN documents d ON d.id = obl.document_id
        WHERE d.type = 'opening_balance' AND d.status = 'confirmed' AND d.branch_id = ?
          AND obl.counterparty_id = c.id AND obl.line_type = 'creditor'
          AND d.date >= ? AND d.date <= ?
      ), 0) AS ob_period,
      COALESCE((
        SELECT SUM(d.total_amount)
        FROM documents d
        WHERE d.counterparty_id = c.id AND d.type = 'prihod' AND d.status = 'confirmed'
          AND d.branch_id = ? AND d.date < ?
      ), 0) AS prihod_before,
      COALESCE((
        SELECT SUM(d.total_amount)
        FROM documents d
        WHERE d.counterparty_id = c.id AND d.type = 'return_supplier' AND d.status = 'confirmed'
          AND d.branch_id = ? AND d.date < ?
      ), 0) AS return_before,
      COALESCE((
        SELECT SUM(p.amount)
        FROM payments p
        LEFT JOIN documents d ON d.id = p.document_id
        WHERE (p.branch_id = ? OR (p.branch_id IS NULL AND ? = ?))
          AND p.type = 'supplier_payment' AND p.date < ?
          AND (
            (
              p.document_id IS NOT NULL
              AND d.id IS NOT NULL
              AND d.status = 'confirmed'
              AND d.type = 'prihod'
              AND d.counterparty_id = c.id
            )
            OR (
              ? = 1
              AND p.document_id IS NULL
              AND p.counterparty_id = c.id
            )
          )
      ), 0) AS paid_before,
      COALESCE((
        SELECT SUM(d.total_amount)
        FROM documents d
        WHERE d.counterparty_id = c.id AND d.type = 'prihod' AND d.status = 'confirmed'
          AND d.branch_id = ? AND d.date >= ? AND d.date <= ?
      ), 0) AS prihod_period,
      COALESCE((
        SELECT SUM(d.total_amount)
        FROM documents d
        WHERE d.counterparty_id = c.id AND d.type = 'return_supplier' AND d.status = 'confirmed'
          AND d.branch_id = ? AND d.date >= ? AND d.date <= ?
      ), 0) AS return_period,
      COALESCE((
        SELECT SUM(p.amount)
        FROM payments p
        LEFT JOIN documents d ON d.id = p.document_id
        WHERE (p.branch_id = ? OR (p.branch_id IS NULL AND ? = ?))
          AND p.type = 'supplier_payment'
          AND p.date >= ? AND p.date <= ?
          AND (
            (
              p.document_id IS NOT NULL
              AND d.id IS NOT NULL
              AND d.status = 'confirmed'
              AND d.type = 'prihod'
              AND d.counterparty_id = c.id
            )
            OR (
              ? = 1
              AND p.document_id IS NULL
              AND p.counterparty_id = c.id
            )
          )
      ), 0) AS paid_period,
      COALESCE((
        SELECT SUM(p.amount)
        FROM payments p
        WHERE (p.branch_id = ? OR (p.branch_id IS NULL AND ? = ?))
          AND p.type = 'other_income' AND p.document_id IS NULL AND p.counterparty_id = c.id
          AND ? = 1 AND p.date < ?
      ), 0) AS refund_before,
      COALESCE((
        SELECT SUM(p.amount)
        FROM payments p
        WHERE (p.branch_id = ? OR (p.branch_id IS NULL AND ? = ?))
          AND p.type = 'other_income' AND p.document_id IS NULL AND p.counterparty_id = c.id
          AND ? = 1 AND p.date >= ? AND p.date <= ?
      ), 0) AS refund_period
    FROM counterparties c
    WHERE c.branch_id = ? AND c.type = 'supplier'${supplierFilter}
    ORDER BY c.name
  `, [
    branchId, dateFrom,
    branchId, dateFrom, dateTo,
    branchId, dateFrom,
    branchId, dateFrom,
    branchId, branchId, DEFAULT_BRANCH_ID, dateFrom, unlinkedFlag,
    branchId, dateFrom, dateTo,
    branchId, dateFrom, dateTo,
    branchId, branchId, DEFAULT_BRANCH_ID, dateFrom, dateTo, unlinkedFlag,
    branchId, branchId, DEFAULT_BRANCH_ID, unlinkedFlag, dateFrom,
    branchId, branchId, DEFAULT_BRANCH_ID, unlinkedFlag, dateFrom, dateTo,
    branchId,
    ...supplierParams,
  ]);

  const mapped = rows.map((row) => {
    const openingDebt = (row.base_opening || 0)
      + (row.prihod_before || 0)
      - (row.return_before || 0)
      - (row.paid_before || 0)
      + (row.refund_before || 0);
    const prihodGross = row.prihod_period || 0;
    const returned = row.return_period || 0;
    const prihod = prihodGross - returned;
    const payment = (row.paid_period || 0) - (row.refund_period || 0);
    const saldoAdjust = row.ob_period || 0;
    const closingDebt = openingDebt + prihod - payment + saldoAdjust;
    return {
      id: row.id,
      name: row.name,
      opening_debt: openingDebt,
      prihod,
      payment,
      saldo_adjust: saldoAdjust,
      closing_debt: closingDebt,
    };
  });

  const filtered = mapped.filter((r) => (
    Math.abs(r.opening_debt) > 0.005
    || Math.abs(r.prihod) > 0.005
    || Math.abs(r.payment) > 0.005
    || Math.abs(r.saldo_adjust) > 0.005
    || Math.abs(r.closing_debt) > 0.005
  ));

  if (options.byFirm) {
    attachSupplierFirmBreakdown(branchId, dateFrom, dateTo, filtered, includeUnlinkedPayments);
  }

  const totals = filtered.reduce((acc, row) => ({
    opening_debt: acc.opening_debt + row.opening_debt,
    prihod: acc.prihod + row.prihod,
    payment: acc.payment + row.payment,
    saldo_adjust: acc.saldo_adjust + row.saldo_adjust,
    closing_debt: acc.closing_debt + row.closing_debt,
  }), { opening_debt: 0, prihod: 0, payment: 0, saldo_adjust: 0, closing_debt: 0 });

  return {
    date_from: dateFrom,
    date_to: dateTo,
    rows: filtered,
    totals,
    count: filtered.length,
  };
}

export function getStats(branchId = DEFAULT_BRANCH_ID) {
  const products = queryOne('SELECT COUNT(*) as c FROM products').c;
  const stock = queryOne(`
    SELECT COALESCE(SUM(pds.stock * pds.avg_cost), 0) as v
    FROM product_department_stock pds
    JOIN departments d ON d.id = pds.department_id
    WHERE d.branch_id = ?
  `, [branchId]).v;
  const prihod = queryOne(`
    SELECT COALESCE(SUM(total_amount), 0) as v FROM documents
    WHERE type='prihod' AND status='confirmed' AND branch_id = ?
  `, [branchId]).v;
  const rashod = queryOne(`
    SELECT COALESCE(SUM(total_amount), 0) as v FROM documents
    WHERE type='rashod' AND status='confirmed' AND branch_id = ?
  `, [branchId]).v;
  const docs = queryOne(
    'SELECT COUNT(*) as c FROM documents WHERE branch_id = ? OR from_branch_id = ? OR to_branch_id = ?',
    [branchId, branchId, branchId],
  ).c;

  const branchFilter = [branchId, branchId, branchId];

  const docsByType = queryAll(`
    SELECT type, COUNT(*) as count, COALESCE(SUM(total_amount), 0) as total
    FROM documents
    WHERE branch_id = ? OR from_branch_id = ? OR to_branch_id = ?
    GROUP BY type
  `, branchFilter);

  const docsByStatus = queryAll(`
    SELECT status, COUNT(*) as count
    FROM documents
    WHERE branch_id = ? OR from_branch_id = ? OR to_branch_id = ?
    GROUP BY status
  `, branchFilter);

  const monthlyActivity = queryAll(`
    SELECT strftime('%Y-%m', date) as month,
           COUNT(*) as count,
           COALESCE(SUM(total_amount), 0) as total
    FROM documents
    WHERE status = 'confirmed'
      AND (branch_id = ? OR from_branch_id = ? OR to_branch_id = ?)
      AND date >= date('now', 'start of month', '-5 months')
    GROUP BY 1
    ORDER BY 1 ASC
  `, branchFilter);

  const topProducts = queryAll(`
    SELECT p.id, p.name, p.unit,
           COALESCE(SUM(pds.stock), 0) as stock,
           CASE WHEN SUM(pds.stock) > 0
             THEN SUM(pds.stock * pds.avg_cost) / SUM(pds.stock)
             ELSE 0 END as price,
           COALESCE(SUM(pds.stock * pds.avg_cost), 0) as value
    FROM product_department_stock pds
    JOIN departments d ON d.id = pds.department_id AND d.branch_id = ?
    JOIN products p ON p.id = pds.product_id
    JOIN product_branches pb ON pb.product_id = p.id AND pb.branch_id = ? AND pb.visible = 1
    WHERE pds.stock > 0
    GROUP BY p.id, p.name, p.unit
    ORDER BY value DESC
    LIMIT 6
  `, [branchId, branchId]);

  const lowStock = queryAll(`
    SELECT p.name, p.unit, pbs.stock
    FROM product_branch_stock pbs
    JOIN products p ON p.id = pbs.product_id
    JOIN product_branches pb ON pb.product_id = p.id AND pb.branch_id = ? AND pb.visible = 1
    WHERE pbs.branch_id = ? AND pbs.stock > 0 AND pbs.stock <= 10
    ORDER BY pbs.stock ASC, p.name
    LIMIT 6
  `, [branchId, branchId]);

  const confirmedDocs = queryOne(`
    SELECT COUNT(*) as c FROM documents
    WHERE status = 'confirmed'
      AND (branch_id = ? OR from_branch_id = ? OR to_branch_id = ?)
  `, branchFilter).c;

  const draftDocs = queryOne(`
    SELECT COUNT(*) as c FROM documents
    WHERE status = 'draft'
      AND (branch_id = ? OR from_branch_id = ? OR to_branch_id = ?)
  `, branchFilter).c;

  return {
    products,
    stockValue: stock,
    prihodTotal: prihod,
    rashodTotal: rashod,
    documents: docs,
    confirmedDocs,
    draftDocs,
    branchId,
    docsByType,
    docsByStatus,
    monthlyActivity,
    topProducts,
    lowStock,
  };
}

function buildDateFilter(column, dateFrom, dateTo, params) {
  let sql = '';
  if (dateFrom) {
    sql += ` AND ${column} >= ?`;
    params.push(dateFrom);
  }
  if (dateTo) {
    sql += ` AND ${column} <= ?`;
    params.push(dateTo);
  }
  return sql;
}

/** Платежи только своего филиала (legacy NULL → только main). */
function paymentsBranchFilterSql(alias = 'p') {
  return `(${alias}.branch_id = ? OR (${alias}.branch_id IS NULL AND ? = ?))`;
}

function paymentsBranchFilterParams(branchId) {
  return [branchId, branchId, DEFAULT_BRANCH_ID];
}

/**
 * Отчёт по статьям кассы за период — строго в рамках branchId.
 * Статьи чужого филиала не подтягиваются (JOIN по ca.branch_id).
 */
export function getCashArticlesReport(branchId = DEFAULT_BRANCH_ID, dateFrom = null, dateTo = null) {
  const bid = branchId || DEFAULT_BRANCH_ID;
  // Порядок плейсхолдеров: JOIN ca.branch_id, затем фильтр payments.branch_id
  const params = [bid, ...paymentsBranchFilterParams(bid)];
  const dateFilter = buildDateFilter('p.date', dateFrom, dateTo, params);

  const rows = queryAll(`
    SELECT
      ca.id AS article_id,
      ca.code AS code,
      ca.name AS article_name,
      ca.direction AS article_direction,
      p.type AS payment_type,
      COUNT(*) AS ops_count,
      COALESCE(SUM(p.amount), 0) AS amount
    FROM payments p
    LEFT JOIN cash_articles ca
      ON ca.id = p.article_id
     AND ca.branch_id = ?
    WHERE ${paymentsBranchFilterSql('p')}
    ${dateFilter}
    GROUP BY ca.id, ca.code, ca.name, ca.direction, p.type
    ORDER BY amount DESC
  `, params);

  const incomeMap = new Map();
  const expenseMap = new Map();

  const bump = (map, key, row, direction) => {
    const prev = map.get(key) || {
      article_id: row.article_id || null,
      code: row.code || null,
      name: row.article_name || 'Без статьи',
      direction,
      ops_count: 0,
      amount: 0,
    };
    prev.ops_count += Number(row.ops_count) || 0;
    prev.amount += Number(row.amount) || 0;
    map.set(key, prev);
  };

  for (const row of rows) {
    let direction = row.article_direction;
    if (direction !== 'income' && direction !== 'expense') {
      direction = (row.payment_type === 'customer_income' || row.payment_type === 'other_income')
        ? 'income'
        : 'expense';
    }
    const key = row.article_id || `__none__:${direction}:${row.payment_type || ''}`;
    bump(direction === 'income' ? incomeMap : expenseMap, key, row, direction);
  }

  const sortItems = (items) => items.sort((a, b) => (b.amount - a.amount)
    || String(a.name).localeCompare(String(b.name), 'ru'));

  const incomeItems = sortItems([...incomeMap.values()]);
  const expenseItems = sortItems([...expenseMap.values()]);

  return {
    period: { date_from: dateFrom, date_to: dateTo },
    branch_id: bid,
    income: {
      total: incomeItems.reduce((s, r) => s + r.amount, 0),
      ops_count: incomeItems.reduce((s, r) => s + r.ops_count, 0),
      items: incomeItems,
    },
    expense: {
      total: expenseItems.reduce((s, r) => s + r.amount, 0),
      ops_count: expenseItems.reduce((s, r) => s + r.ops_count, 0),
      items: expenseItems,
    },
  };
}

/**
 * Выручка по источникам за период (для сверки и режима «по деньгам»).
 * Розничные продажи = «Расход» без контрагента или на «Клиента».
 */
export function getRevenueSourcesBreakdown(branchId = DEFAULT_BRANCH_ID, dateFrom = null, dateTo = null) {
  const bid = branchId || DEFAULT_BRANCH_ID;
  const source = getRevenueSource(bid);
  const retailId = getRetailClientId(bid);

  const cashParams = [...paymentsBranchFilterParams(bid)];
  const cashDate = buildDateFilter('p.date', dateFrom, dateTo, cashParams);
  const cashSales = Number(queryOne(`
    SELECT COALESCE(SUM(p.amount), 0) as v
    FROM payments p
    LEFT JOIN cash_articles ca ON ca.id = p.article_id
    WHERE ${paymentsBranchFilterSql('p')} AND p.type = 'other_income' AND ${SALES_ARTICLE_SQL}
    ${cashDate}
  `, cashParams)?.v) || 0;

  let channels = [];
  if (retailId) {
    const acqParams = [...paymentsBranchFilterParams(bid), retailId];
    const acqDate = buildDateFilter('p.date', dateFrom, dateTo, acqParams);
    channels = queryAll(`
      SELECT COALESCE(f.name, 'Без канала') as name, COALESCE(SUM(p.amount), 0) as amount
      FROM payments p
      LEFT JOIN counterparty_firms f ON f.id = p.firm_id
      WHERE ${paymentsBranchFilterSql('p')} AND p.type = 'customer_income'
        AND p.counterparty_id = ? AND p.document_id IS NULL
      ${acqDate}
      GROUP BY f.name
      ORDER BY amount DESC
    `, acqParams).map((r) => ({
      name: r.name,
      amount: Number(r.amount) || 0,
      inkasso: INKASSO_RE.test(String(r.name || '')),
    }));
  }
  const cards = channels.filter((c) => !c.inkasso).reduce((s, c) => s + c.amount, 0);
  const inkasso = channels.filter((c) => c.inkasso).reduce((s, c) => s + c.amount, 0);

  const retailCond = retailId ? '(d.counterparty_id IS NULL OR d.counterparty_id = ?)' : 'd.counterparty_id IS NULL';
  const docSplit = (type, extra = '') => {
    const params = retailId ? [retailId, bid] : [bid];
    const dateSql = buildDateFilter('d.date', dateFrom, dateTo, params);
    const row = queryOne(`
      SELECT
        COALESCE(SUM(CASE WHEN ${retailCond} THEN d.total_amount ELSE 0 END), 0) as retail,
        COALESCE(SUM(d.total_amount), 0) as total
      FROM documents d
      WHERE d.type = '${type}' AND d.status = 'confirmed' AND d.branch_id = ?
      ${extra}
      ${dateSql}
    `, params);
    const total = Number(row?.total) || 0;
    const retail = Number(row?.retail) || 0;
    return { retail, other: total - retail, total };
  };
  const rashod = docSplit('rashod', 'AND NOT EXISTS (SELECT 1 FROM shop_orders so WHERE so.document_id = d.id)');
  const returns = docSplit('return_customer');
  const dishes = docSplit('dish_sale').total;

  const moneyTotal = cashSales + cards + rashod.other - returns.other;
  const documentsTotal = rashod.total + dishes - returns.total;

  return {
    source,
    retail_client_id: retailId,
    cash_sales: cashSales,
    acquiring: { channels, cards, inkasso },
    rashod_retail: rashod.retail,
    rashod_other: rashod.other,
    dishes,
    returns_retail: returns.retail,
    returns_other: returns.other,
    money_total: moneyTotal,
    documents_total: documentsTotal,
  };
}

export function getPnLReport(branchId = DEFAULT_BRANCH_ID, dateFrom = null, dateTo = null) {
  const docParams = [branchId];
  const docDateFilter = buildDateFilter('d.date', dateFrom, dateTo, docParams);
  const excludeMyShopSales = `
    AND NOT EXISTS (SELECT 1 FROM shop_orders so WHERE so.document_id = d.id)
  `;

  const salesRow = queryOne(`
    SELECT COALESCE(SUM(d.total_amount), 0) as total, COUNT(*) as doc_count
    FROM documents d
    WHERE d.type = 'rashod' AND d.status = 'confirmed' AND d.branch_id = ?
    ${excludeMyShopSales}
    ${docDateFilter}
  `, docParams);

  const dishParams = [branchId];
  const dishDateFilter = buildDateFilter('d.date', dateFrom, dateTo, dishParams);
  const dishSalesRow = queryOne(`
    SELECT COALESCE(SUM(d.total_amount), 0) as total, COUNT(*) as doc_count
    FROM documents d
    WHERE d.type = 'dish_sale' AND d.status = 'confirmed' AND d.branch_id = ?
    ${dishDateFilter}
  `, dishParams);

  const returnParams = [branchId];
  const returnDateFilter = buildDateFilter('d.date', dateFrom, dateTo, returnParams);
  const returnsRow = queryOne(`
    SELECT COALESCE(SUM(d.total_amount), 0) as total, COUNT(*) as doc_count
    FROM documents d
    WHERE d.type = 'return_customer' AND d.status = 'confirmed' AND d.branch_id = ?
    ${returnDateFilter}
  `, returnParams);

  const revenueSources = getRevenueSourcesBreakdown(branchId, dateFrom, dateTo);

  const cogsParams = [branchId];
  const cogsDateFilter = buildDateFilter('d.date', dateFrom, dateTo, cogsParams);
  const cogsSalesRow = queryOne(`
    SELECT COALESCE(SUM(di.cost_amount), 0) as total,
      SUM(CASE WHEN COALESCE(di.cost_amount, 0) = 0 AND di.amount > 0 THEN 1 ELSE 0 END) as missing_cost_lines
    FROM document_items di
    JOIN documents d ON d.id = di.document_id
    WHERE d.type = 'rashod' AND d.status = 'confirmed' AND d.branch_id = ?
    ${excludeMyShopSales}
    ${cogsDateFilter}
  `, cogsParams);

  const cogsReturnParams = [branchId];
  const cogsReturnDateFilter = buildDateFilter('d.date', dateFrom, dateTo, cogsReturnParams);
  const cogsReturnsRow = queryOne(`
    SELECT COALESCE(SUM(di.cost_amount), 0) as total
    FROM document_items di
    JOIN documents d ON d.id = di.document_id
    WHERE d.type = 'return_customer' AND d.status = 'confirmed' AND d.branch_id = ?
    ${cogsReturnDateFilter}
  `, cogsReturnParams);

  const cogsDishParams = [branchId];
  const cogsDishDateFilter = buildDateFilter('d.date', dateFrom, dateTo, cogsDishParams);
  const cogsDishRow = queryOne(`
    SELECT COALESCE(SUM(di.cost_amount), 0) as total
    FROM document_items di
    JOIN documents d ON d.id = di.document_id
    WHERE d.type = 'dish_sale' AND d.status = 'confirmed' AND d.branch_id = ?
      AND di.item_role = 'sale'
    ${cogsDishDateFilter}
  `, cogsDishParams);

  const categoryParams = [branchId];
  const categoryDateFilter = buildDateFilter('d.date', dateFrom, dateTo, categoryParams);
  const categoryRows = queryAll(`
    SELECT
      COALESCE(pc.id, '') as category_id,
      COALESCE(pc.name, 'Без категории') as category_name,
      COALESCE(SUM(CASE
        WHEN d.type = 'rashod' THEN di.amount
        WHEN d.type = 'dish_sale' AND di.item_role = 'sale' THEN di.amount
        ELSE 0 END), 0)
        - COALESCE(SUM(CASE WHEN d.type = 'return_customer' THEN di.amount ELSE 0 END), 0) as revenue,
      COALESCE(SUM(CASE
        WHEN d.type = 'rashod' THEN di.cost_amount
        WHEN d.type = 'dish_sale' AND di.item_role = 'sale' THEN di.cost_amount
        ELSE 0 END), 0)
        - COALESCE(SUM(CASE WHEN d.type = 'return_customer' THEN di.cost_amount ELSE 0 END), 0) as cogs
    FROM document_items di
    JOIN documents d ON d.id = di.document_id
    JOIN products p ON p.id = di.product_id
    LEFT JOIN product_categories pc ON pc.id = p.category_id
    WHERE d.status = 'confirmed'
      AND d.branch_id = ?
      AND (
        d.type IN ('return_customer', 'dish_sale')
        OR (d.type = 'rashod' AND NOT EXISTS (SELECT 1 FROM shop_orders so WHERE so.document_id = d.id))
      )
      AND (d.type != 'dish_sale' OR di.item_role = 'sale')
    ${categoryDateFilter}
    GROUP BY pc.id, pc.name
    HAVING ABS(
      COALESCE(SUM(CASE
        WHEN d.type = 'rashod' THEN di.amount
        WHEN d.type = 'dish_sale' AND di.item_role = 'sale' THEN di.amount
        ELSE 0 END), 0)
        - COALESCE(SUM(CASE WHEN d.type = 'return_customer' THEN di.amount ELSE 0 END), 0)
    ) > 0.005 OR ABS(
      COALESCE(SUM(CASE
        WHEN d.type = 'rashod' THEN di.cost_amount
        WHEN d.type = 'dish_sale' AND di.item_role = 'sale' THEN di.cost_amount
        ELSE 0 END), 0)
        - COALESCE(SUM(CASE WHEN d.type = 'return_customer' THEN di.cost_amount ELSE 0 END), 0)
    ) > 0.005
    ORDER BY 3 DESC, category_name ASC
  `, categoryParams);

  const monthParams = [branchId];
  const monthDateFilter = buildDateFilter('d.date', dateFrom, dateTo, monthParams);
  const monthRows = queryAll(`
    SELECT
      strftime('%Y-%m', d.date) as month,
      COALESCE(SUM(CASE WHEN d.type = 'rashod' THEN d.total_amount ELSE 0 END), 0)
        + COALESCE(SUM(CASE WHEN d.type = 'dish_sale' THEN d.total_amount ELSE 0 END), 0)
        - COALESCE(SUM(CASE WHEN d.type = 'return_customer' THEN d.total_amount ELSE 0 END), 0) as revenue,
      COALESCE(SUM(CASE WHEN d.type = 'rashod' THEN di.cost_amount ELSE 0 END), 0)
        + COALESCE(SUM(CASE WHEN d.type = 'dish_sale' AND di.item_role = 'sale' THEN di.cost_amount ELSE 0 END), 0)
        - COALESCE(SUM(CASE WHEN d.type = 'return_customer' THEN di.cost_amount ELSE 0 END), 0) as cogs
    FROM documents d
    LEFT JOIN document_items di ON di.document_id = d.id
      AND (d.type != 'dish_sale' OR di.item_role = 'sale' OR di.item_role IS NULL)
    WHERE d.status = 'confirmed'
      AND d.branch_id = ?
      AND (
        d.type IN ('return_customer', 'dish_sale')
        OR (d.type = 'rashod' AND NOT EXISTS (SELECT 1 FROM shop_orders so WHERE so.document_id = d.id))
      )
    ${monthDateFilter}
    GROUP BY 1
    ORDER BY 1 ASC
  `, monthParams);

  const payParams = [branchId, ...paymentsBranchFilterParams(branchId)];
  const payDateFilter = buildDateFilter('p.date', dateFrom, dateTo, payParams);

  const expenseRows = queryAll(`
    SELECT ca.code, ca.name, COALESCE(SUM(p.amount), 0) as amount
    FROM payments p
    LEFT JOIN cash_articles ca ON ca.id = p.article_id AND ca.branch_id = ?
    WHERE ${paymentsBranchFilterSql('p')} AND p.type = 'other_expense'
    ${payDateFilter}
      AND (ca.code IS NULL OR ca.code != ?)
      AND NOT ${counterpartySettlementSql('client')}
      AND NOT EXISTS (SELECT 1 FROM payroll_ledger pl WHERE pl.payment_id = p.id)
      AND p.counter_branch_id IS NULL
    GROUP BY ca.id, ca.code, ca.name
    ORDER BY amount DESC, ca.name ASC
  `, [...payParams, PURCHASE_ARTICLE_CODE]);

  const incomeRows = queryAll(`
    SELECT ca.code, ca.name, COALESCE(SUM(p.amount), 0) as amount
    FROM payments p
    LEFT JOIN cash_articles ca ON ca.id = p.article_id AND ca.branch_id = ?
    WHERE ${paymentsBranchFilterSql('p')} AND p.type = 'other_income'
    ${payDateFilter}
      AND NOT ${counterpartySettlementSql('supplier')}
      AND NOT ${SALES_ARTICLE_SQL}
      AND p.counter_branch_id IS NULL
    GROUP BY ca.id, ca.code, ca.name
    ORDER BY amount DESC, ca.name ASC
  `, payParams);

  const invParams = [branchId];
  const invDateFilter = buildDateFilter('d.date', dateFrom, dateTo, invParams);
  const inventoryRow = queryOne(`
    SELECT
      COALESCE(SUM(CASE
        WHEN (CASE WHEN COALESCE(di.net_weight, 0) > 0 THEN di.net_weight * di.quantity ELSE di.quantity END)
             < COALESCE(di.book_qty, 0) THEN COALESCE(di.cost_amount, 0)
        ELSE 0 END), 0) as shortage,
      COALESCE(SUM(CASE
        WHEN (CASE WHEN COALESCE(di.net_weight, 0) > 0 THEN di.net_weight * di.quantity ELSE di.quantity END)
             > COALESCE(di.book_qty, 0) THEN COALESCE(di.cost_amount, 0)
        ELSE 0 END), 0) as surplus
    FROM documents d
    JOIN document_items di ON di.document_id = d.id
    WHERE d.type = 'inventory' AND d.status = 'confirmed' AND d.branch_id = ?
      AND COALESCE(d.inventory_coverage, 'partial') != 'remainder'
    ${invDateFilter}
  `, invParams);
  const inventoryShortage = Number(inventoryRow?.shortage) || 0;
  const inventorySurplus = Number(inventoryRow?.surplus) || 0;

  const remainderParams = [branchId];
  const remainderDateFilter = buildDateFilter('d.date', dateFrom, dateTo, remainderParams);
  const remainderRows = queryAll(`
    SELECT ca.id as article_id, ca.code, COALESCE(ca.name, 'Недостача') as name,
           COALESCE(SUM(di.cost_amount), 0) as amount
    FROM documents d
    JOIN document_items di ON di.document_id = d.id
    LEFT JOIN cash_articles ca ON ca.id = d.article_id
    WHERE d.type = 'inventory' AND d.status = 'confirmed' AND d.branch_id = ?
      AND d.inventory_coverage = 'remainder'
      AND di.quantity < COALESCE(di.book_qty, 0)
    ${remainderDateFilter}
    GROUP BY ca.id, ca.code, ca.name
    ORDER BY amount DESC, ca.name ASC
  `, remainderParams);
  const remainderShortage = remainderRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);

  // Зарплата по начислению: начисления ведомости — расход периода;
  // выплаты из ведомости (payroll_ledger.payment_id) — погашение долга, исключены выше.
  const payrollParams = [branchId];
  const payrollDateFilter = buildDateFilter('pl.date', dateFrom, dateTo, payrollParams);
  const payrollAccrued = Number(queryOne(`
    SELECT COALESCE(SUM(pl.amount), 0) as v
    FROM payroll_ledger pl
    WHERE pl.branch_id = ? AND pl.entry_type = 'accrual'
    ${payrollDateFilter}
  `, payrollParams)?.v) || 0;

  // Корректировки долга из НС («Долг на дату» + «Разницу в P&L»):
  // рост долга поставщику / падение долга клиента — расход, обратное — доход.
  const obParams = [branchId];
  const obDateFilter = buildDateFilter('d.date', dateFrom, dateTo, obParams);
  const obAdjustRows = queryAll(`
    SELECT ca.code, COALESCE(ca.name, 'Корректировка расчётов') as name,
      COALESCE(SUM(CASE WHEN obl.line_type = 'creditor' THEN obl.amount ELSE -obl.amount END), 0) as amount
    FROM documents d
    JOIN opening_balance_lines obl ON obl.document_id = d.id
    LEFT JOIN cash_articles ca ON ca.id = d.article_id
    WHERE d.type = 'opening_balance' AND d.status = 'confirmed' AND d.branch_id = ?
      AND d.article_id IS NOT NULL
      AND obl.balance_mode = 'set'
      AND obl.line_type IN ('creditor', 'debtor')
    ${obDateFilter}
    GROUP BY ca.id, ca.code, ca.name
  `, obParams).map((r) => ({ ...r, amount: Number(r.amount) || 0 }));
  const obAdjustExpenseRows = obAdjustRows.filter((r) => r.amount > 0.005);
  const obAdjustIncomeRows = obAdjustRows
    .filter((r) => r.amount < -0.005)
    .map((r) => ({ ...r, amount: -r.amount }));
  const obAdjustExpense = obAdjustExpenseRows.reduce((s, r) => s + r.amount, 0);
  const obAdjustIncome = obAdjustIncomeRows.reduce((s, r) => s + r.amount, 0);

  const sales = (salesRow?.total || 0) + (dishSalesRow?.total || 0);
  const returns = returnsRow?.total || 0;
  const revenueSource = revenueSources.source;
  const revenue = revenueSource === 'money' ? revenueSources.money_total : sales - returns;
  const cogs = (cogsSalesRow?.total || 0) + (cogsDishRow?.total || 0) - (cogsReturnsRow?.total || 0);
  const grossProfit = revenue - cogs;
  const grossMarginPct = revenue > 0 ? Math.round((grossProfit / revenue) * 10000) / 100 : 0;
  const operatingExpenses = expenseRows.reduce((s, r) => s + (r.amount || 0), 0)
    + inventoryShortage + remainderShortage + obAdjustExpense + payrollAccrued;
  const otherIncome = incomeRows.reduce((s, r) => s + (r.amount || 0), 0) + inventorySurplus + obAdjustIncome;
  const netProfit = grossProfit - operatingExpenses + otherIncome;
  const missingCostLines = cogsSalesRow?.missing_cost_lines || 0;

  return {
    period: { date_from: dateFrom, date_to: dateTo },
    method: 'accrual',
    revenue: {
      sales: salesRow?.total || 0,
      dishes: dishSalesRow?.total || 0,
      returns,
      doc_count: (salesRow?.doc_count || 0) + (dishSalesRow?.doc_count || 0),
      rashod_doc_count: salesRow?.doc_count || 0,
      dish_doc_count: dishSalesRow?.doc_count || 0,
      return_doc_count: returnsRow?.doc_count || 0,
      documents_total: sales - returns,
      source: revenueSource,
      sources: revenueSources,
      total: revenue,
    },
    cogs: {
      total: cogs,
      missing_cost_lines: missingCostLines,
    },
    gross_profit: grossProfit,
    gross_margin_pct: grossMarginPct,
    operating_expenses: {
      total: operatingExpenses,
      items: [
        ...expenseRows.map((r) => ({
          code: r.code || null,
          name: r.name || 'Без статьи',
          amount: r.amount || 0,
        })),
        ...remainderRows
          .filter((r) => (Number(r.amount) || 0) > 0)
          .map((r) => ({
            code: r.code || 'exp_shortage',
            name: r.name || 'Недостача',
            amount: Number(r.amount) || 0,
            source: 'inventory_remainder',
          })),
        ...(inventoryShortage > 0
          ? [{ code: 'inventory', name: 'Инвентаризация', amount: inventoryShortage, source: 'inventory' }]
          : []),
        ...(payrollAccrued > 0
          ? [{ code: 'exp_salary', name: 'Зарплата (начислено по ведомости)', amount: payrollAccrued, source: 'payroll_accrual' }]
          : []),
        ...obAdjustExpenseRows.map((r) => ({
          code: r.code || 'exp_supplier_adjust',
          name: r.name,
          amount: r.amount,
          source: 'debt_adjustment',
        })),
      ],
    },
    other_income: {
      total: otherIncome,
      items: [
        ...incomeRows.map((r) => ({
          code: r.code || null,
          name: r.name || 'Без статьи',
          amount: r.amount || 0,
        })),
        ...(inventorySurplus > 0
          ? [{ code: 'inventory', name: 'Инвентаризация', amount: inventorySurplus, source: 'inventory' }]
          : []),
        ...obAdjustIncomeRows.map((r) => ({
          code: r.code || 'exp_supplier_adjust',
          name: r.name,
          amount: r.amount,
          source: 'debt_adjustment',
        })),
      ],
    },
    by_category: categoryRows.map((row) => ({
      category_id: row.category_id || null,
      category_name: row.category_name,
      revenue: row.revenue || 0,
      cogs: row.cogs || 0,
      gross_profit: (row.revenue || 0) - (row.cogs || 0),
    })),
    by_month: monthRows.map((row) => ({
      month: row.month,
      revenue: row.revenue || 0,
      cogs: row.cogs || 0,
      gross_profit: (row.revenue || 0) - (row.cogs || 0),
    })),
    net_profit: netProfit,
    net_margin_pct: revenue > 0 ? Math.round((netProfit / revenue) * 10000) / 100 : 0,
    notes: missingCostLines > 0
      ? 'Часть продаж без сохранённой себестоимости (старые документы). COGS может быть занижен.'
      : null,
  };
}
