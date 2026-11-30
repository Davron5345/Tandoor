import { v4 as uuidv4 } from 'uuid';
import db from '../db.js';
import { DEFAULT_BRANCH_ID, getBranch } from '../branches.js';
import { createPayment } from './payments.js';

const { queryAll, transaction } = db;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Сумма строки перемещения по себестоимости: складское кол-во (нетто×шт) × unit_cost при проведении. */
const TRANSFER_COST_SQL = `
  (CASE WHEN COALESCE(di.net_weight, 0) > 0 THEN di.net_weight * di.quantity ELSE di.quantity END)
  * COALESCE(di.unit_cost, 0)`;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Расчёты между филиалами (каждый филиал — отдельная фирма).
 * Отправили товар (межфилиальное перемещение, по себестоимости) → филиал-получатель нам должен;
 * получили → мы должны. Деньги — пара кассовых операций с `counter_branch_id` (вне P&L).
 * balance > 0 — нам должны, < 0 — мы должны.
 */
export function getInterBranchBalances(branchId = DEFAULT_BRANCH_ID, filters = {}) {
  const dateTo = filters.date_to && DATE_RE.test(filters.date_to) ? filters.date_to : null;
  const dateSql = (col) => (dateTo ? ` AND ${col} <= ?` : '');
  const dateParams = dateTo ? [dateTo] : [];

  const sentRows = queryAll(`
    SELECT d.to_branch_id AS other, COALESCE(SUM(${TRANSFER_COST_SQL}), 0) AS v, COUNT(DISTINCT d.id) AS docs
    FROM documents d
    JOIN document_items di ON di.document_id = d.id
    WHERE d.type = 'peremeshchenie' AND d.status = 'confirmed'
      AND COALESCE(d.from_branch_id, d.branch_id) = ?
      AND d.to_branch_id IS NOT NULL AND d.to_branch_id <> ?
      ${dateSql('d.date')}
    GROUP BY d.to_branch_id
  `, [branchId, branchId, ...dateParams]);

  const receivedRows = queryAll(`
    SELECT COALESCE(d.from_branch_id, d.branch_id) AS other, COALESCE(SUM(${TRANSFER_COST_SQL}), 0) AS v,
           COUNT(DISTINCT d.id) AS docs
    FROM documents d
    JOIN document_items di ON di.document_id = d.id
    WHERE d.type = 'peremeshchenie' AND d.status = 'confirmed'
      AND d.to_branch_id = ?
      AND COALESCE(d.from_branch_id, d.branch_id) <> ?
      ${dateSql('d.date')}
    GROUP BY COALESCE(d.from_branch_id, d.branch_id)
  `, [branchId, branchId, ...dateParams]);

  const payRows = queryAll(`
    SELECT p.counter_branch_id AS other,
      COALESCE(SUM(CASE WHEN p.type = 'other_expense' THEN p.amount ELSE 0 END), 0) AS paid,
      COALESCE(SUM(CASE WHEN p.type = 'other_income' THEN p.amount ELSE 0 END), 0) AS got
    FROM payments p
    WHERE p.counter_branch_id IS NOT NULL
      AND (p.branch_id = ? OR (p.branch_id IS NULL AND ? = ?))
      ${dateSql('p.date')}
    GROUP BY p.counter_branch_id
  `, [branchId, branchId, DEFAULT_BRANCH_ID, ...dateParams]);

  const byBranch = new Map();
  const row = (id) => {
    if (!byBranch.has(id)) {
      byBranch.set(id, { branch_id: id, sent: 0, received: 0, paid: 0, got: 0, sent_docs: 0, received_docs: 0 });
    }
    return byBranch.get(id);
  };
  for (const r of sentRows) { row(r.other).sent += Number(r.v) || 0; row(r.other).sent_docs += Number(r.docs) || 0; }
  for (const r of receivedRows) { row(r.other).received += Number(r.v) || 0; row(r.other).received_docs += Number(r.docs) || 0; }
  for (const r of payRows) { row(r.other).paid += Number(r.paid) || 0; row(r.other).got += Number(r.got) || 0; }

  const rows = [...byBranch.values()].map((r) => {
    const branch = getBranch(r.branch_id);
    const balance = r.sent - r.received + r.paid - r.got;
    return {
      ...r,
      branch_name: branch?.name || r.branch_id,
      sent: round2(r.sent),
      received: round2(r.received),
      paid: round2(r.paid),
      got: round2(r.got),
      balance: round2(balance),
    };
  }).sort((a, b) => String(a.branch_name).localeCompare(String(b.branch_name), 'ru'));

  const receivable = rows.reduce((s, r) => s + (r.balance > 0 ? r.balance : 0), 0);
  const payable = rows.reduce((s, r) => s + (r.balance < 0 ? -r.balance : 0), 0);
  return { rows, receivable: round2(receivable), payable: round2(payable) };
}

/**
 * Оплата между филиалами: payer платит receiver. Две кассовые операции (наличные) в одной транзакции:
 * у плательщика «прочий расход», у получателя «прочий доход», обе с `counter_branch_id` — не P&L.
 */
export function createInterBranchSettlement(data, userId = null) {
  const payer = String(data.payer_branch_id || '');
  const receiver = String(data.receiver_branch_id || '');
  const amount = round2(data.amount);
  const date = String(data.date || '').slice(0, 10);
  if (!payer || !receiver) throw new Error('Укажите оба филиала');
  if (payer === receiver) throw new Error('Филиалы должны отличаться');
  if (!getBranch(payer) || !getBranch(receiver)) throw new Error('Филиал не найден');
  if (!(amount > 0)) throw new Error('Укажите сумму больше нуля');
  if (!DATE_RE.test(date)) throw new Error('Укажите дату');

  const payerName = getBranch(payer).name;
  const receiverName = getBranch(receiver).name;
  const note = String(data.comment || '').trim();
  const ref = `ib:${uuidv4()}`;

  let out;
  let incoming;
  transaction(() => {
    out = createPayment({
      type: 'other_expense',
      amount,
      date,
      comment: `Оплата филиалу «${receiverName}»${note ? ` · ${note}` : ''}`,
      counter_branch_id: receiver,
      external_ref: ref,
    }, userId, payer, 'admin');
    incoming = createPayment({
      type: 'other_income',
      amount,
      date,
      comment: `Оплата от филиала «${payerName}»${note ? ` · ${note}` : ''}`,
      counter_branch_id: payer,
      external_ref: ref,
    }, userId, receiver, 'admin');
  });
  return { payer_payment: out, receiver_payment: incoming };
}

