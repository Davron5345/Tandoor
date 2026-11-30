import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  api,
  formatDate,
  formatMoney,
  normalizeQuantityInput,
  parseQuantityInput,
  STATUS_LABELS,
} from '../api';
import { useToast } from '../components/Modal';
import { useAuth } from '../AuthContext';
import { useBranch } from '../BranchContext';
import BranchChip from '../components/BranchChip';
import ProductSelect from '../components/ProductSelect';
import { resolvePickFromProducts } from '../utils/productVariants';
import { hasPermission } from '../permissions';
import { todayLocalIso } from '../utils/date';
import { textMatchesSearch } from '../utils/searchNormalize';
import './InventoryMonth.css';

function fmtQty(n) {
  const v = Math.round((Number(n) || 0) * 1000) / 1000;
  return v.toLocaleString('ru-RU', { maximumFractionDigits: 3 });
}

function fmtSigned(n) {
  const v = Number(n) || 0;
  if (Math.abs(v) < 0.005) return '0';
  return `${v > 0 ? '+' : '−'}${formatMoney(Math.abs(v))}`;
}

function signedClass(n) {
  const v = Number(n) || 0;
  if (v < -0.005) return 'im-neg';
  if (v > 0.005) return 'im-pos';
  return '';
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/** Печатный бланк пересчёта отдела: товар / учёт / пустая графа «Факт». */
function writeBlank(win, { branchName, sheet }) {
  const { document: doc, rows } = sheet;
  const body = rows.map((r, idx) => `
    <tr>
      <td class="n">${idx + 1}</td>
      <td>${escapeHtml(r.name)}${r.category ? `<div class="c">${escapeHtml(r.category)}</div>` : ''}</td>
      <td class="u">${escapeHtml(r.net_weight ? `шт × ${fmtQty(r.net_weight)} ${r.unit}` : r.unit)}</td>
      <td class="q">${fmtQty(r.book_qty)}</td>
      <td class="f"></td>
      <td class="f"></td>
    </tr>`).join('');
  win.document.open();
  win.document.write(`<!doctype html><html><head><meta charset="utf-8">
<title>Бланк пересчёта — ${escapeHtml(doc.department_name)}</title>
<style>
  body { font: 12px/1.35 Arial, sans-serif; margin: 16px; color: #000; }
  h1 { font-size: 16px; margin: 0 0 4px; }
  .meta { margin-bottom: 10px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #000; padding: 5px 6px; vertical-align: top; }
  th { background: #eee; font-size: 11px; }
  .n { width: 28px; text-align: right; }
  .u { width: 90px; }
  .q { width: 70px; text-align: right; }
  .f { width: 90px; }
  .c { font-size: 10px; color: #555; }
  .sign { margin-top: 24px; display: flex; gap: 48px; }
  .sign div { flex: 1; border-top: 1px solid #000; padding-top: 4px; font-size: 11px; }
  @media print { body { margin: 0; } tr { page-break-inside: avoid; } }
</style></head><body>
<h1>Бланк пересчёта остатков</h1>
<div class="meta">${escapeHtml(branchName || '')} · Отдел: <b>${escapeHtml(doc.department_name)}</b> ·
Дата: <b>${formatDate(doc.date)}</b> · Документ №${escapeHtml(doc.number)}</div>
<table>
  <thead><tr><th>№</th><th>Товар</th><th>Ед.</th><th>Учёт</th><th>Факт</th><th>Примечание</th></tr></thead>
  <tbody>${body}</tbody>
</table>
<div class="sign"><div>Пересчитал (ФИО, подпись)</div><div>Материально ответственный</div></div>
<script>window.onload = () => window.print();</script>
</body></html>`);
  win.document.close();
}

/* ---------- Ввод факта по отделу (телефон) ---------- */

function CountSheet({ docId, onBack, show }) {
  const [sheet, setSheet] = useState(null);
  const [drafts, setDrafts] = useState({}); // key → строка ввода
  const [saving, setSaving] = useState({}); // key → 'saving' | 'saved' | 'error'
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('todo');
  const [products, setProducts] = useState([]);
  const [addPick, setAddPick] = useState('');
  // строки, которые трогали в этом проходе, не прячем из «Не посчитано» сразу после автосохранения
  const [touched, setTouched] = useState(() => new Set());
  const timers = useRef({});

  const load = useCallback(async () => {
    try {
      setSheet(await api.getInventoryCountSheet(docId));
    } catch (e) {
      show(e.message, 'error');
    }
  }, [docId, show]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => () => {
    Object.values(timers.current).forEach(clearTimeout);
  }, []);

  const readOnly = sheet?.document.status !== 'draft';
  const keyOf = (r) => `${r.product_id}:${r.variant_id || ''}`;

  const applyRow = useCallback((row) => {
    setSheet((prev) => {
      if (!prev) return prev;
      const k = `${row.product_id}:${row.variant_id || ''}`;
      const exists = prev.rows.some((r) => `${r.product_id}:${r.variant_id || ''}` === k);
      const rows = exists
        ? prev.rows.map((r) => (`${r.product_id}:${r.variant_id || ''}` === k ? row : r))
        : [...prev.rows, row];
      return { ...prev, rows };
    });
  }, []);

  const persist = useCallback(async (row, quantity, counted = true) => {
    const k = `${row.product_id}:${row.variant_id || ''}`;
    setSaving((s) => ({ ...s, [k]: 'saving' }));
    try {
      const saved = await api.saveInventoryCountLine({
        document_id: docId,
        product_id: row.product_id,
        variant_id: row.variant_id || null,
        quantity,
        counted,
      });
      applyRow(saved);
      setDrafts((d) => {
        const next = { ...d };
        delete next[k];
        return next;
      });
      setSaving((s) => ({ ...s, [k]: 'saved' }));
    } catch (e) {
      setSaving((s) => ({ ...s, [k]: 'error' }));
      show(e.message, 'error');
    }
  }, [docId, applyRow, show]);

  const onInput = (row, value) => {
    const k = keyOf(row);
    const norm = normalizeQuantityInput(value);
    setTouched((prev) => (prev.has(k) ? prev : new Set(prev).add(k)));
    setDrafts((d) => ({ ...d, [k]: norm }));
    clearTimeout(timers.current[k]);
    const qty = parseQuantityInput(norm);
    if (qty == null) return;
    timers.current[k] = setTimeout(() => persist(row, qty), 700);
  };

  const flush = (row) => {
    const k = keyOf(row);
    if (drafts[k] === undefined) return;
    clearTimeout(timers.current[k]);
    const qty = parseQuantityInput(drafts[k]);
    if (qty != null) persist(row, qty);
  };

  const changeFilter = (value) => {
    setTouched(new Set());
    setFilter(value);
  };

  const sameAsBook = (row) => {
    const qty = row.net_weight ? Math.round((row.book_qty / row.net_weight) * 1000) / 1000 : row.book_qty;
    persist(row, qty);
  };

  const ensureProducts = async () => {
    if (products.length) return;
    try {
      const res = await api.getProducts({ limit: 5000 });
      setProducts(Array.isArray(res) ? res : (res.items || []));
    } catch (e) {
      show(e.message, 'error');
    }
  };

  const onAddProduct = async (pick) => {
    setAddPick('');
    const { productId, variantId } = resolvePickFromProducts(products, pick);
    if (!productId) return;
    const exists = sheet.rows.find((r) => r.product_id === productId && (r.variant_id || null) === (variantId || null));
    if (exists) {
      setSearch(exists.name);
      setFilter('all');
      return;
    }
    await persist({ product_id: productId, variant_id: variantId }, 0, false);
    setFilter('all');
    show('Товар добавлен — введите факт');
  };

  const rows = useMemo(() => {
    if (!sheet) return [];
    return sheet.rows.filter((r) => {
      if (filter === 'todo' && r.counted && !touched.has(`${r.product_id}:${r.variant_id || ''}`)) return false;
      if (filter === 'diff' && Math.abs(r.diff) < 1e-9) return false;
      if (search && !textMatchesSearch(`${r.name} ${r.sku} ${r.category}`, search)) return false;
      return true;
    });
  }, [sheet, filter, search, touched]);

  if (!sheet) return <div className="im-sheet"><div className="im-empty">Загрузка…</div></div>;

  const counted = sheet.rows.filter((r) => r.counted).length;
  const total = sheet.rows.length;
  const shortage = sheet.rows.reduce((s, r) => s + (r.diff_amount < 0 ? -r.diff_amount : 0), 0);
  const surplus = sheet.rows.reduce((s, r) => s + (r.diff_amount > 0 ? r.diff_amount : 0), 0);

  return (
    <div className="im-sheet">
      <div className="im-sheet-bar">
        <button type="button" className="im-back" onClick={onBack} aria-label="Назад">←</button>
        <div className="im-sheet-title">
          <strong>{sheet.document.department_name}</strong>
          <span>№{sheet.document.number} · {formatDate(sheet.document.date)} · {STATUS_LABELS[sheet.document.status]}</span>
        </div>
        <div className="im-sheet-progress">{counted}/{total}</div>
      </div>
      <div className="im-progress"><div style={{ width: `${total ? (counted / total) * 100 : 0}%` }} /></div>

      <div className="im-sheet-tools">
        <input
          type="search"
          className="im-input im-search"
          placeholder="Поиск товара…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="im-chips" role="tablist">
          {[
            { v: 'todo', l: `Осталось (${total - counted})` },
            { v: 'all', l: 'Все' },
            { v: 'diff', l: 'Расхождения' },
          ].map((o) => (
            <button
              key={o.v}
              type="button"
              className={`im-chip${filter === o.v ? ' is-active' : ''}`}
              onClick={() => changeFilter(o.v)}
            >
              {o.l}
            </button>
          ))}
        </div>
        {!readOnly && (
          <div className="im-add" onFocusCapture={ensureProducts} onPointerDownCapture={ensureProducts}>
            <ProductSelect
              products={products}
              value={addPick}
              onChange={onAddProduct}
              placeholder="+ Нашёл товар, которого нет в списке"
              showPrice={false}
              sheet
            />
          </div>
        )}
      </div>

      <div className="im-lines">
        {rows.length === 0 && (
          <div className="im-empty">
            {filter === 'todo' && !search ? 'Всё посчитано ✓' : 'Ничего не найдено'}
          </div>
        )}
        {rows.map((r) => {
          const k = keyOf(r);
          const value = drafts[k] ?? String(r.quantity);
          const state = saving[k];
          const bookPieces = r.net_weight ? r.book_qty / r.net_weight : null;
          return (
            <div key={k} className={`im-line${r.counted ? ' is-counted' : ''}`}>
              <div className="im-line-name">
                <div className="im-line-title">{r.name}</div>
                <div className="im-line-meta">
                  Учёт: <b>{fmtQty(r.book_qty)} {r.unit}</b>
                  {bookPieces != null && <> ({fmtQty(bookPieces)} шт × {fmtQty(r.net_weight)})</>}
                  {r.category && <> · {r.category}</>}
                </div>
                {r.counted && Math.abs(r.diff) > 1e-9 ? (
                  <div className={`im-line-diff ${signedClass(r.diff)}`}>
                    {r.diff > 0 ? '+' : ''}{fmtQty(r.diff)} {r.unit} · {fmtSigned(r.diff_amount)}
                  </div>
                ) : null}
              </div>
              <div className="im-line-input">
                <input
                  type="text"
                  inputMode="decimal"
                  className="im-input im-fact"
                  value={value}
                  disabled={readOnly}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => onInput(r, e.target.value)}
                  onBlur={() => flush(r)}
                  aria-label={`Факт ${r.name}`}
                />
                <span className="im-fact-unit">{r.net_weight ? 'шт' : r.unit}</span>
                {!readOnly && !r.counted && (
                  <button type="button" className="im-same" onClick={() => sameAsBook(r)} title="Факт совпадает с учётом">
                    = учёт
                  </button>
                )}
                {state === 'saving' && <span className="im-state">…</span>}
                {state === 'saved' && r.counted ? <span className="im-state im-ok">✓</span> : null}
                {state === 'error' && <span className="im-state im-neg">!</span>}
              </div>
            </div>
          );
        })}
      </div>

      <div className="im-sheet-foot">
        <span>Недостача <b className="im-neg">{formatMoney(shortage)}</b></span>
        <span>Излишек <b className="im-pos">{formatMoney(surplus)}</b></span>
      </div>
    </div>
  );
}

/* ---------- Сводка отделы × товары ---------- */

function SummaryTable({ data }) {
  const [dept, setDept] = useState('');
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [search, setSearch] = useState('');
  const rows = useMemo(() => (data?.rows || []).filter((r) => {
    if (dept && r.department_id !== dept) return false;
    if (onlyDiff && Math.abs(r.diff) < 1e-9) return false;
    if (search && !textMatchesSearch(`${r.name} ${r.sku} ${r.category}`, search)) return false;
    return true;
  }), [data, dept, onlyDiff, search]);
  const total = rows.reduce((s, r) => s + r.diff_amount, 0);

  return (
    <div className="im-card">
      <div className="im-summary-tools">
        <select className="im-input" value={dept} onChange={(e) => setDept(e.target.value)}>
          <option value="">Все отделы</option>
          {(data?.departments || []).filter((d) => d.document).map((d) => (
            <option key={d.department_id} value={d.department_id}>{d.name}</option>
          ))}
        </select>
        <input
          type="search"
          className="im-input"
          placeholder="Поиск товара…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <label className="im-check">
          <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />
          Только расхождения
        </label>
      </div>
      <div className="im-table-wrap">
        <table className="im-summary-table">
          <thead>
            <tr>
              <th>Отдел</th>
              <th>Товар</th>
              <th className="num">Учёт</th>
              <th className="num">Факт</th>
              <th className="num">Разница</th>
              <th className="num">Сумма</th>
              <th className="num">Прошлый пересчёт</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={7} className="im-empty">Нет строк</td></tr>
            )}
            {rows.map((r) => (
              <tr key={`${r.department_id}:${r.product_id}:${r.variant_id || ''}`} className={r.counted ? '' : 'im-row-todo'}>
                <td>{r.department_name}</td>
                <td>
                  {r.name}
                  {!r.counted && <span className="im-badge">не посчитано</span>}
                  {r.needs_cost && <span className="im-badge im-badge-warn">нет себестоимости</span>}
                </td>
                <td className="num">{fmtQty(r.book_qty)} {r.unit}</td>
                <td className="num">{fmtQty(r.fact_stock)} {r.unit}</td>
                <td className={`num ${signedClass(r.diff)}`}>{r.diff > 0 ? '+' : ''}{fmtQty(r.diff)}</td>
                <td className={`num ${signedClass(r.diff_amount)}`}>{fmtSigned(r.diff_amount)}</td>
                <td className={`num ${signedClass(r.prev_diff_amount)}`}>
                  {r.prev_diff == null ? '—' : `${r.prev_diff > 0 ? '+' : ''}${fmtQty(r.prev_diff)} · ${fmtSigned(r.prev_diff_amount)}`}
                </td>
              </tr>
            ))}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr>
                <td colSpan={5}>Итого по строкам</td>
                <td className={`num ${signedClass(total)}`}>{fmtSigned(total)}</td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

/* ---------- Страница ---------- */

export default function InventoryMonth() {
  const { user } = useAuth();
  const { branchId, branchName } = useBranch();
  const { show, Toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const date = searchParams.get('date') || todayLocalIso();
  const docId = searchParams.get('doc') || '';
  const tab = searchParams.get('tab') || 'depts';
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [confirmReport, setConfirmReport] = useState(null);
  const canConfirm = hasPermission(user, 'documents.confirm');

  const setParam = useCallback((patch) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      Object.entries(patch).forEach(([k, v]) => {
        if (v) next.set(k, v);
        else next.delete(k);
      });
      return next;
    });
  }, [setSearchParams]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.getInventoryMonth(date, { rows: tab === 'summary' }));
    } catch (e) {
      show(e.message, 'error');
    } finally {
      setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, tab, branchId, show]);

  useEffect(() => {
    if (!docId) load();
  }, [load, docId]);

  const start = async () => {
    setBusy('start');
    try {
      const res = await api.startInventoryMonth(date);
      const created = res.results.filter((r) => r.status === 'created').length;
      const moved = res.results.filter((r) => r.status === 'moved').length;
      const empty = res.results.filter((r) => r.status === 'empty').length;
      show(`Открыто черновиков: ${created}${moved ? `, перенесено на дату: ${moved}` : ''}${empty ? `, без остатков: ${empty}` : ''}`);
      await load();
    } catch (e) {
      show(e.message, 'error');
    } finally {
      setBusy('');
    }
  };

  const confirmAll = async () => {
    const drafts = (data?.departments || []).filter((d) => d.document?.status === 'draft');
    const notCounted = drafts.reduce((s, d) => s + (d.lines - d.counted_lines), 0);
    const msg = [
      `Провести инвентаризацию по ${drafts.length} отделам на ${formatDate(date)}?`,
      notCounted ? `Непосчитанные строки (${notCounted}) пройдут как «факт = учёт».` : '',
      `Итог: ${fmtSigned(data.totals.net)}. Остатки и P&L изменятся.`,
    ].filter(Boolean).join('\n');
    if (!window.confirm(msg)) return;
    setBusy('confirm');
    try {
      const res = await api.confirmInventoryMonth(date);
      setConfirmReport(res.results.filter((r) => !r.skipped));
      const failed = res.results.filter((r) => !r.ok).length;
      show(failed ? `Не проведено отделов: ${failed}` : 'Все отделы проведены', failed ? 'error' : 'success');
      await load();
    } catch (e) {
      show(e.message, 'error');
    } finally {
      setBusy('');
    }
  };

  const exportXlsx = async () => {
    setBusy('xlsx');
    try {
      await api.downloadInventoryMonthXlsx(date);
    } catch (e) {
      show(e.message, 'error');
    } finally {
      setBusy('');
    }
  };

  const printBlank = async (documentId) => {
    const win = window.open('', '_blank');
    if (!win) {
      show('Разрешите всплывающие окна для печати', 'error');
      return;
    }
    win.document.write('<p style="font:14px Arial">Готовим бланк…</p>');
    try {
      const sheet = await api.getInventoryCountSheet(documentId);
      writeBlank(win, { branchName, sheet });
    } catch (e) {
      win.close();
      show(e.message, 'error');
    }
  };

  if (docId) {
    return (
      <div className="im-page">
        {Toast}
        <CountSheet docId={docId} show={show} onBack={() => setParam({ doc: '' })} />
      </div>
    );
  }

  const t = data?.totals;
  const draftCount = (data?.departments || []).filter((d) => d.document?.status === 'draft').length;
  const notStarted = (data?.departments || []).filter((d) => !d.document).length;

  return (
    <div className="im-page">
      {Toast}
      <div className="im-head">
        <div>
          <h1>Пересчёт месяца</h1>
          <p className="im-lead">Инвентаризация всех отделов на одну дату · <Link to="/inventory">все документы</Link></p>
          <BranchChip>{branchName}</BranchChip>
        </div>
      </div>

      <div className="im-toolbar">
        <label className="im-date">
          <span>Дата пересчёта</span>
          <input
            type="date"
            className="im-input"
            value={date}
            onChange={(e) => setParam({ date: e.target.value })}
          />
        </label>
        <div className="im-actions">
          {notStarted > 0 && (
            <button type="button" className="im-btn im-btn--primary" disabled={!!busy} onClick={start}>
              {busy === 'start' ? 'Открываем…' : `Начать пересчёт (${notStarted})`}
            </button>
          )}
          <button type="button" className="im-btn im-btn--outline" disabled={!!busy || !t?.departments} onClick={exportXlsx}>
            {busy === 'xlsx' ? 'Готовим…' : 'Excel'}
          </button>
          {canConfirm && draftCount > 0 && (
            <button type="button" className="im-btn im-btn--success" disabled={!!busy} onClick={confirmAll}>
              {busy === 'confirm' ? 'Проводим…' : `Провести все (${draftCount})`}
            </button>
          )}
        </div>
      </div>

      {t && (
        <div className="im-kpis">
          <div className="im-kpi"><span>Отделов</span><b>{t.departments} / {data.departments.length}</b><small>проведено {t.confirmed}</small></div>
          <div className="im-kpi"><span>Посчитано строк</span><b>{t.counted_lines} / {t.lines}</b></div>
          <div className="im-kpi"><span>Недостача</span><b className="im-neg">{formatMoney(t.shortage)}</b></div>
          <div className="im-kpi"><span>Излишек</span><b className="im-pos">{formatMoney(t.surplus)}</b></div>
          <div className="im-kpi"><span>Итог</span><b className={signedClass(t.net)}>{fmtSigned(t.net)}</b><small>факт {formatMoney(t.fact_amount)}</small></div>
        </div>
      )}

      {confirmReport && confirmReport.some((r) => !r.ok) && (
        <div className="alert alert-error im-report">
          <b>Не проведены:</b>
          <ul>
            {confirmReport.filter((r) => !r.ok).map((r) => <li key={r.department_id}>{r.name}: {r.error}</li>)}
          </ul>
        </div>
      )}

      <div className="im-tabs" role="tablist">
        <button type="button" className={`im-chip${tab === 'depts' ? ' is-active' : ''}`} onClick={() => setParam({ tab: '' })}>Отделы</button>
        <button type="button" className={`im-chip${tab === 'summary' ? ' is-active' : ''}`} onClick={() => setParam({ tab: 'summary' })}>Сводка по товарам</button>
      </div>

      {loading && !data && <div className="im-empty">Загрузка…</div>}

      {data && tab === 'summary' && <SummaryTable data={data} />}

      {data && tab === 'depts' && (
        <div className="im-depts">
          {data.departments.map((d) => {
            const pct = d.lines ? Math.round((d.counted_lines / d.lines) * 100) : 0;
            const status = d.document ? d.document.status : 'none';
            return (
              <div key={d.department_id} className={`im-dept im-dept--${status}`}>
                <div className="im-dept-head">
                  <strong>{d.name}</strong>
                  <span className={`im-status im-status--${status}`}>
                    {d.document ? `№${d.document.number} · ${STATUS_LABELS[status]}` : 'не начат'}
                  </span>
                </div>
                {d.document ? (
                  <>
                    <div className="im-progress"><div style={{ width: `${pct}%` }} /></div>
                    <div className="im-dept-stats">
                      <span>Посчитано {d.counted_lines} из {d.lines}</span>
                      {d.diff_lines > 0 && <span>расхождений {d.diff_lines}</span>}
                    </div>
                    <div className="im-dept-money">
                      <span>Недостача <b className="im-neg">{formatMoney(d.shortage)}</b></span>
                      <span>Излишек <b className="im-pos">{formatMoney(d.surplus)}</b></span>
                    </div>
                  </>
                ) : (
                  <div className="im-dept-stats">Нажмите «Начать пересчёт» — откроется черновик с остатками отдела</div>
                )}
                <div className="im-dept-prev">
                  {d.prev
                    ? <>Прошлый пересчёт {formatDate(d.prev.date)}: <b className={signedClass(d.prev.net)}>{fmtSigned(d.prev.net)}</b></>
                    : 'Прошлых пересчётов нет'}
                </div>
                {d.document && (
                  <div className="im-dept-actions">
                    <button type="button" className="im-btn im-btn--primary" onClick={() => setParam({ doc: d.document.id })}>
                      {status === 'draft' ? 'Считать' : 'Смотреть'}
                    </button>
                    <button type="button" className="im-btn im-btn--outline" onClick={() => printBlank(d.document.id)}>Бланк</button>
                    <Link className="im-btn im-btn--outline" to={`/inventory?open=${d.document.id}`}>Документ</Link>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
