/**
 * Закрытие периода (после сверки): документы и оплаты с датой ≤ даты закрытия
 * нельзя проводить, отменять, править и удалять — ни одной роли, включая admin.
 * Админ может сдвинуть или снять дату закрытия. Черновики (без движения) не блокируются.
 * Хранится в settings: `period_lock_{branchId}` = 'YYYY-MM-DD'.
 */
import db from './db.js';
import { DEFAULT_BRANCH_ID } from './branches.js';

const { queryOne, run } = db;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function key(branchId) {
  return `period_lock_${branchId || DEFAULT_BRANCH_ID}`;
}

function formatRu(iso) {
  const [y, m, d] = String(iso).split('-');
  return `${d}.${m}.${y}`;
}

export function getPeriodLock(branchId = DEFAULT_BRANCH_ID) {
  const value = queryOne('SELECT value FROM settings WHERE key = ?', [key(branchId)])?.value || null;
  return value && DATE_RE.test(value) ? value : null;
}

export function setPeriodLock(branchId = DEFAULT_BRANCH_ID, date = null) {
  const k = key(branchId);
  if (!date) {
    run('DELETE FROM settings WHERE key = ?', [k]);
    return null;
  }
  const value = String(date).slice(0, 10);
  if (!DATE_RE.test(value)) throw new Error('Некорректная дата закрытия периода');
  const existing = queryOne('SELECT key FROM settings WHERE key = ?', [k]);
  if (existing) {
    run("UPDATE settings SET value = ?, updated_at = datetime('now') WHERE key = ?", [value, k]);
  } else {
    run('INSERT INTO settings (key, value) VALUES (?, ?)', [k, value]);
  }
  return value;
}

/** Бросает ошибку, если дата попадает в закрытый период филиала. */
export function assertPeriodOpen(branchId, ...dates) {
  const lock = getPeriodLock(branchId);
  if (!lock) return;
  for (const raw of dates) {
    if (!raw) continue;
    const date = String(raw).slice(0, 10);
    if (date <= lock) {
      const err = new Error(
        `Период по ${formatRu(lock)} закрыт (сверка). Операции с датой ${formatRu(date)} нельзя проводить, `
        + 'менять, отменять или удалять. Админ может изменить дату закрытия на странице «Начальное сальдо».',
      );
      err.status = 409;
      throw err;
    }
  }
}
