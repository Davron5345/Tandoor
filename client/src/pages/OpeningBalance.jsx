import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  api, formatDate, formatMoney, formatPriceInput, parsePriceInput, normalizeQuantityInput, parseQuantityInput, STATUS_LABELS,
} from '../api';
import Modal, { useToast, ModalCancelButton } from '../components/Modal';
import { IconButton, IconEdit, IconEye, IconHistory, IconTrash } from '../components/ActionIcons';
import DocumentHistoryModal from '../components/DocumentHistoryModal';
import { useAuth } from '../AuthContext';
import { useBranch } from '../BranchContext';
import BranchChip from '../components/BranchChip';
import ProductSelect from '../components/ProductSelect';
import CounterpartySearchSelect from '../components/CounterpartySearchSelect';
import { encodeProductPick, resolvePickFromProducts } from '../utils/productVariants';
import { hasPermission } from '../permissions';
import { todayLocalIso } from '../utils/date';

const LINE_LABELS = {
  stock: 'Сальдо товаров',
  debtor: 'Клиенты нам должны',
  creditor: 'Долг поставщикам',
  cash: 'Сальдо кассы',
  bank: 'Сальдо банка',
};

const CREATE_DOC_OPTIONS = [
  { type: 'stock', label: 'Сальдо товаров', hint: 'Остатки товаров и материалов на складах на дату начала учёта' },
  { type: 'cash', label: 'Сальдо кассы', hint: 'Остаток наличных в кассе на дату документа' },
  { type: 'bank', label: 'Сальдо банка', hint: 'Остаток по каждому р/с на дату документа' },
  { type: 'debtor', label: 'Клиенты нам должны', hint: 'Сколько клиенты должны вам на дату начала учёта' },
  { type: 'creditor', label: 'Долг поставщикам', hint: 'Сколько вы должны поставщикам на дату начала учёта' },
];

const CREATE_MODAL_WIDE = new Set(['stock', 'debtor', 'creditor']);

function createModalTitle(type, docNumber) {
  const label = CREATE_DOC_OPTIONS.find((o) => o.type === type)?.label || 'Документ';
  return docNumber ? `${label} · №${docNumber}` : label;
}

function inferSingleLineType(doc) {
  const types = [...new Set((doc.lines || []).map((l) => l.line_type).filter(Boolean))];
  if (types.length === 1 && CREATE_DOC_OPTIONS.some((o) => o.type === types[0])) {
    return types[0];
  }
  return null;
}

function formFromObDoc(doc) {
  return {
    date: doc.date?.slice(0, 10) || todayLocalIso(),
    comment: doc.comment || '',
    status: doc.status,
    number: doc.number,
    lines: (doc.lines || []).map(mapObLineFromApi),
  };
}

/** Fallback названия в списке, если API ещё без `title`. */
function openingBalanceListTitle(doc) {
  if (doc?.title) return doc.title;
  const types = new Set((doc?.lines || []).map((l) => l.line_type));
  if (types.size === 0 && doc?.totals) {
    for (const opt of CREATE_DOC_OPTIONS) {
      if (Number(doc.totals[opt.type]) !== 0) types.add(opt.type);
    }
  }
  const parts = CREATE_DOC_OPTIONS
    .filter((o) => types.has(o.type))
    .map((o) => o.label);
  return parts.length ? parts.join(', ') : 'Начальное сальдо';
}

function createModalHint(type) {
  return CREATE_DOC_OPTIONS.find((o) => o.type === type)?.hint || '';
}

const SECTIONS = [
  {
    id: 'money',
    title: 'Деньги',
    hint: 'Остаток в кассе и на расчётном счёте на дату документа',
    types: ['cash', 'bank'],
    addLabel: '+ Касса / банк',
  },
  {
    id: 'debts',
    title: 'Задолженности',
    hint: 'Кто кому должен на момент начала учёта',
    types: ['debtor', 'creditor'],
    addLabel: '+ Контрагент',
  },
  {
    id: 'stock',
    title: 'Товары на складе',
    hint: 'Количество и себестоимость по каждому складу',
    types: ['stock'],
    addLabel: '+ Товар',
  },
];

const emptyLine = (lineType) => ({
  line_type: lineType,
  product_id: '',
  variant_id: null,
  department_id: '',
  counterparty_id: '',
  bank_account_id: '',
  quantity: 0,
  unit_cost: 0,
  amount: 0,
  comment: '',
  balance_mode: 'add',
  target_amount: null,
});

function mapObLineFromApi(l) {
  const isSet = l.balance_mode === 'set';
  const target = l.target_amount != null ? l.target_amount : l.amount;
  return {
    line_type: l.line_type,
    product_id: l.product_id || '',
    variant_id: l.variant_id || null,
    department_id: l.department_id || '',
    counterparty_id: l.counterparty_id || '',
    bank_account_id: l.bank_account_id || '',
    quantity: parseQuantityInput(l.quantity) ?? 0,
    unit_cost: l.unit_cost || 0,
    amount: isSet ? (target || 0) : (l.amount || 0),
    comment: l.comment || '',
    counterparty_name: l.counterparty_name || '',
    balance_mode: isSet ? 'set' : 'add',
    target_amount: isSet ? target : null,
    posted_amount: isSet ? (l.amount || 0) : null,
  };
}

const emptyDoc = {
  date: todayLocalIso(),
  comment: '',
  lines: [],
};

function formatQty(n) {
  const value = Number(n) || 0;
  if (Number.isInteger(value)) return String(value);
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 }).format(value);
}

function statusClass(status) {
  if (status === 'confirmed') return 'badge-confirmed';
  if (status === 'cancelled') return 'badge-cancelled';
  return 'badge-draft';
}

function lineBadgeClass(type) {
  return `ob-line-badge ob-line-badge-${type}`;
}

function asMoneyNumber(value) {
  const parsed = parsePriceInput(value);
  if (parsed != null) return parsed;
  return Number(value) || 0;
}

function asQtyNumber(value) {
  const parsed = parseQuantityInput(value);
  if (parsed != null) return parsed;
  return Number(value) || 0;
}

function lineTotal(line) {
  if (line.line_type === 'stock') {
    return asQtyNumber(line.quantity) * asMoneyNumber(line.unit_cost);
  }
  return asMoneyNumber(line.amount);
}

function serializeObLines(lines, { setDebtToday = false } = {}) {
  return (lines || []).filter((l) => {
    if (l.line_type === 'debtor' || l.line_type === 'creditor') return Boolean(l.counterparty_id);
    if (l.line_type === 'stock') return Boolean(l.product_id);
    if (l.line_type === 'bank') return Boolean(l.bank_account_id);
    return true;
  }).map((l) => {
    const quantity = asQtyNumber(l.quantity);
    const unit_cost = asMoneyNumber(l.unit_cost);
    const amount = l.line_type === 'stock'
      ? quantity * unit_cost
      : asMoneyNumber(l.amount);
    const isSet = setDebtToday && l.line_type === 'creditor';
    return {
      ...l,
      quantity,
      unit_cost,
      amount,
      balance_mode: isSet ? 'set' : 'add',
      target_amount: isSet ? amount : null,
    };
  });
}

function defaultNewDocLines(lineType) {
  if (lineType) return [emptyLine(lineType)];
  return [emptyLine('cash'), emptyLine('bank')];
}

function isCreateFormDirty(form, lineType) {
  if (form.comment?.trim()) return true;
  return form.lines.some((line) => {
    if (line.line_type !== lineType) return false;
    if (line.comment?.trim()) return true;
    if (line.line_type === 'stock') {
      return line.product_id || line.department_id || Number(line.quantity) > 0
        || asMoneyNumber(line.unit_cost) > 0;
    }
    if (line.line_type === 'debtor' || line.line_type === 'creditor') {
      return line.counterparty_id || asMoneyNumber(line.amount) > 0;
    }
    return asMoneyNumber(line.amount) > 0 || Boolean(line.bank_account_id);
  });
}

function CreateDocumentMenu({ onSelect, buttonClassName = 'btn btn-primary' }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (e) => {
      if (!rootRef.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (type) => {
    setOpen(false);
    onSelect(type);
  };

  return (
    <div className="ob-create-menu" ref={rootRef}>
      <button
        type="button"
        className={buttonClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        Создать документ
        <span className="ob-create-menu-caret" aria-hidden>▾</span>
      </button>
      {open && (
        <div className="ob-create-menu-list" role="menu">
          {CREATE_DOC_OPTIONS.map((opt) => (
            <button
              key={opt.type}
              type="button"
              role="menuitem"
              className="ob-create-menu-item"
              onClick={() => pick(opt.type)}
            >
              <span className="ob-create-menu-item-label">{opt.label}</span>
              <span className="ob-create-menu-item-hint">{opt.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function OpeningBalance() {
  const [view, setView] = useState('list');
  const [documents, setDocuments] = useState([]);
  const [summary, setSummary] = useState(null);
  const [form, setForm] = useState(emptyDoc);
  const [editId, setEditId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [departments, setDepartments] = useState([]);
  const [counterparties, setCounterparties] = useState([]);
  const [products, setProducts] = useState([]);
  const [bankAccounts, setBankAccounts] = useState([]);
  const [createModalType, setCreateModalType] = useState(null);
  const [createForm, setCreateForm] = useState(emptyDoc);
  const [createSaving, setCreateSaving] = useState(false);
  const [createModalReadOnly, setCreateModalReadOnly] = useState(false);
  const [historyDocId, setHistoryDocId] = useState(null);
  const { show, Toast } = useToast();
  const { user } = useAuth();
  const { branchId, branchName } = useBranch();
  const [searchParams, setSearchParams] = useSearchParams();
  const canEdit = hasPermission(user, 'opening_balance.edit');
  const isAdmin = user?.role === 'admin';
  const [setDebtToday, setSetDebtToday] = useState(false);
  const [pnlCorrection, setPnlCorrection] = useState(false);
  const [periodLock, setPeriodLockState] = useState(null);
  const [periodLockInput, setPeriodLockInput] = useState('');
  const [periodLockSaving, setPeriodLockSaving] = useState(false);
  const [legacyBalances, setLegacyBalances] = useState([]);
  const [legacyTransferring, setLegacyTransferring] = useState(false);
  const [debtPreview, setDebtPreview] = useState({});
  const openParamConsumed = useRef(null);

  const isReadOnly = !canEdit || (editId && form.status === 'confirmed');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [data, lock, legacy] = await Promise.all([
        api.getOpeningBalance(),
        api.getPeriodLock().catch(() => ({ locked_until: null })),
        api.getLegacyCounterpartyBalances().catch(() => ({ items: [] })),
      ]);
      setLegacyBalances(legacy?.items || []);
      setSummary(data.summary);
      setDocuments(data.documents || []);
      setPeriodLockState(lock?.locked_until || null);
      setPeriodLockInput(lock?.locked_until || '');
    } catch (e) {
      show(e.message, 'error');
    } finally {
      setLoading(false);
    }
  }, [branchId, show]);

  useEffect(() => { load(); }, [load]);

  const transferLegacyBalances = async () => {
    if (!window.confirm('Перенести старое сальдо из карточек контрагентов в проведённый документ «Начальное сальдо»? Суммы долгов не изменятся.')) return;
    setLegacyTransferring(true);
    try {
      const res = await api.transferLegacyCounterpartyBalances();
      show(`Создан документ №${res.document?.number || ''}: перенесено ${res.transferred}`, 'success');
      await load();
    } catch (e) {
      show(e.message, 'error');
    } finally {
      setLegacyTransferring(false);
    }
  };

  useEffect(() => {
    Promise.all([
      api.getDepartments({ active: '1' }),
      api.getCounterparties(),
      api.getProducts({ archived: '0' }),
      api.getBankAccounts({ active: '1' }).catch(() => []),
    ]).then(([depts, cps, prods, accounts]) => {
      setDepartments(depts);
      setCounterparties(cps);
      setProducts(Array.isArray(prods) ? prods : []);
      setBankAccounts(Array.isArray(accounts) ? accounts : []);
    }).catch(console.error);
  }, [branchId]);

  const previewLines = createModalType ? createForm.lines : form.lines;
  const previewDate = createModalType ? createForm.date : form.date;
  const previewExcludeId = editId || '';

  useEffect(() => {
    if (!setDebtToday || !isAdmin) {
      setDebtPreview({});
      return undefined;
    }
    const ids = [...new Set(
      (previewLines || [])
        .filter((l) => l.line_type === 'creditor' && l.counterparty_id)
        .map((l) => l.counterparty_id),
    )];
    if (ids.length === 0) {
      setDebtPreview({});
      return undefined;
    }
    let cancelled = false;
    Promise.all(ids.map((id) => (
      api.getOpeningBalanceCounterpartyDebt({
        counterparty_id: id,
        date: previewDate || todayLocalIso(),
        exclude_document_id: previewExcludeId || undefined,
      }).then((row) => [id, row]).catch(() => [id, null])
    ))).then((pairs) => {
      if (cancelled) return;
      const next = {};
      for (const [id, row] of pairs) {
        if (row) next[id] = row;
      }
      setDebtPreview(next);
    });
    return () => { cancelled = true; };
  }, [setDebtToday, isAdmin, previewLines, previewDate, previewExcludeId]);

  const openCreate = (lineType) => {
    setEditId(null);
    setCreateModalReadOnly(false);
    setCreateForm({
      ...emptyDoc,
      date: todayLocalIso(),
      lines: defaultNewDocLines(lineType),
    });
    setSetDebtToday(false);
    setPnlCorrection(false);
    setDebtPreview({});
    setCreateModalType(lineType);
  };

  const closeCreateModal = () => {
    setCreateModalType(null);
    setCreateForm(emptyDoc);
    setSetDebtToday(false);
    setPnlCorrection(false);
    setDebtPreview({});
    setCreateModalReadOnly(false);
    if (view !== 'edit') setEditId(null);
  };

  const fillCreateModalFromDoc = useCallback((doc, { readOnly = false } = {}) => {
    const type = inferSingleLineType(doc);
    if (!type) return false;
    const next = formFromObDoc(doc);
    setCreateForm(next);
    setSetDebtToday(isAdmin && next.lines.some((l) => l.balance_mode === 'set'));
    setPnlCorrection(Boolean(doc.pnl_correction));
    setDebtPreview({});
    setEditId(doc.id);
    setCreateModalReadOnly(!!readOnly);
    setCreateModalType(type);
    setView('list');
    return true;
  }, [isAdmin]);

  /** «Долг на дату»: дата документа = дата сверки (по умолчанию сегодня, можно изменить). */
  const toggleSetDebtToday = (checked) => {
    setSetDebtToday(checked);
    if (!checked) setPnlCorrection(false);
  };

  const savePeriodLock = async (value) => {
    if (value && !window.confirm(
      `Закрыть период по ${formatDate(value)}? Документы и оплаты с этой датой и раньше нельзя будет проводить, менять и удалять (никому, включая админа).`,
    )) return;
    setPeriodLockSaving(true);
    try {
      const res = await api.setPeriodLock(value || null);
      setPeriodLockState(res?.locked_until || null);
      setPeriodLockInput(res?.locked_until || '');
      show(res?.locked_until ? `Период закрыт по ${formatDate(res.locked_until)}` : 'Закрытие периода снято');
    } catch (e) {
      show(e.message, 'error');
    } finally {
      setPeriodLockSaving(false);
    }
  };

  const updateCreateLine = (index, patch) => {
    setCreateForm((f) => {
      const lines = [...f.lines];
      lines[index] = { ...lines[index], ...patch };
      if (lines[index].line_type === 'stock') {
        lines[index].amount = asQtyNumber(lines[index].quantity)
          * asMoneyNumber(lines[index].unit_cost);
      }
      return { ...f, lines };
    });
  };

  const addCreateLine = (lineType) => {
    setCreateForm((f) => ({ ...f, lines: [...f.lines, emptyLine(lineType)] }));
  };

  const removeCreateLine = (index) => {
    setCreateForm((f) => ({ ...f, lines: f.lines.filter((_, i) => i !== index) }));
  };

  const saveCreateModal = async (andConfirm = false) => {
    if (!canEdit || !createModalType || createModalReadOnly) return;
    if (!createForm.date) {
      show('Укажите дату документа', 'error');
      return;
    }
    const lines = serializeObLines(
      createForm.lines.filter((l) => l.line_type === createModalType),
      { setDebtToday: isAdmin && setDebtToday },
    );
    if (lines.length === 0) {
      show('Добавьте хотя бы одну строку', 'error');
      return;
    }
    setCreateSaving(true);
    try {
      const payload = {
        date: createForm.date,
        comment: createForm.comment,
        lines,
        pnl_correction: isAdmin && setDebtToday && pnlCorrection,
      };
      let doc;
      if (editId) {
        doc = await api.updateOpeningBalanceDocument(editId, payload);
      } else {
        doc = await api.createOpeningBalanceDocument(payload);
      }
      if (andConfirm) {
        await api.confirmOpeningBalanceDocument(doc.id);
        show('Документ проведён');
      } else {
        show('Черновик сохранён');
      }
      await load();
      closeCreateModal();
    } catch (e) {
      show(e.message, 'error');
    } finally {
      setCreateSaving(false);
    }
  };

  const openDoc = useCallback(async (id, { readOnly } = {}) => {
    try {
      const doc = await api.getOpeningBalanceDocument(id);
      const mapped = (doc.lines || []).map(mapObLineFromApi);
      const viewOnly = readOnly ?? (!canEdit || doc.status === 'confirmed');
      if (fillCreateModalFromDoc(doc, { readOnly: viewOnly })) {
        return;
      }
      setCreateModalType(null);
      setEditId(id);
      setForm({
        date: doc.date?.slice(0, 10) || todayLocalIso(),
        comment: doc.comment || '',
        status: doc.status,
        number: doc.number,
        lines: mapped,
      });
      setSetDebtToday(mapped.some((l) => l.balance_mode === 'set'));
      setPnlCorrection(Boolean(doc.pnl_correction));
      setView('edit');
    } catch (e) {
      show(e.message, 'error');
    }
  }, [show, canEdit, fillCreateModalFromDoc]);

  useEffect(() => {
    const openId = searchParams.get('open');
    if (!openId || loading || openParamConsumed.current === openId) return;
    openParamConsumed.current = openId;
    openDoc(openId);
    const next = new URLSearchParams(searchParams);
    next.delete('open');
    setSearchParams(next, { replace: true });
  }, [loading, searchParams, setSearchParams, openDoc]);

  /** Открыть на редактирование; проведённый — сначала снять проведение. */
  const editDoc = async (d) => {
    if (!canEdit) {
      await openDoc(d.id);
      return;
    }
    if (d.status === 'confirmed') {
      if (!window.confirm('Документ проведён. Отменить проведение и редактировать?')) return;
      try {
        await api.cancelOpeningBalanceDocument(d.id);
        show('Проведение отменено — можно править');
        await load();
      } catch (e) {
        show(e.message, 'error');
        return;
      }
    }
    await openDoc(d.id, { readOnly: false });
  };

  const addLine = (lineType) => {
    setForm((f) => ({ ...f, lines: [...f.lines, emptyLine(lineType)] }));
  };

  const addSectionLine = (section) => {
    if (section.id === 'money') {
      const hasCash = form.lines.some((l) => l.line_type === 'cash');
      addLine(hasCash ? 'bank' : 'cash');
      return;
    }
    if (section.id === 'debts') {
      addLine('debtor');
      return;
    }
    addLine('stock');
  };

  const updateLine = (index, patch) => {
    setForm((f) => {
      const lines = [...f.lines];
      lines[index] = { ...lines[index], ...patch };
      if (lines[index].line_type === 'stock') {
        lines[index].amount = asQtyNumber(lines[index].quantity)
          * asMoneyNumber(lines[index].unit_cost);
      }
      return { ...f, lines };
    });
  };

  const removeLine = (index) => {
    setForm((f) => ({ ...f, lines: f.lines.filter((_, i) => i !== index) }));
  };

  const docTotal = useMemo(
    () => form.lines.reduce((s, l) => s + lineTotal(l), 0),
    [form.lines],
  );

  const formTotals = useMemo(() => {
    const t = { stock: 0, debtor: 0, creditor: 0, cash: 0, bank: 0 };
    for (const line of form.lines) {
      t[line.line_type] = (t[line.line_type] || 0) + lineTotal(line);
    }
    return t;
  }, [form.lines]);

  const syncFormFromDoc = (doc) => {
    const mapped = (doc.lines || []).map(mapObLineFromApi);
    setForm({
      date: doc.date?.slice(0, 10),
      comment: doc.comment || '',
      status: doc.status,
      number: doc.number,
      lines: mapped,
    });
    setSetDebtToday(mapped.some((l) => l.balance_mode === 'set'));
  };

  const save = async (andConfirm = false) => {
    if (!canEdit) return;
    if (!form.date) {
      show('Укажите дату документа', 'error');
      return;
    }
    const lines = serializeObLines(form.lines, { setDebtToday: isAdmin && setDebtToday });
    if (lines.length === 0) {
      show('Добавьте хотя бы одну строку', 'error');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        date: form.date,
        comment: form.comment,
        pnl_correction: isAdmin && setDebtToday && pnlCorrection,
        lines,
      };
      let doc;
      if (editId) {
        doc = await api.updateOpeningBalanceDocument(editId, payload);
      } else {
        doc = await api.createOpeningBalanceDocument(payload);
        setEditId(doc.id);
      }
      if (andConfirm) {
        doc = await api.confirmOpeningBalanceDocument(doc.id);
        show('Документ проведён');
      } else {
        show('Черновик сохранён');
      }
      await load();
      syncFormFromDoc(doc);
    } catch (e) {
      show(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const cancelDoc = async () => {
    if (!editId || !window.confirm('Отменить проведение? Остатки товаров из документа будут обнулены.')) return;
    setSaving(true);
    try {
      const doc = await api.cancelOpeningBalanceDocument(editId);
      show('Проведение отменено — можно редактировать');
      await load();
      syncFormFromDoc(doc);
    } catch (e) {
      show(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const removeDoc = async (id) => {
    if (!window.confirm('Удалить черновик?')) return;
    try {
      await api.deleteOpeningBalanceDocument(id);
      show('Удалено');
      if (editId === id) {
        setView('list');
        setEditId(null);
      }
      await load();
    } catch (e) {
      show(e.message, 'error');
    }
  };

  const clients = counterparties.filter((c) => c.type === 'client');
  const suppliers = counterparties.filter((c) => c.type === 'supplier');
  const hasConfirmedDoc = documents.some((d) => d.status === 'confirmed');

  const renderLineRow = (line, index, ctx) => {
    const {
      isReadOnly: readOnly,
      onUpdate,
      onRemove,
      clientList,
      supplierList,
      bankAccountList = [],
      showSetDebt = false,
      debtById = {},
    } = ctx;
    const total = lineTotal(line);
    return (
      <tr key={`line-${index}`}>
        <td className="ob-line-type">
          <span className={lineBadgeClass(line.line_type)}>{LINE_LABELS[line.line_type]}</span>
        </td>
        <td className="ob-line-details">
          {line.line_type === 'stock' && (
            <div className="form-grid">
              <select
                value={line.department_id}
                disabled={readOnly}
                onChange={(e) => onUpdate(index, { department_id: e.target.value })}
              >
                <option value="">Склад…</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
              <ProductSelect
                products={products}
                value={encodeProductPick(line.product_id, line.variant_id)}
                disabled={readOnly}
                onChange={(pickValue) => {
                  const pick = resolvePickFromProducts(products, pickValue);
                  if (pick) {
                    onUpdate(index, { product_id: pick.product_id, variant_id: pick.variant_id });
                  }
                }}
              />
            </div>
          )}
          {(line.line_type === 'debtor' || line.line_type === 'creditor') && (
            readOnly ? (
              <span>
                {(line.line_type === 'debtor' ? clientList : supplierList)
                  .find((c) => c.id === line.counterparty_id)?.name
                  || line.counterparty_name
                  || '—'}
              </span>
            ) : (
              <CounterpartySearchSelect
                items={line.line_type === 'debtor' ? clientList : supplierList}
                value={line.counterparty_id || ''}
                onChange={(id) => onUpdate(index, { counterparty_id: id || '' })}
                placeholder={line.line_type === 'debtor' ? 'Найти клиента…' : 'Найти поставщика…'}
              />
            )
          )}
          {showSetDebt && line.line_type === 'creditor' && line.counterparty_id && debtById[line.counterparty_id] && (
            <div className="ob-debt-hint">
              Сейчас: {formatMoney(debtById[line.counterparty_id].balance)}
              {' · '}
              Корректировка:{' '}
              {formatMoney(asMoneyNumber(line.amount) - Number(debtById[line.counterparty_id].balance || 0))}
            </div>
          )}
          {showSetDebt && line.line_type === 'creditor' && line.posted_amount != null && readOnly && (
            <div className="ob-debt-hint">
              Проведена корректировка: {formatMoney(line.posted_amount)}
            </div>
          )}
          {line.line_type === 'cash' && (
            <span className="text-muted">Сумма на дату документа</span>
          )}
          {line.line_type === 'bank' && (
            readOnly ? (
              <span>
                {line.bank_account_name || '—'}
                {line.bank_account_number ? ` · ${line.bank_account_number}` : ''}
              </span>
            ) : (
              <select
                value={line.bank_account_id || ''}
                onChange={(e) => onUpdate(index, { bank_account_id: e.target.value })}
              >
                <option value="">Выберите счёт…</option>
                {bankAccountList.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {a.account_number}
                  </option>
                ))}
              </select>
            )
          )}
        </td>
        <td className="col-num">
          {line.line_type === 'stock' && !readOnly ? (
            <input
              type="text"
              inputMode="decimal"
              className="input-compact input-num"
              value={line.quantity}
              onChange={(e) => onUpdate(index, { quantity: normalizeQuantityInput(e.target.value) })}
            />
          ) : line.line_type === 'stock' ? formatQty(line.quantity) : '—'}
        </td>
        <td className="col-num">
          {!readOnly ? (
            <input
              type="text"
              inputMode="decimal"
              className="input-compact input-num"
              value={
                typeof (line.line_type === 'stock' ? line.unit_cost : line.amount) === 'string'
                  ? (line.line_type === 'stock' ? line.unit_cost : line.amount)
                  : formatPriceInput(line.line_type === 'stock' ? line.unit_cost : line.amount)
              }
              onChange={(e) => {
                const text = formatPriceInput(e.target.value);
                onUpdate(index, line.line_type === 'stock' ? { unit_cost: text } : { amount: text });
              }}
            />
          ) : formatMoney(line.line_type === 'stock' ? line.unit_cost : line.amount)}
        </td>
        <td className="col-num"><strong>{formatMoney(total)}</strong></td>
        {!readOnly && (
          <td>
            <button type="button" className="btn btn-sm btn-danger" onClick={() => onRemove(index)} aria-label="Удалить">×</button>
          </td>
        )}
      </tr>
    );
  };

  const editLineCtx = {
    isReadOnly,
    onUpdate: updateLine,
    onRemove: removeLine,
    clientList: clients,
    supplierList: suppliers,
    bankAccountList: bankAccounts,
    showSetDebt: isAdmin && setDebtToday,
    debtById: debtPreview,
  };

  const createLineCtx = {
    isReadOnly: createModalReadOnly,
    onUpdate: updateCreateLine,
    onRemove: removeCreateLine,
    clientList: clients,
    supplierList: suppliers,
    bankAccountList: bankAccounts,
    showSetDebt: isAdmin && setDebtToday,
    debtById: debtPreview,
  };

  const createModalLines = useMemo(
    () => createForm.lines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line.line_type === createModalType),
    [createForm.lines, createModalType],
  );

  const createModalTotal = useMemo(
    () => createModalLines.reduce((s, { line }) => s + lineTotal(line), 0),
    [createModalLines],
  );

  const createModalDirty = createModalType
    ? isCreateFormDirty(createForm, createModalType)
    : false;

  const renderCreateModalBody = () => {
    if (!createModalType) return null;
    const isMoney = createModalType === 'cash' || createModalType === 'bank';
    const moneyLineIndex = createForm.lines.findIndex((l) => l.line_type === createModalType);

    return (
      <div className="ob-create-modal">
        <p className="ob-create-modal-hint">{createModalHint(createModalType)}</p>
        <div className="opening-balance-doc-meta">
          <div className="form-group">
            <label>{isAdmin && setDebtToday ? 'Дата сверки *' : 'Дата начала учёта *'}</label>
            <input
              type="date"
              value={createForm.date}
              disabled={createModalReadOnly}
              onChange={(e) => setCreateForm({ ...createForm, date: e.target.value })}
            />
          </div>
          <div className="form-group">
            <label>Комментарий</label>
            <input
              value={createForm.comment}
              disabled={createModalReadOnly}
              onChange={(e) => setCreateForm({ ...createForm, comment: e.target.value })}
              placeholder="Необязательно"
            />
          </div>
          {isAdmin && createModalType === 'creditor' && (
            <label className="ob-set-debt-check">
              <input
                type="checkbox"
                checked={setDebtToday}
                disabled={createModalReadOnly}
                onChange={(e) => toggleSetDebtToday(e.target.checked)}
              />
              Долг на дату
              <span className="ob-set-debt-check-hint">
                Сумма — какой долг должен быть на дату сверки. Приходы и оплаты после неё считаются сверху.
              </span>
            </label>
          )}
          {isAdmin && setDebtToday && (
            <label className="ob-set-debt-check">
              <input
                type="checkbox"
                checked={pnlCorrection}
                disabled={createModalReadOnly}
                onChange={(e) => setPnlCorrection(e.target.checked)}
              />
              Разницу в P&L
              <span className="ob-set-debt-check-hint">
                Разница пойдёт в прибыль по статье «Корректировка расчётов с поставщиками»: долг вырос — расход, уменьшился — доход. Без галочки меняется только долг.
              </span>
            </label>
          )}
        </div>

        {isMoney ? (
          <div className="ob-create-modal-money">
            {createModalType === 'bank' ? (
              <>
                {createForm.lines
                  .map((line, index) => ({ line, index }))
                  .filter(({ line }) => line.line_type === 'bank')
                  .map(({ line, index }) => (
                    <div key={index} className="form-grid" style={{ marginBottom: 10 }}>
                      <div className="form-group">
                        <label>Счёт *</label>
                        <select
                          value={line.bank_account_id || ''}
                          disabled={createModalReadOnly}
                          onChange={(e) => updateCreateLine(index, { bank_account_id: e.target.value })}
                        >
                          <option value="">— выберите р/с —</option>
                          {bankAccounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name} · {a.account_number}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="form-group">
                        <label>Сумма *</label>
                        <input
                          type="text"
                          inputMode="decimal"
                          className="input-num"
                          value={typeof line.amount === 'string' ? line.amount : formatPriceInput(line.amount || 0)}
                          disabled={createModalReadOnly}
                          onChange={(e) => {
                            updateCreateLine(index, { amount: formatPriceInput(e.target.value) });
                          }}
                          placeholder="0,00"
                        />
                      </div>
                      {!createModalReadOnly && createForm.lines.filter((l) => l.line_type === 'bank').length > 1 && (
                        <div className="form-group">
                          <label>&nbsp;</label>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeCreateLine(index)}>
                            Удалить
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                {!createModalReadOnly && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => addCreateLine('bank')}>
                    + Счёт
                  </button>
                )}
                {bankAccounts.length === 0 && (
                  <p className="text-muted" style={{ marginTop: 8 }}>
                    Сначала создайте банковский счёт в разделе Банк.
                  </p>
                )}
              </>
            ) : (
              <div className="form-group">
                <label>Сумма *</label>
                <input
                  type="text"
                  inputMode="decimal"
                  className="input-num"
                  value={
                    typeof createForm.lines[moneyLineIndex]?.amount === 'string'
                      ? createForm.lines[moneyLineIndex].amount
                      : formatPriceInput(createForm.lines[moneyLineIndex]?.amount || 0)
                  }
                  disabled={createModalReadOnly}
                  onChange={(e) => {
                    updateCreateLine(moneyLineIndex, { amount: formatPriceInput(e.target.value) });
                  }}
                  placeholder="0,00"
                />
              </div>
            )}
            <div className="ob-create-modal-total">
              Итого: <strong>{formatMoney(createModalTotal)}</strong>
            </div>
          </div>
        ) : (
          <>
            <div className="ob-create-modal-table-head">
              <strong>{CREATE_DOC_OPTIONS.find((o) => o.type === createModalType)?.label}</strong>
              {!createModalReadOnly && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => addCreateLine(createModalType)}
                >
                  {createModalType === 'stock' ? '+ Товар' : '+ Контрагент'}
                </button>
              )}
            </div>
            {createModalLines.length === 0 ? (
              <div className="empty" style={{ padding: 20 }}>
                Нет строк — нажмите «{createModalType === 'stock' ? '+ Товар' : '+ Контрагент'}»
              </div>
            ) : (
              <div className="table-wrap">
                <table className="opening-balance-line-table">
                  <thead>
                    <tr>
                      <th>Тип</th>
                      <th>Детали</th>
                      <th className="col-num">Кол-во</th>
                      <th className="col-num">Сумма / цена</th>
                      <th className="col-num">Итого</th>
                      {!createModalReadOnly && <th></th>}
                    </tr>
                  </thead>
                  <tbody>
                    {createModalLines.map(({ line, index }) => renderLineRow(line, index, createLineCtx))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="ob-create-modal-total">
              Итого: <strong>{formatMoney(createModalTotal)}</strong>
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="opening-balance-page">
      {Toast}

      <div className="page-header">
        <h1>Начальное сальдо</h1>
        <div className="btn-group">
          <BranchChip>{branchName}</BranchChip>
          {canEdit && view === 'list' && (
            <CreateDocumentMenu onSelect={openCreate} />
          )}
          {view === 'edit' && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setView('list');
                setEditId(null);
                setSetDebtToday(false);
              }}
            >
              ← К списку
            </button>
          )}
        </div>
      </div>

      {view === 'list' && (
        <>
          {summary && (
            <div className="opening-balance-kpi">
              <div className="stat-card">
                <span className="label">Склад</span>
                <span className="value">{formatMoney(summary.stock?.value || 0)}</span>
              </div>
              <div className="stat-card debt-kpi-debtors">
                <span className="label">Дебиторская задолженность</span>
                <span className="value">{formatMoney(summary.debtors?.total || 0)}</span>
                {(summary.debtors?.overpaid || 0) > 0 && (
                  <span className="stock-kpi-hint">переплаты клиентов {formatMoney(summary.debtors.overpaid)}</span>
                )}
                {(summary.branches?.receivable || 0) > 0 && (
                  <span className="stock-kpi-hint">+ филиалы должны {formatMoney(summary.branches.receivable)}</span>
                )}
              </div>
              <div className="stat-card debt-kpi-creditors">
                <span className="label">Кредиторская задолженность</span>
                <span className="value">{formatMoney(summary.creditors?.total || 0)}</span>
                {(summary.creditors?.prepaid || 0) > 0 && (
                  <span className="stock-kpi-hint">авансы поставщикам {formatMoney(summary.creditors.prepaid)}</span>
                )}
                {(summary.payroll_debt || 0) > 0 && (
                  <span className="stock-kpi-hint">+ долг по зарплате {formatMoney(summary.payroll_debt)}</span>
                )}
                {(summary.branches?.payable || 0) > 0 && (
                  <span className="stock-kpi-hint">+ долг филиалам {formatMoney(summary.branches.payable)}</span>
                )}
              </div>
              <div className="stat-card">
                <span className="label">Касса</span>
                <span className="value">{formatMoney(summary.money?.current_cash || 0)}</span>
                <span className="stock-kpi-hint">
                  начало {formatMoney(summary.money?.opening_cash || 0)}
                  {summary.money?.cash_start_date ? ` · с ${formatDate(summary.money.cash_start_date)}` : ''}
                </span>
              </div>
              <div className="stat-card">
                <span className="label">Банк</span>
                <span className="value">{formatMoney(summary.money?.current_bank || 0)}</span>
                <span className="stock-kpi-hint">начало {formatMoney(summary.money?.opening_bank || 0)}</span>
              </div>
              <div className="stat-card ob-kpi-net">
                <span className="label">Чистая позиция</span>
                <span className="value">{formatMoney(summary.net_position || 0)}</span>
                {summary.money?.start_date ? (
                  <span className="stock-kpi-hint">учёт с {formatDate(summary.money.start_date)}</span>
                ) : (
                  <span className="stock-kpi-hint">проведите документ</span>
                )}
              </div>
            </div>
          )}

          {legacyBalances.length > 0 && (
            <div className="card ob-period-lock ob-legacy-balance">
              <div className="ob-period-lock-text">
                <strong>Старое сальдо в карточках контрагентов</strong>
                <span className="report-meta">
                  {`${legacyBalances.length} шт.: ${legacyBalances.slice(0, 3).map((r) => `${r.name} ${formatMoney(r.opening_balance)}`).join(', ')}${legacyBalances.length > 3 ? '…' : ''}. `}
                  Это поле больше не редактируется. Перенесите его в документ начального сальдо — долги не изменятся.
                </span>
              </div>
              {canEdit && (
                <div className="ob-period-lock-controls">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={legacyTransferring}
                    onClick={transferLegacyBalances}
                  >
                    Перенести в документ
                  </button>
                </div>
              )}
            </div>
          )}

          {(isAdmin || periodLock) && (
            <div className="card ob-period-lock">
              <div className="ob-period-lock-text">
                <strong>Закрытие периода</strong>
                <span className="report-meta">
                  {periodLock
                    ? `Закрыт по ${formatDate(periodLock)}: документы и оплаты с этой датой и раньше не проводятся, не меняются и не удаляются.`
                    : 'Период не закрыт. После сверки укажите дату — правки задним числом станут невозможны.'}
                </span>
              </div>
              {isAdmin && (
                <div className="ob-period-lock-controls">
                  <input
                    type="date"
                    value={periodLockInput}
                    disabled={periodLockSaving}
                    onChange={(e) => setPeriodLockInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={periodLockSaving || !periodLockInput || periodLockInput === periodLock}
                    onClick={() => savePeriodLock(periodLockInput)}
                  >
                    Закрыть по дату
                  </button>
                  {periodLock && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={periodLockSaving}
                      onClick={() => {
                        if (window.confirm('Снять закрытие периода? Снова можно будет менять старые документы.')) savePeriodLock(null);
                      }}
                    >
                      Снять
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {!loading && documents.length === 0 ? (
            <div className="card opening-balance-empty">
              <div className="opening-balance-empty-icon" aria-hidden>⚖️</div>
              <h2>Начните учёт с первого документа</h2>
              <p>
                Создайте документ начального сальдо с датой начала учёта. Укажите остатки в кассе и банке,
                долги контрагентов и товары на складе — после проведения сводка заполнится автоматически.
              </p>
              {canEdit && (
                <CreateDocumentMenu onSelect={openCreate} />
              )}
            </div>
          ) : (
            <div className="card">
              <div className="card-header">
                <strong>Документы</strong>
                <span className="report-meta">{loading ? 'Загрузка…' : `${documents.length} шт.`}</span>
              </div>
              {!hasConfirmedDoc && documents.length > 0 && (
                <div className="alert" style={{ margin: '12px 16px 0' }}>
                  Проведите документ — только после этого суммы попадут в отчёты и сводку.
                </div>
              )}
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>№</th>
                      <th>Название</th>
                      <th>Дата</th>
                      <th>Статус</th>
                      <th className="col-num">Касса</th>
                      <th className="col-num">Банк</th>
                      <th className="col-num">Склад</th>
                      <th className="col-num">Итого</th>
                      <th>Комментарий</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {documents.map((d) => (
                      <tr key={d.id}>
                        <td>{d.number}</td>
                        <td>
                          <strong>{d.title || openingBalanceListTitle(d)}</strong>
                        </td>
                        <td>{formatDate(d.date)}</td>
                        <td>
                          <span className={`badge ${statusClass(d.status)}`}>
                            {STATUS_LABELS[d.status] || d.status}
                          </span>
                        </td>
                        <td className="col-num">{formatMoney(d.totals?.cash || 0)}</td>
                        <td className="col-num">{formatMoney(d.totals?.bank || 0)}</td>
                        <td className="col-num">{formatMoney(d.totals?.stock || 0)}</td>
                        <td className="col-num"><strong>{formatMoney(d.total_amount)}</strong></td>
                        <td>{d.comment || '—'}</td>
                        <td>
                          <div className="btn-group">
                            {canEdit ? (
                              <>
                                <IconButton title="Редактировать" onClick={() => editDoc(d)}>
                                  <IconEdit />
                                </IconButton>
                                {d.status === 'confirmed' && (
                                  <IconButton title="Открыть" onClick={() => openDoc(d.id)}>
                                    <IconEye />
                                  </IconButton>
                                )}
                                {(d.status === 'draft' || d.status === 'cancelled') && (
                                  <IconButton title="Удалить" danger onClick={() => removeDoc(d.id)}>
                                    <IconTrash />
                                  </IconButton>
                                )}
                              </>
                            ) : (
                              <IconButton title="Открыть" onClick={() => openDoc(d.id)}>
                                <IconEye />
                              </IconButton>
                            )}
                            <IconButton title="История изменений" onClick={() => setHistoryDocId(d.id)}>
                              <IconHistory />
                            </IconButton>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {view === 'edit' && (
        <div className="opening-balance-sections">
          <div className="opening-balance-section">
            <div className="opening-balance-section-head">
              <div>
                <h3>{editId ? `Документ №${form.number || '…'}` : 'Создание документа начального сальдо'}</h3>
                <p>Дата документа определяет, с какого дня считаются операции кассы</p>
              </div>
              {form.status && (
                <span className={`badge ${statusClass(form.status)}`}>{STATUS_LABELS[form.status]}</span>
              )}
            </div>
            <div className="opening-balance-doc-meta">
              <div className="form-group">
                <label>{isAdmin && setDebtToday ? 'Дата сверки *' : 'Дата начала учёта *'}</label>
                <input
                  type="date"
                  value={form.date}
                  disabled={isReadOnly}
                  onChange={(e) => setForm({ ...form, date: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>Комментарий</label>
                <input
                  value={form.comment}
                  disabled={isReadOnly}
                  onChange={(e) => setForm({ ...form, comment: e.target.value })}
                  placeholder="Например: перенос из Excel, инвентаризация"
                />
              </div>
              {isAdmin && form.lines.some((l) => l.line_type === 'creditor') && (
                <label className="ob-set-debt-check">
                  <input
                    type="checkbox"
                    checked={setDebtToday}
                    disabled={isReadOnly}
                    onChange={(e) => toggleSetDebtToday(e.target.checked)}
                  />
                  Долг на дату
                  <span className="ob-set-debt-check-hint">
                    Сумма — какой долг должен быть на дату сверки.
                  </span>
                </label>
              )}
          {isAdmin && setDebtToday && (
            <label className="ob-set-debt-check">
              <input
                type="checkbox"
                checked={pnlCorrection}
                disabled={isReadOnly}
                onChange={(e) => setPnlCorrection(e.target.checked)}
              />
              Разницу в P&L
              <span className="ob-set-debt-check-hint">
                Разница пойдёт в прибыль по статье «Корректировка расчётов с поставщиками»: долг вырос — расход, уменьшился — доход. Без галочки меняется только долг.
              </span>
            </label>
          )}
            </div>
            <div className="opening-balance-doc-totals">
              <span>Касса: <strong>{formatMoney(formTotals.cash)}</strong></span>
              <span>Банк: <strong>{formatMoney(formTotals.bank)}</strong></span>
              <span>Дебиторская задолженность: <strong>{formatMoney(formTotals.debtor)}</strong></span>
              <span>Кредиторская задолженность: <strong>{formatMoney(formTotals.creditor)}</strong></span>
              <span>Склад: <strong>{formatMoney(formTotals.stock)}</strong></span>
              <span>Итого: <strong>{formatMoney(docTotal)}</strong></span>
            </div>
          </div>

          {SECTIONS.map((section) => {
            const indices = form.lines
              .map((line, index) => ({ line, index }))
              .filter(({ line }) => section.types.includes(line.line_type));
            return (
              <div key={section.id} className="opening-balance-section">
                <div className="opening-balance-section-head">
                  <div>
                    <h3>{section.title}</h3>
                    <p>{section.hint}</p>
                  </div>
                  {!isReadOnly && (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => addSectionLine(section)}>
                      {section.addLabel}
                    </button>
                  )}
                </div>
                {indices.length === 0 ? (
                  <div className="empty" style={{ padding: 20 }}>Нет строк — нажмите «{section.addLabel}»</div>
                ) : (
                  <div className="table-wrap">
                    <table className="opening-balance-line-table">
                      <thead>
                        <tr>
                          <th>Тип</th>
                          <th>Детали</th>
                          <th className="col-num">Кол-во</th>
                          <th className="col-num">Сумма / цена</th>
                          <th className="col-num">Итого</th>
                          {!isReadOnly && <th></th>}
                        </tr>
                      </thead>
                      <tbody>
                        {indices.map(({ line, index }) => renderLineRow(line, index, editLineCtx))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}

          {canEdit && (
            <div className="opening-balance-doc-actions">
              {form.status !== 'confirmed' && (
                <>
                  <button type="button" className="btn btn-primary" disabled={saving} onClick={() => save(false)}>
                    {saving ? 'Сохранение…' : 'Сохранить черновик'}
                  </button>
                  <button type="button" className="btn btn-prihod" disabled={saving} onClick={() => save(true)}>
                    Провести документ
                  </button>
                </>
              )}
              {form.status === 'confirmed' && (
                <button type="button" className="btn btn-danger" disabled={saving} onClick={cancelDoc}>
                  Отменить проведение
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {createModalType && (
        <Modal
          title={createModalTitle(createModalType, createForm.number)}
          wide={CREATE_MODAL_WIDE.has(createModalType)}
          className="modal-ob-create"
          dirty={!createModalReadOnly && createModalDirty}
          onClose={closeCreateModal}
          footer={createModalReadOnly ? (
            <ModalCancelButton />
          ) : (
            <>
              <ModalCancelButton />
              <button
                type="button"
                className="btn btn-primary"
                disabled={createSaving}
                onClick={() => saveCreateModal(false)}
              >
                {createSaving ? 'Сохранение…' : 'Сохранить черновик'}
              </button>
              <button
                type="button"
                className="btn btn-prihod"
                disabled={createSaving}
                onClick={() => saveCreateModal(true)}
              >
                Провести
              </button>
            </>
          )}
        >
          {renderCreateModalBody()}
        </Modal>
      )}
      {historyDocId && (
        <DocumentHistoryModal documentId={historyDocId} onClose={() => setHistoryDocId(null)} />
      )}
    </div>
  );
}
