import { requirePermission, requireAdmin, attachBranch } from '../middleware.js';
import { getPeriodLock, setPeriodLock } from '../periodLock.js';
import { logAudit } from '../auditLog.js';
import { getBusinessBalanceSummary, getMoneyBalances } from '../openingBalance.js';
import {
  listOpeningBalanceDocuments,
  getOpeningBalanceDocument,
  createOpeningBalanceDocument,
  updateOpeningBalanceDocument,
  confirmOpeningBalanceDocument,
  cancelOpeningBalanceDocument,
  deleteOpeningBalanceDocument,
  listLegacyCounterpartyBalances,
  transferLegacyCounterpartyBalances,
} from '../services/openingBalanceDocuments.js';
import { getCounterpartyDebtAsOf } from '../services/reports.js';

export function registerOpeningBalanceRoutes(app) {
  app.get('/api/opening-balance', requirePermission('opening_balance.view'), attachBranch, (req, res) => {
    res.json({
      summary: getBusinessBalanceSummary(req.branchId),
      money: getMoneyBalances(req.branchId),
      documents: listOpeningBalanceDocuments(req.branchId),
    });
  });

  app.get('/api/opening-balance/documents', requirePermission('opening_balance.view'), attachBranch, (req, res) => {
    res.json(listOpeningBalanceDocuments(req.branchId));
  });

  app.get('/api/opening-balance/counterparty-debt', requirePermission('opening_balance.edit'), attachBranch, (req, res) => {
    try {
      const counterpartyId = String(req.query.counterparty_id || '').trim();
      if (!counterpartyId) return res.status(400).json({ error: 'Укажите контрагента' });
      res.json(getCounterpartyDebtAsOf(
        req.branchId,
        counterpartyId,
        req.query.date || null,
        { excludeDocumentId: req.query.exclude_document_id || null },
      ));
    } catch (e) {
      res.status(e.status || 400).json({ error: e.message });
    }
  });

  app.get('/api/opening-balance/documents/:id', requirePermission('opening_balance.view'), attachBranch, (req, res) => {
    const doc = getOpeningBalanceDocument(req.params.id, req.branchId);
    if (!doc) return res.status(404).json({ error: 'Документ не найден' });
    res.json(doc);
  });

  app.post('/api/opening-balance/documents', requirePermission('opening_balance.edit'), attachBranch, (req, res) => {
    try {
      const doc = createOpeningBalanceDocument(req.body, req.user.id, req.branchId, {
        role: req.user.role,
      });
      logAudit(req, 'opening_balance.create', {
        entity_type: 'document',
        entity_id: doc.id,
        meta: { number: doc.number, date: doc.date },
      });
      res.status(201).json(doc);
    } catch (e) {
      res.status(e.status || 400).json({ error: e.message });
    }
  });

  app.put('/api/opening-balance/documents/:id', requirePermission('opening_balance.edit'), attachBranch, (req, res) => {
    try {
      const doc = updateOpeningBalanceDocument(req.params.id, req.body, req.user.id, req.branchId, {
        role: req.user.role,
      });
      res.json(doc);
    } catch (e) {
      res.status(e.status || 400).json({ error: e.message });
    }
  });

  app.post('/api/opening-balance/documents/:id/confirm', requirePermission('opening_balance.edit'), attachBranch, (req, res) => {
    try {
      const doc = confirmOpeningBalanceDocument(req.params.id, req.user.id, req.branchId);
      logAudit(req, 'opening_balance.confirm', {
        entity_type: 'document',
        entity_id: doc.id,
        meta: { number: doc.number, date: doc.date },
      });
      res.json(doc);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.post('/api/opening-balance/documents/:id/cancel', requirePermission('opening_balance.edit'), attachBranch, (req, res) => {
    try {
      const doc = cancelOpeningBalanceDocument(req.params.id, req.user.id, req.branchId, {
        role: req.user.role,
      });
      logAudit(req, 'opening_balance.cancel', {
        entity_type: 'document',
        entity_id: doc.id,
        meta: { number: doc.number, admin_force: req.user.role === 'admin' },
      });
      res.json(doc);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.delete('/api/opening-balance/documents/:id', requirePermission('opening_balance.edit'), attachBranch, (req, res) => {
    try {
      res.json(deleteOpeningBalanceDocument(req.params.id, req.branchId));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  /** Старое поле «Сальдо» в карточках контрагентов (ненулевые) */
  app.get('/api/opening-balance/legacy-counterparty', requirePermission('opening_balance.view'), attachBranch, (req, res) => {
    res.json({ items: listLegacyCounterpartyBalances(req.branchId) });
  });

  /** Перенести старое сальдо карточек в проведённый документ НС (все или один counterparty_id) */
  app.post('/api/opening-balance/legacy-counterparty/transfer', requirePermission('opening_balance.edit'), attachBranch, (req, res) => {
    try {
      const result = transferLegacyCounterpartyBalances(req.branchId, req.user?.id || null, {
        counterparty_id: req.body?.counterparty_id || null,
      });
      logAudit(req, 'opening_balance.legacy_transfer', {
        entity_type: 'document',
        entity_id: result.document?.id,
        meta: { transferred: result.transferred, number: result.document?.number },
      });
      res.json(result);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  /** Закрытие периода: дата, по которую (включительно) операции заблокированы */
  app.get('/api/period-lock', requirePermission('opening_balance.view'), attachBranch, (req, res) => {
    res.json({ locked_until: getPeriodLock(req.branchId) });
  });

  app.put('/api/period-lock', requireAdmin, attachBranch, (req, res) => {
    try {
      const before = getPeriodLock(req.branchId);
      const lockedUntil = setPeriodLock(req.branchId, req.body?.locked_until || null);
      logAudit(req, 'period_lock.set', {
        entity_type: 'branch',
        entity_id: req.branchId,
        meta: { before, after: lockedUntil },
      });
      res.json({ locked_until: lockedUntil });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.get('/api/reports/business-balance', requirePermission('reports.view'), attachBranch, (req, res) => {
    res.json(getBusinessBalanceSummary(req.branchId));
  });
}
