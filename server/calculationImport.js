/**
 * Импорт калькуляций (рецептов блюд и полуфабрикатов) из Excel-шаблона.
 *
 * Лист «Калькуляции», одна строка = один ингредиент; название калькуляции пишется в первой строке
 * блока (последующие строки с пустым названием относятся к ней же):
 *   Калькуляция | Назначение (Блюдо / Полуфабрикат) | Выход | Ед. выхода | Ингредиент | Кол-во | Ед. | Комментарий
 *
 * Выходной товар (готовое блюдо или полуфабрикат) создаётся, если его нет. Ингредиент сразу
 * привязывается к товару справочника только при точном совпадении названия (или полуфабрикату из
 * того же файла); остальные строки сохраняются как «не сопоставлено» (`calculation_pending_lines`)
 * и сопоставляются вручную в карточке калькуляции. Пока они есть, продажа блюд и разделка
 * по калькуляции запрещены.
 */
import * as XLSX from 'xlsx';
import db from './db.js';
import { DEFAULT_BRANCH_ID } from './branches.js';
import { matchKey } from './telegramPrihodParser.js';
import { createProduct } from './services/products.js';
import {
  createCalculation,
  CALC_KIND_RAZDELKA,
  CALC_KIND_RECIPE,
} from './calculations.js';
import {
  CALC_INPUT_KINDS,
  DISH_OUTPUT_KINDS,
  PRODUCT_KIND_DISH,
  PRODUCT_KIND_SEMI,
  SEMI_OUTPUT_KINDS,
} from './productKinds.js';

const { queryAll } = db;

export const CALC_IMPORT_HEADERS = [
  'Калькуляция',
  'Назначение',
  'Выход',
  'Ед. выхода',
  'Ингредиент',
  'Кол-во',
  'Ед.',
  'Комментарий',
];

function parseNumber(value) {
  if (typeof value === 'number') return value;
  const n = Number(String(value ?? '').replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function parsePurpose(value) {
  const key = matchKey(value);
  if (!key) return CALC_KIND_RECIPE;
  if (key.startsWith('пол') || key.startsWith('п ф') || key.startsWith('пф') || key.includes('разделк')) {
    return CALC_KIND_RAZDELKA;
  }
  return CALC_KIND_RECIPE;
}

/** Строки листа → список калькуляций `{ name, kind, yield, yield_unit, comment, lines[] }`. */
export function parseCalculationRows(rows) {
  const calcs = [];
  let current = null;
  rows.forEach((row, idx) => {
    const cells = (row || []).map((c) => (c == null ? '' : c));
    const name = String(cells[0] || '').trim();
    if (idx === 0 && matchKey(name) === matchKey(CALC_IMPORT_HEADERS[0])) return;
    if (name) {
      current = {
        name,
        kind: parsePurpose(cells[1]),
        yield: parseNumber(cells[2]) || 1,
        yield_unit: String(cells[3] || '').trim(),
        comment: String(cells[7] || '').trim(),
        lines: [],
      };
      calcs.push(current);
    }
    const ingredient = String(cells[4] || '').trim();
    if (!current || !ingredient) return;
    const quantity = parseNumber(cells[5]);
    if (quantity <= 0) return;
    current.lines.push({ raw_name: ingredient, quantity, unit: String(cells[6] || '').trim() });
  });
  return calcs.filter((c) => c.lines.length > 0);
}

export function parseCalculationWorkbook(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = wb.SheetNames.find((n) => matchKey(n) === matchKey('Калькуляции')) || wb.SheetNames[0];
  if (!sheetName) throw new Error('В файле нет листов');
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, raw: true, defval: '' });
  const calcs = parseCalculationRows(rows);
  if (!calcs.length) throw new Error('В файле не найдено ни одной калькуляции с ингредиентами');
  return calcs;
}

/** Индекс товаров справочника по точному названию (и «товар вариант»); неоднозначные ключи отбрасываются. */
function buildProductIndex(kinds) {
  const rows = queryAll(`
    SELECT p.id as product_id, p.name as product_name, p.product_kind,
           pv.id as variant_id, pv.name as variant_name
    FROM products p
    LEFT JOIN product_variants pv ON pv.product_id = p.id AND COALESCE(pv.archived, 0) = 0
    WHERE COALESCE(p.archived, 0) = 0
  `).filter((r) => kinds.includes(r.product_kind || 'goods'));
  const index = new Map();
  const add = (key, value) => {
    if (!key) return;
    const prev = index.get(key);
    if (prev === undefined) index.set(key, value);
    else if (prev && (prev.product_id !== value.product_id || prev.variant_id !== value.variant_id)) {
      index.set(key, null);
    }
  };
  for (const r of rows) {
    if (r.variant_id) {
      add(matchKey(`${r.product_name} ${r.variant_name}`), { product_id: r.product_id, variant_id: r.variant_id });
    } else {
      add(matchKey(r.product_name), { product_id: r.product_id, variant_id: null });
    }
  }
  return index;
}

function findProductByName(name, kinds) {
  const key = matchKey(name);
  return queryAll(
    'SELECT id, name, product_kind FROM products WHERE COALESCE(archived, 0) = 0',
  ).find((p) => matchKey(p.name) === key && kinds.includes(p.product_kind || 'goods')) || null;
}

function anyProductWithName(name) {
  const key = matchKey(name);
  return queryAll('SELECT id, name, product_kind FROM products WHERE COALESCE(archived, 0) = 0')
    .find((p) => matchKey(p.name) === key) || null;
}

/**
 * Создаёт калькуляции из разобранного файла.
 * @returns {{ created: Array, skipped: Array }}
 */
export function importCalculations(calcs, branchId = DEFAULT_BRANCH_ID, { canCreateProducts = false } = {}) {
  const existingNames = new Set(
    queryAll('SELECT name FROM calculations WHERE branch_id = ?', [branchId]).map((c) => matchKey(c.name)),
  );
  const created = [];
  const skipped = [];
  // Полуфабрикаты первыми: их выход может быть ингредиентом блюд из того же файла.
  const ordered = [...calcs].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === CALC_KIND_RAZDELKA ? -1 : 1));
  const fileOutputs = new Map();

  for (const calc of ordered) {
    try {
      if (existingNames.has(matchKey(calc.name))) {
        skipped.push({ name: calc.name, reason: 'Калькуляция с таким названием уже есть' });
        continue;
      }
      const isRecipe = calc.kind === CALC_KIND_RECIPE;
      const outputKinds = isRecipe ? DISH_OUTPUT_KINDS : SEMI_OUTPUT_KINDS;
      const outputName = calc.name.replace(/\s*\((?:п\/ф|пф)\)\s*$/i, '').trim() || calc.name;
      let output = findProductByName(outputName, outputKinds);
      if (!output) {
        const clash = anyProductWithName(outputName);
        if (clash) {
          throw new Error(`Товар «${clash.name}» уже есть, но это не ${isRecipe ? 'готовое блюдо' : 'полуфабрикат'}`);
        }
        if (!canCreateProducts) {
          throw new Error(`Нет товара «${outputName}» — нужно право на создание товаров`);
        }
        output = createProduct({
          name: outputName,
          unit: calc.yield_unit || (isRecipe ? 'порц' : 'кг'),
          price: 0,
          product_kind: isRecipe ? PRODUCT_KIND_DISH : PRODUCT_KIND_SEMI,
          branch_id: branchId,
        });
      }

      const index = buildProductIndex(CALC_INPUT_KINDS);
      const sources = [];
      const pending = [];
      calc.lines.forEach((line, idx) => {
        const key = matchKey(line.raw_name);
        const fromFile = fileOutputs.get(key);
        const match = fromFile || index.get(key);
        if (match && match.product_id !== output.id) {
          sources.push({ product_id: match.product_id, variant_id: match.variant_id || null, quantity: line.quantity, sort_order: idx });
        } else {
          pending.push({ ...line, sort_order: idx });
        }
      });

      const result = createCalculation({
        name: calc.name,
        kind: calc.kind,
        comment: calc.comment,
        active: true,
        sources,
        pending_lines: pending,
        items: [{ product_id: output.id, variant_id: null, quantity: calc.yield || 1, price: 0 }],
      }, branchId);
      existingNames.add(matchKey(calc.name));
      fileOutputs.set(matchKey(calc.name), { product_id: output.id, variant_id: null });
      fileOutputs.set(matchKey(outputName), { product_id: output.id, variant_id: null });
      created.push({ id: result.id, name: calc.name, mapped: sources.length, pending: pending.length });
    } catch (e) {
      skipped.push({ name: calc.name, reason: e.message });
    }
  }
  return { created, skipped };
}

/** Пустой шаблон для загрузки калькуляций. */
export function buildCalculationTemplateXlsx() {
  const sheet = XLSX.utils.aoa_to_sheet([
    CALC_IMPORT_HEADERS,
    ['Ош', 'Блюдо', 1, 'порц', 'Гуруч', 0.143, 'кг', 'Норма на 1 порцию'],
    ['', '', '', '', 'Сабзи', 0.214, 'кг', ''],
    ['Кляр (п/ф)', 'Полуфабрикат', 1, 'кг', 'Темпурная мука', 0.4, 'кг', 'На 1 кг'],
  ]);
  sheet['!cols'] = [{ wch: 28 }, { wch: 14 }, { wch: 8 }, { wch: 10 }, { wch: 30 }, { wch: 10 }, { wch: 6 }, { wch: 30 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'Калькуляции');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
