/**
 * Основа выручки в P&L (по филиалу), settings `revenue_source_{branchId}`:
 * - 'documents' (по умолчанию): выручка = «Расход» + «Продажа блюд» − возвраты;
 *   деньги в кассе/банке за продажи — только оплата, в P&L не идут.
 * - 'money': выручка = касса «Выручка» + эквайринг на розничного «Клиента» (кроме Инкассо)
 *   + «Расход» прочим клиентам (продажи в долг) − их возвраты. «Продажа блюд» и «Расход»
 *   на «Клиента» дают только себестоимость.
 */
import db from './db.js';
import { DEFAULT_BRANCH_ID } from './branches.js';

const { queryOne, run } = db;
export const REVENUE_SOURCES = ['documents', 'money'];

function key(branchId) {
  return `revenue_source_${branchId || DEFAULT_BRANCH_ID}`;
}

export function getRevenueSource(branchId = DEFAULT_BRANCH_ID) {
  const value = queryOne('SELECT value FROM settings WHERE key = ?', [key(branchId)])?.value;
  return REVENUE_SOURCES.includes(value) ? value : 'documents';
}

export function setRevenueSource(branchId = DEFAULT_BRANCH_ID, value) {
  if (!REVENUE_SOURCES.includes(value)) throw new Error('Неизвестная основа выручки');
  const k = key(branchId);
  if (queryOne('SELECT key FROM settings WHERE key = ?', [k])) {
    run("UPDATE settings SET value = ?, updated_at = datetime('now') WHERE key = ?", [value, k]);
  } else {
    run('INSERT INTO settings (key, value) VALUES (?, ?)', [k, value]);
  }
  return value;
}

/** Розничный клиент «Клиент» (эквайринг/инкассо) филиала, без создания. */
export function getRetailClientId(branchId = DEFAULT_BRANCH_ID) {
  return queryOne(
    `SELECT id FROM counterparties
     WHERE branch_id = ? AND type = 'client' AND TRIM(name) IN ('Клиент', 'клиент', 'КЛИЕНТ')
     ORDER BY created_at ASC LIMIT 1`,
    [branchId || DEFAULT_BRANCH_ID],
  )?.id || null;
}
