import { requirePermission, attachBranch } from '../middleware.js';
import { logAudit } from '../auditLog.js';
import { todayIso } from '../localDate.js';
import {
  startMonthCount,
  getMonthCountSummary,
  getCountSheet,
  saveCountLine,
  confirmMonthCount,
  exportMonthCountXlsx,
} from '../services/inventoryMonth.js';

/** «Пересчёт месяца» — инвентаризация по всем отделам филиала на дату. */
export function registerInventoryMonthRoutes(app) {
  const canInventory = requirePermission('documents.inventory');

  app.get('/api/inventory-month', canInventory, attachBranch, (req, res) => {
    try {
      const date = req.query.date || todayIso();
      res.json(getMonthCountSummary(req.branchId, date, { withRows: req.query.rows === '1' }));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.post('/api/inventory-month/start', canInventory, attachBranch, (req, res) => {
    try {
      const result = startMonthCount(req.branchId, req.body || {}, req.user.id);
      logAudit(req, 'inventory_month.start', {
        entity_type: 'inventory_month',
        entity_id: result.date,
        meta: { created: result.results.filter((r) => r.status === 'created').length },
      });
      res.json(result);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.get('/api/inventory-month/export.xlsx', canInventory, attachBranch, (req, res) => {
    try {
      const { buffer, filename } = exportMonthCountXlsx(req.branchId, req.query.date || todayIso());
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(buffer);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.get('/api/inventory-month/sheet/:id', canInventory, attachBranch, (req, res) => {
    try {
      res.json(getCountSheet(req.branchId, req.params.id));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.put('/api/inventory-month/line', canInventory, attachBranch, (req, res) => {
    try {
      res.json(saveCountLine(req.branchId, req.body || {}));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.post(
    '/api/inventory-month/confirm',
    canInventory,
    requirePermission('documents.confirm'),
    attachBranch,
    (req, res) => {
      try {
        const result = confirmMonthCount(req.branchId, req.body || {}, req.user.id);
        logAudit(req, 'inventory_month.confirm', {
          entity_type: 'inventory_month',
          entity_id: result.date,
          meta: {
            confirmed: result.results.filter((r) => r.ok && !r.skipped).length,
            failed: result.results.filter((r) => !r.ok).length,
          },
        });
        res.json(result);
      } catch (e) {
        res.status(400).json({ error: e.message });
      }
    },
  );
}
