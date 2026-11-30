/**
 * «Пересчёт месяца»: одна сессия инвентаризации по всем отделам филиала на дату.
 * Сессия = документы `inventory` (не remainder, не отменённые) с этой датой — по одному на отдел.
 * Старт создаёт/открывает черновики (частичное покрытие) со всеми товарами отдела с остатком
 * (факт = учёт, `counted = 0`); с телефона факт вводится построчно (`saveCountLine`, автосохранение),
 * сводка отделы × товары + Excel заменяют тетрадь, «Провести все» проводит черновики по одному.
 */
import { v4 as uuidv4 } from 'uuid';
import * as XLSX from 'xlsx';
import db from '../db.js';
import { DEFAULT_BRANCH_ID } from '../branches.js';
import { assertDepartmentInBranch } from '../departments.js';
import { getDepartmentStockWithCost } from '../inventoryCost.js';
import { roundMoney, itemStockQty } from './documentCore.js';
import {
  applyInventoryBookSnapshot,
  getInventoryStockSnapshot,
  inventoryTotals,
} from './documentInventory.js';
import { createDocument, confirmDocument } from './documents.js';

const { queryAll, queryOne, run, transaction } = db;

const ZEROING_COMMENT = 'Обнуление остатка%';
const EPS = 1e-9;

function round3(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

function assertIsoDate(date) {
  const d = String(date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('Укажите дату пересчёта');
  return d;
}

function formatRuDate(iso) {
  const [y, m, d] = String(iso).split('-');
  return `${d}.${m}.${y}`;
}

function activeDepartments(branchId) {
  return queryAll(
    'SELECT id, name FROM departments WHERE branch_id = ? AND COALESCE(active, 1) = 1 ORDER BY name',
    [branchId],
  );
}

/** Документы сессии по отделам: draft приоритетнее, иначе последний. */
function sessionDocsByDepartment(branchId, date) {
  const rows = queryAll(`
    SELECT * FROM documents
    WHERE type = 'inventory' AND branch_id = ? AND date = ?
      AND status != 'cancelled'
      AND COALESCE(inventory_coverage, 'partial') != 'remainder'
      AND COALESCE(comment, '') NOT LIKE ?
    ORDER BY created_at ASC
  `, [branchId, date, ZEROING_COMMENT]);
  const map = new Map();
  for (const doc of rows) {
    const prev = map.get(doc.to_department_id);
    if (!prev || doc.status === 'draft' || prev.status !== 'draft') {
      map.set(doc.to_department_id, doc);
    }
  }
  return map;
}

/** Строка снимка остатка → строка черновика: факт = учёт. Штуки только если делится нацело. */
function snapshotToCountLine(row) {
  const book = Number(row.book_qty) || 0;
  const net = Number(row.net_weight) || 0;
  let quantity = book;
  let netWeight = null;
  if (net > 0) {
    const pieces = book / net;
    if (Math.abs(pieces - Math.round(pieces)) < 1e-6) {
      quantity = Math.round(pieces);
      netWeight = net;
    }
  }
  return {
    product_id: row.product_id,
    variant_id: row.variant_id || null,
    quantity,
    book_qty: book,
    net_weight: netWeight,
    unit_cost: Number(row.avg_cost) || Number(row.suggest_cost) || 0,
    counted: 0,
  };
}

function lineKey(item) {
  return `${item.product_id}:${item.variant_id || ''}`;
}

/**
 * Открыть пересчёт на дату: по каждому активному отделу — черновик инвентаризации
 * со всеми позициями с остатком. Уже начатый документ сессии не трогаем;
 * открытый черновик отдела на другую дату переносится на эту дату и дополняется.
 */
export function startMonthCount(branchId = DEFAULT_BRANCH_ID, payload = {}, userId = null) {
  const date = assertIsoDate(payload.date);
  const onlyIds = Array.isArray(payload.department_ids) && payload.department_ids.length
    ? new Set(payload.department_ids)
    : null;
  const session = sessionDocsByDepartment(branchId, date);
  const results = [];

  for (const dept of activeDepartments(branchId)) {
    if (onlyIds && !onlyIds.has(dept.id)) continue;
    const existing = session.get(dept.id);
    if (existing) {
      results.push({ department_id: dept.id, name: dept.name, status: 'exists', document_id: existing.id });
      continue;
    }
    const openDraft = queryOne(`
      SELECT * FROM documents
      WHERE type = 'inventory' AND status = 'draft' AND branch_id = ? AND to_department_id = ?
        AND COALESCE(inventory_coverage, 'partial') != 'remainder'
    `, [branchId, dept.id]);
    const snapshot = getInventoryStockSnapshot(dept.id, branchId).filter((r) => r.book_qty > EPS);
    let lines = snapshot.map(snapshotToCountLine);
    if (openDraft) {
      const present = new Set(queryAll(
        'SELECT product_id, variant_id FROM document_items WHERE document_id = ?',
        [openDraft.id],
      ).map(lineKey));
      lines = lines.filter((l) => !present.has(lineKey(l)));
      if (lines.length === 0) {
        run("UPDATE documents SET date = ?, updated_at = datetime('now') WHERE id = ?", [date, openDraft.id]);
        results.push({ department_id: dept.id, name: dept.name, status: 'moved', document_id: openDraft.id });
        continue;
      }
    } else if (lines.length === 0) {
      results.push({ department_id: dept.id, name: dept.name, status: 'empty', document_id: null });
      continue;
    }
    const doc = createDocument({
      type: 'inventory',
      date,
      to_department_id: dept.id,
      ...(openDraft ? {} : {
        inventory_coverage: 'partial',
        comment: `Пересчёт на ${formatRuDate(date)}`,
      }),
      status: 'draft',
      items: lines,
    }, userId, branchId);
    results.push({
      department_id: dept.id,
      name: dept.name,
      status: openDraft ? 'moved' : 'created',
      document_id: doc.id,
    });
  }
  return { date, results };
}

function loadDocItems(documentId) {
  return queryAll(`
    SELECT di.*, p.name AS product_name, p.unit AS unit, p.sku AS sku,
           pv.name AS variant_name, pc.name AS category_name
    FROM document_items di
    JOIN products p ON p.id = di.product_id
    LEFT JOIN product_variants pv ON pv.id = di.variant_id
    LEFT JOIN product_categories pc ON pc.id = p.category_id
    WHERE di.document_id = ?
    ORDER BY COALESCE(di.sort_order, 0) ASC, di.id ASC
  `, [documentId]);
}

function mapCountRow(item) {
  const factStock = itemStockQty(item);
  const book = Number(item.book_qty) || 0;
  const cost = Number(item.unit_cost) || Number(item.price) || 0;
  const diff = round3(factStock - book);
  const net = Number(item.net_weight) || 0;
  return {
    product_id: item.product_id,
    variant_id: item.variant_id || null,
    name: item.variant_name ? `${item.product_name} — ${item.variant_name}` : item.product_name,
    product_name: item.product_name,
    variant_name: item.variant_name || null,
    sku: item.sku || '',
    category: item.category_name || '',
    unit: item.unit || 'шт',
    net_weight: net > 0 ? net : null,
    quantity: Number(item.quantity) || 0,
    fact_stock: round3(factStock),
    book_qty: round3(book),
    diff,
    unit_cost: cost,
    diff_amount: roundMoney(diff * cost),
    fact_amount: roundMoney(factStock * cost),
    counted: item.counted ? 1 : 0,
  };
}

/** Строки документа сессии; у черновика учёт и себестоимость — живые (как при проведении). */
function sessionRows(doc) {
  const items = loadDocItems(doc.id);
  if (doc.status !== 'draft') return items.map(mapCountRow);
  return items.map((item) => livePricedRow(doc.to_department_id, item));
}

/** Живой учёт/себестоимость строки черновика; излишек без цены не роняет сводку — флаг needs_cost. */
function livePricedRow(departmentId, item) {
  try {
    const [priced] = applyInventoryBookSnapshot(departmentId, [item]);
    return mapCountRow(priced);
  } catch {
    const { stock } = getDepartmentStockWithCost(departmentId, item.product_id, item.variant_id || null);
    return { ...mapCountRow({ ...item, book_qty: Number(stock) || 0, unit_cost: 0, price: 0 }), needs_cost: true };
  }
}

function totalsOf(rows) {
  let shortage = 0;
  let surplus = 0;
  let factAmount = 0;
  let bookAmount = 0;
  for (const r of rows) {
    if (r.diff_amount < 0) shortage += -r.diff_amount;
    else surplus += r.diff_amount;
    factAmount += r.fact_amount;
    bookAmount += roundMoney(r.book_qty * r.unit_cost);
  }
  return {
    lines: rows.length,
    counted_lines: rows.filter((r) => r.counted).length,
    diff_lines: rows.filter((r) => Math.abs(r.diff) > EPS).length,
    shortage: roundMoney(shortage),
    surplus: roundMoney(surplus),
    net: roundMoney(surplus - shortage),
    fact_amount: roundMoney(factAmount),
    book_amount: roundMoney(bookAmount),
  };
}

/** Прошлый пересчёт отдела: последняя дата < date с проведённой инвентаризацией (без обнулений). */
function previousCount(branchId, departmentId, date) {
  const last = queryOne(`
    SELECT MAX(date) AS date FROM documents
    WHERE type = 'inventory' AND status = 'confirmed' AND branch_id = ? AND to_department_id = ?
      AND date < ? AND COALESCE(inventory_coverage, 'partial') != 'remainder'
      AND COALESCE(comment, '') NOT LIKE ?
  `, [branchId, departmentId, date, ZEROING_COMMENT]);
  if (!last?.date) return null;
  const docs = queryAll(`
    SELECT id FROM documents
    WHERE type = 'inventory' AND status = 'confirmed' AND branch_id = ? AND to_department_id = ?
      AND date = ? AND COALESCE(inventory_coverage, 'partial') != 'remainder'
      AND COALESCE(comment, '') NOT LIKE ?
  `, [branchId, departmentId, last.date, ZEROING_COMMENT]);
  const byKey = new Map();
  let shortage = 0;
  let surplus = 0;
  for (const d of docs) {
    for (const row of loadDocItems(d.id).map(mapCountRow)) {
      byKey.set(lineKey(row), { diff: row.diff, diff_amount: row.diff_amount });
      if (row.diff_amount < 0) shortage += -row.diff_amount;
      else surplus += row.diff_amount;
    }
    const rem = queryOne(`
      SELECT total_amount FROM documents
      WHERE source_document_id = ? AND inventory_coverage = 'remainder' AND status = 'confirmed'
    `, [d.id]);
    if (rem) shortage += Number(rem.total_amount) || 0;
  }
  return {
    date: last.date,
    shortage: roundMoney(shortage),
    surplus: roundMoney(surplus),
    net: roundMoney(surplus - shortage),
    byKey,
  };
}

/** Сводка сессии: отделы (прогресс, итоги, прошлый пересчёт) и строки отделы × товары. */
export function getMonthCountSummary(branchId = DEFAULT_BRANCH_ID, dateInput, { withRows = true } = {}) {
  const date = assertIsoDate(dateInput);
  const session = sessionDocsByDepartment(branchId, date);
  const departments = [];
  const rows = [];
  for (const dept of activeDepartments(branchId)) {
    const doc = session.get(dept.id) || null;
    const deptRows = doc ? sessionRows(doc) : [];
    const prev = previousCount(branchId, dept.id, date);
    const totals = totalsOf(deptRows);
    departments.push({
      department_id: dept.id,
      name: dept.name,
      document: doc ? { id: doc.id, number: doc.number, status: doc.status, date: doc.date } : null,
      ...totals,
      prev: prev ? { date: prev.date, shortage: prev.shortage, surplus: prev.surplus, net: prev.net } : null,
    });
    if (withRows) {
      for (const r of deptRows) {
        const p = prev?.byKey.get(lineKey(r));
        rows.push({
          department_id: dept.id,
          department_name: dept.name,
          document_id: doc.id,
          ...r,
          prev_diff: p ? p.diff : null,
          prev_diff_amount: p ? p.diff_amount : null,
        });
      }
    }
  }
  const sum = (key) => roundMoney(departments.reduce((s, d) => s + (Number(d[key]) || 0), 0));
  return {
    date,
    departments,
    rows: withRows ? rows : undefined,
    totals: {
      departments: departments.filter((d) => d.document).length,
      confirmed: departments.filter((d) => d.document?.status === 'confirmed').length,
      lines: departments.reduce((s, d) => s + d.lines, 0),
      counted_lines: departments.reduce((s, d) => s + d.counted_lines, 0),
      shortage: sum('shortage'),
      surplus: sum('surplus'),
      net: sum('net'),
      fact_amount: sum('fact_amount'),
      book_amount: sum('book_amount'),
    },
  };
}

function loadSessionDoc(branchId, documentId) {
  const doc = queryOne('SELECT * FROM documents WHERE id = ? AND branch_id = ?', [documentId, branchId]);
  if (!doc || doc.type !== 'inventory' || doc.inventory_coverage === 'remainder') {
    throw new Error('Документ инвентаризации не найден');
  }
  return doc;
}

/** Лист пересчёта отдела для телефона. */
export function getCountSheet(branchId = DEFAULT_BRANCH_ID, documentId) {
  const doc = loadSessionDoc(branchId, documentId);
  const dept = queryOne('SELECT id, name FROM departments WHERE id = ?', [doc.to_department_id]);
  const rows = sessionRows(doc);
  return {
    document: {
      id: doc.id,
      number: doc.number,
      status: doc.status,
      date: doc.date,
      department_id: doc.to_department_id,
      department_name: dept?.name || '',
    },
    rows,
    totals: totalsOf(rows),
  };
}

/**
 * Автосохранение одной строки черновика: факт (шт, при нетто — × нетто на склад), отметка «посчитано».
 * Товара нет в документе — добавляется с живым учётом/себестоимостью отдела.
 */
export function saveCountLine(branchId = DEFAULT_BRANCH_ID, payload = {}) {
  const doc = loadSessionDoc(branchId, payload.document_id);
  if (doc.status !== 'draft') throw new Error('Документ уже проведён — снимите проведение, чтобы править');
  const productId = payload.product_id;
  if (!productId) throw new Error('Укажите товар');
  const variantId = payload.variant_id || null;
  const quantity = Number(payload.quantity);
  if (!Number.isFinite(quantity) || quantity < 0) throw new Error('Факт не может быть отрицательным');
  const counted = payload.counted === undefined ? 1 : (payload.counted ? 1 : 0);

  const product = queryOne('SELECT id, net_weight FROM products WHERE id = ?', [productId]);
  if (!product) throw new Error('Товар не найден');
  if (variantId) {
    const v = queryOne('SELECT id FROM product_variants WHERE id = ? AND product_id = ?', [variantId, productId]);
    if (!v) throw new Error('Вариант не найден');
  }

  const existing = variantId
    ? queryOne('SELECT * FROM document_items WHERE document_id = ? AND product_id = ? AND variant_id = ?', [doc.id, productId, variantId])
    : queryOne(
      "SELECT * FROM document_items WHERE document_id = ? AND product_id = ? AND (variant_id IS NULL OR variant_id = '')",
      [doc.id, productId],
    );

  let netWeight;
  if (payload.net_weight !== undefined) {
    const n = Number(payload.net_weight);
    netWeight = Number.isFinite(n) && n > 0 ? n : null;
  } else if (existing) {
    netWeight = Number(existing.net_weight) > 0 ? Number(existing.net_weight) : null;
  } else {
    netWeight = null;
  }

  transaction(() => {
    if (existing) {
      const cost = Number(existing.unit_cost) || Number(existing.price) || 0;
      const amount = roundMoney(Math.abs(itemStockQty({ quantity, net_weight: netWeight }) - (Number(existing.book_qty) || 0)) * cost);
      run(
        'UPDATE document_items SET quantity = ?, net_weight = ?, counted = ?, amount = ?, cost_amount = ? WHERE id = ?',
        [quantity, netWeight, counted, amount, amount, existing.id],
      );
    } else {
      assertDepartmentInBranch(doc.to_department_id, branchId);
      const { stock, avgCost } = getDepartmentStockWithCost(doc.to_department_id, productId, variantId);
      const book = Number(stock) || 0;
      const cost = Number(avgCost) || 0;
      const amount = roundMoney(Math.abs(itemStockQty({ quantity, net_weight: netWeight }) - book) * cost);
      const maxSort = queryOne(
        'SELECT MAX(COALESCE(sort_order, 0)) AS m FROM document_items WHERE document_id = ?',
        [doc.id],
      );
      run(`
        INSERT INTO document_items (
          id, document_id, product_id, variant_id, quantity, price, amount,
          item_role, unit_cost, cost_amount, book_qty, net_weight, sort_order, counted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'input', ?, ?, ?, ?, ?, ?)
      `, [
        uuidv4(), doc.id, productId, variantId, quantity, cost, amount,
        cost, amount, book, netWeight, (Number(maxSort?.m) || 0) + 1, counted,
      ]);
    }
    const all = queryAll('SELECT * FROM document_items WHERE document_id = ?', [doc.id]);
    run(
      "UPDATE documents SET total_amount = ?, updated_at = datetime('now') WHERE id = ?",
      [inventoryTotals(all).net, doc.id],
    );
  });

  const row = loadDocItems(doc.id).find((i) => i.product_id === productId && (i.variant_id || null) === variantId);
  return livePricedRow(doc.to_department_id, row);
}

/** Провести все черновики сессии; каждый отдел — своя транзакция, ошибки собираются. */
export function confirmMonthCount(branchId = DEFAULT_BRANCH_ID, payload = {}, userId = null) {
  const date = assertIsoDate(payload.date);
  const session = sessionDocsByDepartment(branchId, date);
  const onlyIds = Array.isArray(payload.department_ids) && payload.department_ids.length
    ? new Set(payload.department_ids)
    : null;
  const names = new Map(activeDepartments(branchId).map((d) => [d.id, d.name]));
  const results = [];
  for (const [deptId, doc] of session) {
    if (onlyIds && !onlyIds.has(deptId)) continue;
    const name = names.get(deptId) || '';
    if (doc.status !== 'draft') {
      results.push({ department_id: deptId, name, document_id: doc.id, ok: true, skipped: true });
      continue;
    }
    try {
      confirmDocument(doc.id, userId);
      results.push({ department_id: deptId, name, document_id: doc.id, number: doc.number, ok: true });
    } catch (e) {
      results.push({ department_id: deptId, name, document_id: doc.id, number: doc.number, ok: false, error: e.message });
    }
  }
  return { date, results };
}

/** Excel (.xlsx): «Сводка» отделы × товары и «Отделы» — итоги и прошлый пересчёт. */
export function exportMonthCountXlsx(branchId = DEFAULT_BRANCH_ID, dateInput) {
  const summary = getMonthCountSummary(branchId, dateInput);
  const branch = queryOne('SELECT name FROM branches WHERE id = ?', [branchId]);
  const statusLabel = (d) => {
    if (!d.document) return 'не начат';
    return d.document.status === 'confirmed' ? 'проведён' : 'черновик';
  };

  const head = [
    'Отдел', 'Категория', 'Товар', 'Ед.', 'Учёт', 'Факт', 'Разница', 'Себест.',
    'Сумма разницы', 'Сумма факта', 'Посчитано', 'Прошлый пересчёт: разница', 'Прошлый: сумма',
  ];
  const lines = summary.rows.map((r) => [
    r.department_name, r.category, r.name, r.unit, r.book_qty, r.fact_stock, r.diff, r.unit_cost,
    r.diff_amount, r.fact_amount, r.counted ? 'да' : '', r.prev_diff ?? '', r.prev_diff_amount ?? '',
  ]);
  const t = summary.totals;
  const sheet1 = XLSX.utils.aoa_to_sheet([
    [`Пересчёт остатков на ${formatRuDate(summary.date)}${branch?.name ? ` — ${branch.name}` : ''}`],
    [],
    head,
    ...lines,
    [],
    ['Итого', '', '', '', '', '', '', '', t.net, t.fact_amount],
  ]);
  sheet1['!cols'] = [18, 16, 34, 6, 10, 10, 10, 11, 14, 14, 10, 14, 14].map((wch) => ({ wch }));

  const deptHead = [
    'Отдел', 'Документ', 'Статус', 'Позиций', 'Посчитано', 'С расхождением',
    'Недостача', 'Излишек', 'Итог (+излишек / −недостача)', 'Сумма факта',
    'Прошлый пересчёт', 'Прошлая недостача', 'Прошлый излишек',
  ];
  const deptLines = summary.departments.map((d) => [
    d.name, d.document?.number ? `№${d.document.number}` : '', statusLabel(d),
    d.lines, d.counted_lines, d.diff_lines, d.shortage, d.surplus, d.net, d.fact_amount,
    d.prev ? formatRuDate(d.prev.date) : '', d.prev?.shortage ?? '', d.prev?.surplus ?? '',
  ]);
  const sheet2 = XLSX.utils.aoa_to_sheet([
    deptHead,
    ...deptLines,
    [],
    ['Итого', '', '', t.lines, t.counted_lines, '', t.shortage, t.surplus, t.net, t.fact_amount],
  ]);
  sheet2['!cols'] = [20, 10, 11, 9, 10, 14, 12, 12, 16, 14, 14, 14, 14].map((wch) => ({ wch }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet1, 'Сводка');
  XLSX.utils.book_append_sheet(wb, sheet2, 'Отделы');
  return {
    buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }),
    filename: `pereschet-${summary.date}.xlsx`,
  };
}
