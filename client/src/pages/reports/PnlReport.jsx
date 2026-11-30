import { useCallback, useEffect, useState } from 'react';
import { api, formatDate, formatMoney } from '../../api';
import { useBranch } from '../../BranchContext';
import { useAuth } from '../../AuthContext';
import BranchChip from '../../components/BranchChip';
import { todayLocalIso } from '../../utils/date';

function formatPct(n) {
  const value = Number(n) || 0;
  return `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(value)}%`;
}

export function PnlReport() {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return todayLocalIso(d);
  });
  const [dateTo, setDateTo] = useState(() => todayLocalIso());
  const { branchName, branchId } = useBranch();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [sourceSaving, setSourceSaving] = useState(false);

  const loadReport = useCallback(() => {
    setLoading(true);
    setLoadError('');
    const params = {};
    if (dateFrom) params.date_from = dateFrom;
    if (dateTo) params.date_to = dateTo;
    api.getPnLReport(params)
      .then(setReport)
      .catch((e) => {
        setLoadError(e.message || 'Не удалось загрузить отчёт');
        setReport(null);
      })
      .finally(() => setLoading(false));
  }, [dateFrom, dateTo]);

  useEffect(() => {
    loadReport();
  }, [branchId, loadReport]);

  const changeRevenueSource = async (source) => {
    if (!isAdmin || sourceSaving || report?.revenue?.source === source) return;
    setSourceSaving(true);
    try {
      await api.setRevenueSource(source);
      loadReport();
    } catch (e) {
      setLoadError(e.message || 'Не удалось сменить основу выручки');
    } finally {
      setSourceSaving(false);
    }
  };

  const src = report?.revenue?.sources || null;
  const moneyMode = report?.revenue?.source === 'money';

  const expenseItems = (report?.operating_expenses?.items || []).filter((item) => item.source !== 'inventory');
  const incomeItems = (report?.other_income?.items || []).filter((item) => item.source !== 'inventory');
  const inventoryExpense = (report?.operating_expenses?.items || []).find((item) => item.source === 'inventory');
  const inventoryIncome = (report?.other_income?.items || []).find((item) => item.source === 'inventory');

  return (
    <div className="pnl-report-page">
      <div className="page-header">
        <div>
          <h1>P&L — прибыли и убытки</h1>
          <p className="page-subtitle">
            {moneyMode
              ? 'Выручка по деньгам: касса «Выручка» + карты/эквайринг + продажи в долг'
              : 'Выручка по документам: «Расход» + «Продажа блюд»'}
          </p>
        </div>
        <BranchChip>{branchName}</BranchChip>
      </div>

      <div className="card report-filters-card">
        <div className="card-header report-toolbar">
          <div className="report-filters">
            <label>
              С
              <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
            </label>
            <label>
              По
              <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
            </label>
            <button type="button" className="btn btn-primary btn-sm" onClick={loadReport} disabled={loading}>
              {loading ? 'Загрузка…' : 'Обновить'}
            </button>
          </div>
        </div>
      </div>

      {loadError && <div className="alert alert-error">{loadError}</div>}

      {report && (
        <>
          {report.notes && (
            <div className="alert">{report.notes}</div>
          )}

          <div className="opening-balance-kpi pnl-report-kpi">
            <div className="stat-card">
              <span className="label">Выручка</span>
              <span className="value">{formatMoney(report.revenue.total)}</span>
              <span className="stock-kpi-hint">
                {report.revenue.doc_count} продаж
              </span>
            </div>
            <div className="stat-card">
              <span className="label">Себестоимость</span>
              <span className="value">{formatMoney(report.cogs.total)}</span>
            </div>
            <div className="stat-card debt-kpi-debtors">
              <span className="label">Валовая прибыль</span>
              <span className="value">{formatMoney(report.gross_profit)}</span>
              <span className="stock-kpi-hint">маржа {formatPct(report.gross_margin_pct)}</span>
            </div>
            <div className="stat-card debt-kpi-creditors">
              <span className="label">Операционные расходы</span>
              <span className="value">{formatMoney(report.operating_expenses.total)}</span>
            </div>
            <div className="stat-card ob-kpi-net">
              <span className="label">Чистая прибыль</span>
              <span className="value">{formatMoney(report.net_profit)}</span>
              <span className="stock-kpi-hint">маржа {formatPct(report.net_margin_pct)}</span>
            </div>
          </div>

          {src && (
            <div className="card pnl-report-table-card pnl-revenue-sources">
              <div className="card-header">
                <strong>Выручка по источникам</strong>
                <div className="pnl-revenue-switch" role="radiogroup" aria-label="Основа выручки">
                  {[
                    ['documents', 'По документам', src.documents_total],
                    ['money', 'По деньгам', src.money_total],
                  ].map(([value, label, total]) => (
                    <label key={value} className={`pnl-revenue-option${report.revenue.source === value ? ' active' : ''}`}>
                      <input
                        type="radio"
                        name="revenue-source"
                        checked={report.revenue.source === value}
                        disabled={!isAdmin || sourceSaving}
                        onChange={() => changeRevenueSource(value)}
                      />
                      <span>{label}</span>
                      <strong>{formatMoney(total)}</strong>
                    </label>
                  ))}
                </div>
              </div>
              <div className="table-wrap">
                <table className="pnl-report-table">
                  <thead>
                    <tr>
                      <th>Источник</th>
                      <th className="col-num">Сумма</th>
                      <th>По документам</th>
                      <th>По деньгам</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Касса — статья «Выручка» (наличные)</td>
                      <td className="col-num">{formatMoney(src.cash_sales)}</td>
                      <td>—</td>
                      <td>✓</td>
                    </tr>
                    {src.acquiring.channels.length === 0 ? (
                      <tr>
                        <td>Эквайринг (Click, Payme, терминал…)</td>
                        <td className="col-num">{formatMoney(0)}</td>
                        <td>—</td>
                        <td>✓</td>
                      </tr>
                    ) : src.acquiring.channels.map((ch) => (
                      <tr key={`ch-${ch.name}`}>
                        <td>
                          Банк — {ch.name}
                          {ch.inkasso && <span className="text-muted"> (наличные, сданные в банк)</span>}
                        </td>
                        <td className="col-num">{formatMoney(ch.amount)}</td>
                        <td>—</td>
                        <td>{ch.inkasso ? '—' : '✓'}</td>
                      </tr>
                    ))}
                    <tr>
                      <td>«Продажа блюд»</td>
                      <td className="col-num">{formatMoney(src.dishes)}</td>
                      <td>✓</td>
                      <td>—</td>
                    </tr>
                    <tr>
                      <td>«Расход» на «Клиента» / без клиента (розница)</td>
                      <td className="col-num">{formatMoney(src.rashod_retail)}</td>
                      <td>✓</td>
                      <td>—</td>
                    </tr>
                    <tr>
                      <td>«Расход» прочим клиентам (в долг)</td>
                      <td className="col-num">{formatMoney(src.rashod_other)}</td>
                      <td>✓</td>
                      <td>✓</td>
                    </tr>
                    {(src.returns_retail + src.returns_other) > 0 && (
                      <tr>
                        <td>Возвраты от клиентов</td>
                        <td className="col-num">− {formatMoney(src.returns_retail + src.returns_other)}</td>
                        <td>✓</td>
                        <td>{src.returns_other > 0 ? `✓ ${formatMoney(src.returns_other)}` : '—'}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <p className="pnl-report-footnote">
                Розничную продажу нельзя считать дважды: либо деньгами (касса + карты), либо документами
                («Продажа блюд» / «Расход»). Выберите основу, которая полнее: обычно та, где сумма больше и совпадает с реальной выручкой за период.
                {isAdmin ? ' Переключатель меняет отчёт для всего филиала.' : ' Основу выбирает администратор.'}
                {' '}В режиме «по деньгам» розничный «Клиент» не показывается в дебиторке — его оплаты считаются продажами.
              </p>
            </div>
          )}

          <div className="card pnl-report-table-card">
            <div className="card-header">
              <strong>Структура отчёта</strong>
              <span className="report-meta">
                {formatDate(dateFrom)} — {formatDate(dateTo)}
              </span>
            </div>
            <div className="table-wrap">
              <table className="pnl-report-table">
                <tbody>
                  <tr className="pnl-section-row">
                    <td colSpan={2}><strong>Выручка</strong></td>
                  </tr>
                  {moneyMode && src ? (
                    <>
                      <tr>
                        <td>Наличные (касса, статья «Выручка»)</td>
                        <td className="col-num">{formatMoney(src.cash_sales)}</td>
                      </tr>
                      <tr>
                        <td>Карты / эквайринг (без Инкассо)</td>
                        <td className="col-num">{formatMoney(src.acquiring.cards)}</td>
                      </tr>
                      {(src.rashod_other || 0) > 0 && (
                        <tr>
                          <td>Продажи клиентам в долг («Расход»)</td>
                          <td className="col-num">{formatMoney(src.rashod_other)}</td>
                        </tr>
                      )}
                      {(src.returns_other || 0) > 0 && (
                        <tr>
                          <td>Возвраты от клиентов</td>
                          <td className="col-num">− {formatMoney(src.returns_other)}</td>
                        </tr>
                      )}
                    </>
                  ) : (
                    <>
                      <tr>
                        <td>Товары / услуги (расходные документы)</td>
                        <td className="col-num">{formatMoney(report.revenue.sales)}</td>
                      </tr>
                      {(report.revenue.dishes || 0) > 0 && (
                        <tr>
                          <td>Продажа блюд ({report.revenue.dish_doc_count || 0} док.)</td>
                          <td className="col-num">{formatMoney(report.revenue.dishes)}</td>
                        </tr>
                      )}
                      {(report.revenue.returns || 0) > 0 && (
                        <tr>
                          <td>Возвраты от клиентов</td>
                          <td className="col-num">− {formatMoney(report.revenue.returns)}</td>
                        </tr>
                      )}
                    </>
                  )}
                  <tr className="pnl-subtotal-row">
                    <td><strong>Итого выручка</strong></td>
                    <td className="col-num"><strong>{formatMoney(report.revenue.total)}</strong></td>
                  </tr>

                  <tr className="pnl-section-row">
                    <td colSpan={2}><strong>Себестоимость продаж</strong></td>
                  </tr>
                  <tr>
                    <td>COGS по строкам продаж</td>
                    <td className="col-num">− {formatMoney(report.cogs.total)}</td>
                  </tr>
                  <tr className="pnl-subtotal-row">
                    <td><strong>Валовая прибыль</strong></td>
                    <td className="col-num"><strong>{formatMoney(report.gross_profit)}</strong></td>
                  </tr>

                  <tr className="pnl-section-row">
                    <td colSpan={2}><strong>Операционные расходы</strong></td>
                  </tr>
                  {expenseItems.length === 0 && !inventoryExpense ? (
                    <tr>
                      <td className="text-muted">Нет расходов за период</td>
                      <td className="col-num">—</td>
                    </tr>
                  ) : expenseItems.map((item) => (
                    <tr key={`exp-${item.code || item.name}`}>
                      <td>{item.name}</td>
                      <td className="col-num">− {formatMoney(item.amount)}</td>
                    </tr>
                  ))}
                  {inventoryExpense && (
                    <tr>
                      <td>Инвентаризация (недостача)</td>
                      <td className="col-num">− {formatMoney(inventoryExpense.amount)}</td>
                    </tr>
                  )}
                  <tr className="pnl-subtotal-row">
                    <td><strong>Итого операционные расходы</strong></td>
                    <td className="col-num"><strong>− {formatMoney(report.operating_expenses.total)}</strong></td>
                  </tr>

                  <tr className="pnl-section-row">
                    <td colSpan={2}><strong>Прочие доходы</strong></td>
                  </tr>
                  {incomeItems.length === 0 && !inventoryIncome ? (
                    <tr>
                      <td className="text-muted">Нет прочих доходов</td>
                      <td className="col-num">—</td>
                    </tr>
                  ) : incomeItems.map((item) => (
                    <tr key={`inc-${item.code || item.name}`}>
                      <td>{item.name}</td>
                      <td className="col-num">{formatMoney(item.amount)}</td>
                    </tr>
                  ))}
                  {inventoryIncome && (
                    <tr>
                      <td>Инвентаризация (излишек)</td>
                      <td className="col-num">{formatMoney(inventoryIncome.amount)}</td>
                    </tr>
                  )}
                  <tr className="pnl-subtotal-row">
                    <td><strong>Итого прочие доходы</strong></td>
                    <td className="col-num"><strong>{formatMoney(report.other_income.total)}</strong></td>
                  </tr>

                  <tr className="pnl-total-row">
                    <td><strong>Чистая прибыль</strong></td>
                    <td className="col-num"><strong>{formatMoney(report.net_profit)}</strong></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="pnl-report-footnote">
              Себестоимость всегда по документам «Расход» и «Продажа блюд».
              Касса «Выручка» не считается прочим доходом: это выручка (в режиме «по деньгам») или оплата продаж (в режиме «по документам»).
              Закуп товара и оплаты поставщикам в P&L не входят — это движение запасов.
              Зарплата по ведомости — по начислению; выплаты из ведомости гасят долг и в расходы не входят
              (ручные кассовые расходы «Зарплата» без ведомости остаются расходом).
              Операционные расходы берутся из кассы (статьи кроме «Закуп»).
              Недостача инвентаризации — прочий расход без кассы; излишек — прочий доход.
            </p>
          </div>

          {(report.by_category?.length > 0 || report.by_month?.length > 0) && (
            <div className="pnl-report-breakdown">
              {report.by_category?.length > 0 && (
                <div className="card pnl-report-table-card">
                  <div className="card-header"><strong>По категориям</strong></div>
                  <div className="table-wrap">
                    <table className="pnl-report-table">
                      <thead>
                        <tr>
                          <th>Категория</th>
                          <th className="col-num">Выручка</th>
                          <th className="col-num">COGS</th>
                          <th className="col-num">Валовая</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.by_category.map((row) => (
                          <tr key={row.category_id || row.category_name}>
                            <td>{row.category_name}</td>
                            <td className="col-num">{formatMoney(row.revenue)}</td>
                            <td className="col-num">{formatMoney(row.cogs)}</td>
                            <td className="col-num"><strong>{formatMoney(row.gross_profit)}</strong></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {report.by_month?.length > 0 && (
                <div className="card pnl-report-table-card">
                  <div className="card-header"><strong>По месяцам</strong></div>
                  <div className="table-wrap">
                    <table className="pnl-report-table">
                      <thead>
                        <tr>
                          <th>Месяц</th>
                          <th className="col-num">Выручка</th>
                          <th className="col-num">COGS</th>
                          <th className="col-num">Валовая</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.by_month.map((row) => (
                          <tr key={row.month}>
                            <td>{row.month}</td>
                            <td className="col-num">{formatMoney(row.revenue)}</td>
                            <td className="col-num">{formatMoney(row.cogs)}</td>
                            <td className="col-num"><strong>{formatMoney(row.gross_profit)}</strong></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
