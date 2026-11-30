import { randomUUID, randomBytes } from 'crypto';
import initSqlJs from 'sql.js';
import {
  LEGACY_ARTICLE_CODES,
  DEFAULT_CASH_ARTICLES,
  cashArticleId,
} from './cashArticleDefaults.js';
import { existsSync, readFileSync, statSync, mkdirSync } from 'fs';
import {
  dbPath, dataDir, backupDatabaseFile, writeDatabaseAtomic, listBackups,
} from './dbBackup.js';
import { isPostgresEnabled } from './sqlTranslate.js';
import {
  pgInit, pgQueryAll, pgQueryOne, pgRun, pgTransaction, pgClose, pgHealth,
} from './pgAdapter.js';

let db = null;
let inTransaction = false;
let saveDeferred = false;
let usePostgres = false;

export function isUsingPostgres() {
  return usePostgres;
}

function saveDb() {
  if (usePostgres) return;
  if (!db || inTransaction || saveDeferred) return;
  writeDatabaseAtomic(Buffer.from(db.export()));
}

function backupBeforeMigrations() {
  if (!existsSync(dbPath)) return;
  const size = statSync(dbPath).size;
  if (size < 1) return;

  const recent = listBackups().find((b) => {
    const ageMs = Date.now() - new Date(b.created_at).getTime();
    return ageMs < 5 * 60 * 1000 && b.size === size;
  });
  if (recent) return;

  const created = backupDatabaseFile('pre-migration');
  if (created) {
    console.log(`💾 Резервная копия БД: ${created.filename}`);
  }
}

/**
 * Безопасная пересборка таблицы: проверка числа строк до/после, транзакция, откат при ошибке.
 */
function rebuildTableWithRowCheck({ table, createNewSql, settingKey, label = settingKey, insertSql = null }) {
  const beforeCount = queryOne(`SELECT COUNT(*) as c FROM ${table}`)?.c ?? 0;
  const cols = queryAll(`PRAGMA table_info(${table})`).map((c) => c.name);
  const colList = cols.join(', ');
  const copySql = insertSql || `INSERT INTO ${table}_new (${colList}) SELECT ${colList} FROM ${table}`;

  db.run(`DROP TABLE IF EXISTS ${table}_new`);

  try {
    transaction(() => {
      db.run(createNewSql);
      db.run(copySql);
      const afterCount = queryOne(`SELECT COUNT(*) as c FROM ${table}_new`)?.c ?? 0;
      if (afterCount !== beforeCount) {
        throw new Error(`${label}: потеря данных (${beforeCount} → ${afterCount} строк)`);
      }
      db.run(`DROP TABLE ${table}`);
      db.run(`ALTER TABLE ${table}_new RENAME TO ${table}`);
      run(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, '1')`, [settingKey]);
    });
  } catch (e) {
    try {
      db.run(`DROP TABLE IF EXISTS ${table}_new`);
    } catch {
      // ignore
    }
    throw e;
  }
}

export function queryAll(sql, params = []) {
  if (usePostgres) return pgQueryAll(sql, params);
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

export function queryOne(sql, params = []) {
  if (usePostgres) return pgQueryOne(sql, params);
  return queryAll(sql, params)[0] || null;
}

export function run(sql, params = []) {
  if (usePostgres) {
    pgRun(sql, params);
    return;
  }
  db.run(sql, params);
  saveDb();
}

export function transaction(fn) {
  if (usePostgres) {
    pgTransaction(fn);
    return;
  }
  inTransaction = true;
  db.run('BEGIN');
  try {
    fn();
    db.run('COMMIT');
    inTransaction = false;
    saveDb();
  } catch (e) {
    inTransaction = false;
    try {
      db.run('ROLLBACK');
    } catch {
      // transaction may already be closed
    }
    throw e;
  }
}

export function getDb() {
  return db;
}

function bootstrapPostgresSeeds() {
  const DEFAULT_UNITS = ['шт', 'кг', 'г', 'л', 'мл', 'м', 'м²', 'м³', 'уп', 'пач', 'кор'];
  const unitCount = queryOne('SELECT COUNT(*) as c FROM units')?.c ?? 0;
  if (Number(unitCount) === 0) {
    DEFAULT_UNITS.forEach((name, index) => {
      run('INSERT INTO units (id, name, sort_order) VALUES (?, ?, ?)', [randomUUID(), name, index + 1]);
    });
  }

  run("INSERT OR IGNORE INTO product_categories (id, name, sort_order) VALUES ('other', 'Прочее', 999)");
  run("INSERT OR IGNORE INTO product_categories (id, name, sort_order) VALUES ('electronics', 'Электроника', 1)");

  for (const article of DEFAULT_CASH_ARTICLES) {
    const id = cashArticleId('main', article.code);
    run(
      `INSERT OR IGNORE INTO cash_articles
        (id, name, direction, sort_order, active, branch_id, code)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [id, article.name, article.direction, article.sort_order, 'main', article.code],
    );
  }

  // Дозасеять новые системные статьи (в т.ч. «Услуга банка») по всем филиалам
  const branchIds = new Set(queryAll('SELECT id FROM branches').map((b) => b.id));
  for (const row of queryAll('SELECT DISTINCT branch_id as id FROM cash_articles WHERE branch_id IS NOT NULL')) {
    branchIds.add(row.id);
  }
  if (!branchIds.size) branchIds.add('main');
  for (const branchId of branchIds) {
    for (const article of DEFAULT_CASH_ARTICLES) {
      const id = cashArticleId(branchId, article.code);
      run(
        `INSERT OR IGNORE INTO cash_articles
          (id, name, direction, sort_order, active, branch_id, code)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        [id, article.name, article.direction, article.sort_order, branchId, article.code],
      );
    }
  }

  const bob = queryOne('SELECT branch_id FROM branch_opening_balances WHERE branch_id = ?', ['main']);
  if (!bob) {
    run('INSERT INTO branch_opening_balances (branch_id, cash_balance, notes) VALUES (?, 0, ?)', ['main', '']);
  }
}

export async function initDb() {
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });

  usePostgres = isPostgresEnabled();

  if (usePostgres) {
    const mode = (process.env.DATABASE_URL || '').startsWith('pglite') || process.env.DB_ENGINE === 'pglite'
      ? 'pglite'
      : 'postgresql';
    console.log(`🐘 База: Postgres (${mode})`);
    pgInit(process.env.DATABASE_URL, dataDir);
    bootstrapPostgresSeeds();
    migrateCashArticlesBankService();
    migrateBranchRestoreTandoor();
    migratePayrollFaceId();
    migrateReconciliationMarks();
    migrateCalculationPendingLines();
    try {
      const { ensureRetailClientSetup } = await import('./services/retailAcquiring.js');
      const branches = queryAll('SELECT id FROM branches');
      for (const b of (branches.length ? branches : [{ id: 'main' }])) {
        ensureRetailClientSetup(b.id);
      }
    } catch (e) {
      console.warn('Retail acquiring setup:', e.message);
    }
    seedIfEmpty();
    return null;
  }

  const SQL = await initSqlJs();

  if (existsSync(dbPath)) {
    try {
      const buffer = readFileSync(dbPath);
      db = new SQL.Database(buffer);
    } catch (e) {
      throw new Error(`Не удалось открыть БД (${dbPath}): ${e.message}`);
    }
  } else {
    db = new SQL.Database();
  }

  db.run('PRAGMA foreign_keys = ON');

  db.run(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sku TEXT,
      unit TEXT DEFAULT 'шт',
      price REAL DEFAULT 0,
      stock REAL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS counterparties (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('supplier', 'client')),
      phone TEXT,
      email TEXT,
      telegram_chat_id TEXT,
      address TEXT,
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      number TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK(type IN ('prihod', 'rashod', 'return_supplier')),
      counterparty_id TEXT,
      source_document_id TEXT,
      date TEXT NOT NULL,
      comment TEXT,
      total_amount REAL DEFAULT 0,
      status TEXT DEFAULT 'draft' CHECK(status IN ('draft', 'confirmed', 'cancelled')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (counterparty_id) REFERENCES counterparties(id),
      FOREIGN KEY (source_document_id) REFERENCES documents(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS document_items (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      quantity REAL NOT NULL,
      price REAL NOT NULL,
      amount REAL NOT NULL,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS document_history (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      action TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      changed_by TEXT DEFAULT 'system',
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS telegram_messages (
      id TEXT PRIMARY KEY,
      counterparty_id TEXT,
      document_id TEXT,
      chat_id TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT DEFAULT 'sent',
      error TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (counterparty_id) REFERENCES counterparties(id),
      FOREIGN KEY (document_id) REFERENCES documents(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS product_suppliers (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL,
      supplier_id TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      FOREIGN KEY (supplier_id) REFERENCES counterparties(id) ON DELETE CASCADE,
      UNIQUE(product_id, supplier_id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'warehouse', 'cashier')),
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      number TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK(type IN ('supplier_payment', 'customer_income', 'other_income', 'other_expense')),
      counterparty_id TEXT,
      document_id TEXT,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      comment TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (counterparty_id) REFERENCES counterparties(id),
      FOREIGN KEY (document_id) REFERENCES documents(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS role_permissions (
      role TEXT NOT NULL,
      permission TEXT NOT NULL,
      PRIMARY KEY (role, permission)
    )
  `);

  backupBeforeMigrations();
  saveDeferred = true;
  try {
    migrateSchema();
  } catch (e) {
    console.error('❌ Ошибка миграции БД:', e.message);
    console.error('💾 Восстановите из data/backups/ или npm run db:verify');
    throw e;
  } finally {
    saveDeferred = false;
  }
  try {
    const { ensureRetailClientSetup } = await import('./services/retailAcquiring.js');
    const branches = queryAll('SELECT id FROM branches');
    for (const b of (branches.length ? branches : [{ id: 'main' }])) {
      ensureRetailClientSetup(b.id);
    }
  } catch (e) {
    console.warn('Retail acquiring setup:', e.message);
  }
  seedIfEmpty();
  saveDb();

  const skipStartupBackup = process.env.SKIP_STARTUP_BACKUP === 'true';
  if (!skipStartupBackup && existsSync(dbPath) && statSync(dbPath).size > 0) {
    backupDatabaseFile('startup');
  }

  return db;
}

function ensureMainBranchExists() {
  const mainExists = queryOne('SELECT id FROM branches WHERE id = ?', ['main']);
  if (!mainExists) {
    run('INSERT INTO branches (id, name, address, active) VALUES (?, ?, ?, 1)', ['main', 'Главный филиал', '']);
  }
}

function sanitizeOrphanBranchReferences() {
  ensureMainBranchExists();
  const validIds = new Set(queryAll('SELECT id FROM branches').map((b) => b.id));
  validIds.add('main');

  const targets = [
    ['users', 'branch_id'],
    ['documents', 'branch_id'],
    ['documents', 'from_branch_id'],
    ['documents', 'to_branch_id'],
    ['payments', 'branch_id'],
    ['roles', 'branch_id'],
    ['cash_articles', 'branch_id'],
    ['counterparties', 'branch_id'],
    ['departments', 'branch_id'],
    ['product_branch_stock', 'branch_id'],
    ['branch_opening_balances', 'branch_id'],
  ];

  for (const [table, column] of targets) {
    const cols = queryAll(`PRAGMA table_info(${table})`).map((c) => c.name);
    if (!cols.includes(column)) continue;
    const orphans = queryAll(
      `SELECT DISTINCT ${column} as bid FROM ${table} WHERE ${column} IS NOT NULL AND ${column} != ''`,
    );
    for (const { bid } of orphans) {
      if (!validIds.has(bid)) {
        console.warn(`⚠️ ${table}.${column}: неизвестный филиал «${bid}» → main`);
        run(`UPDATE ${table} SET ${column} = 'main' WHERE ${column} = ?`, [bid]);
      }
    }
  }

  const roleCols = queryAll('PRAGMA table_info(users)').map((c) => c.name);
  if (roleCols.includes('role')) {
    const badUsers = queryAll(`
      SELECT DISTINCT u.role FROM users u
      LEFT JOIN roles r ON r.id = u.role
      WHERE u.role IS NOT NULL AND u.role != '' AND r.id IS NULL
    `);
    for (const { role } of badUsers) {
      const fallback = queryOne("SELECT id FROM roles WHERE id = 'cashier'")
        || queryOne("SELECT id FROM roles WHERE id != 'admin' ORDER BY id LIMIT 1");
      if (fallback) {
        console.warn(`⚠️ users.role: несуществующая роль «${role}» → ${fallback.id}`);
        run('UPDATE users SET role = ? WHERE role = ?', [fallback.id, role]);
      }
    }
  }

  const payCols = queryAll('PRAGMA table_info(payments)').map((c) => c.name);
  if (payCols.includes('article_id')) {
    run(`
      UPDATE payments SET article_id = NULL
      WHERE article_id IS NOT NULL
        AND article_id NOT IN (SELECT id FROM cash_articles)
    `);
  }
}

function migrateSchema() {
  const cols = queryAll('PRAGMA table_info(documents)');
  const names = cols.map((c) => c.name);
  if (!names.includes('from_location')) {
    run('ALTER TABLE documents ADD COLUMN from_location TEXT');
  }
  if (!names.includes('to_location')) {
    run('ALTER TABLE documents ADD COLUMN to_location TEXT');
  }

  try {
    db.run(`INSERT INTO documents (id, number, type, date, total_amount, status)
      VALUES ('__migrate_test__', '__migrate_test__', 'peremeshchenie', '2026-01-01', 0, 'draft')`);
    db.run(`DELETE FROM documents WHERE id='__migrate_test__'`);
  } catch {
    migrateDocumentsTable();
  }

  migrateRolesAndUsers();
  migrateRolesFlexible();
  migrateBranches();
  migrateBranchRestoreTandoor();
  sanitizeOrphanBranchReferences();
  migrateRolesBranch();
  migrateDepartments();
  migrateRazdelka();
  migrateCalculations();
  migrateCalculationsV2();
  migrateCalculationsVariants();
  migrateCounterpartiesBranch();
  migrateProductCategories();
  migrateProductImages();
  migrateProductVariants();
  migrateProductVariantStock();
  migrateProductVariantArchive();
  migrateProductArchive();
  migrateCounterpartyContracts();
  migrateDocNumberPerType();
  migrateReturnSupplierSourceDocument();
  migrateDepartmentAvgCost();
  migrateVariantDepartmentStock();
  migrateVariantDepartmentStockV2();
  migrateCashArticles();
  migrateCashArticlesBranch();
  migrateCashArticlesSurplusShortage();
  migrateCashArticlesClientDebt();
  migrateCashArticlesDebtReturn();
  migrateCashArticlesBankService();
  migrateDocumentHistoryRetention();
  migrateMustChangePassword();
  migrateAuditLog();
  migrateSessionsMeta();
  migrateBlockedDevices();
  migrateVisitLog();
  migratePushSubscriptions();
  migrateStaffLocations();
  migrateProductBranches();
  migrateProductBranchesBackfill();
  migrateShopOrders();
  migrateShopOrdersDepartment();
  migrateOpeningBalance();
  migrateOpeningBalanceDocuments();
  migrateDocumentItemCost();
  migrateDocumentItemNetWeight();
  migrateDocumentItemSortOrder();
  migrateDocumentItemBookQty();
  migrateDocumentItemCounted();
  migrateDocumentExtraCosts();
  migrateShopOrderDocument();
  migrateCalculationKind();
  migrateProductKind();
  migrateUnits();
  migrateCounterpartyInn();
  migratePaymentBankImport();
  migratePaymentAiRecognized();
  migrateCounterpartyFirms();
  migrateBankAccounts();
  sanitizeOrphanBranchReferences();
  migrateUsersDepartment();
  migrateUserLoginTokens();
  migrateInventoryCoverage();
  migratePayrollFaceId();
  migrateUsersPayrollLink();
  migrateReconciliationMarks();
  migrateCalculationPendingLines();
  migrateTelegramPrihod();
  migrateAiPrihod();
  migrateDocumentAttachments();
  migrateTelegramInboxMedia();
  addPerformanceIndexes();
}

function migrateTelegramInboxMedia() {
  const cols = queryAll('PRAGMA table_info(telegram_inbox)').map((c) => c.name);
  if (!cols.includes('media_file_name')) {
    run('ALTER TABLE telegram_inbox ADD COLUMN media_file_name TEXT');
  }
  if (!cols.includes('media_mime')) {
    run('ALTER TABLE telegram_inbox ADD COLUMN media_mime TEXT');
  }
  if (!cols.includes('media_telegram_file_id')) {
    run('ALTER TABLE telegram_inbox ADD COLUMN media_telegram_file_id TEXT');
  }
}

function migrateDocumentAttachments() {
  run(`
    CREATE TABLE IF NOT EXISTS document_attachments (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      original_name TEXT,
      mime_type TEXT,
      size INTEGER DEFAULT 0,
      source TEXT DEFAULT 'upload',
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  try {
    run('CREATE INDEX IF NOT EXISTS idx_document_attachments_doc ON document_attachments(document_id)');
  } catch { /* */ }
}

function migrateAiPrihod() {
  const docCols = queryAll('PRAGMA table_info(documents)').map((c) => c.name);
  if (!docCols.includes('ai_recognized')) {
    run('ALTER TABLE documents ADD COLUMN ai_recognized INTEGER DEFAULT 0');
  }
  if (!docCols.includes('ai_pending_json')) {
    run('ALTER TABLE documents ADD COLUMN ai_pending_json TEXT');
  }
  if (!docCols.includes('ai_unconfirmed_count')) {
    run('ALTER TABLE documents ADD COLUMN ai_unconfirmed_count INTEGER DEFAULT 0');
  }
  const itemCols = queryAll('PRAGMA table_info(document_items)').map((c) => c.name);
  if (!itemCols.includes('ai_confirmed')) {
    run('ALTER TABLE document_items ADD COLUMN ai_confirmed INTEGER DEFAULT 1');
  }
  if (!itemCols.includes('ai_raw_name')) {
    run('ALTER TABLE document_items ADD COLUMN ai_raw_name TEXT');
  }
}

function migrateTelegramPrihod() {
  run(`
    CREATE TABLE IF NOT EXISTS telegram_topics (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      thread_id TEXT NOT NULL DEFAULT '',
      chat_title TEXT,
      title TEXT,
      branch_id TEXT,
      department_id TEXT,
      mode TEXT NOT NULL DEFAULT 'off',
      auto_create INTEGER DEFAULT 1,
      auto_confirm INTEGER DEFAULT 0,
      notify INTEGER DEFAULT 1,
      last_message_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  run(`
    CREATE TABLE IF NOT EXISTS telegram_inbox (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL,
      topic_id TEXT,
      department_id TEXT,
      chat_id TEXT NOT NULL,
      thread_id TEXT NOT NULL DEFAULT '',
      message_id TEXT NOT NULL,
      part INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'telegram',
      from_name TEXT,
      from_user_id TEXT,
      text TEXT NOT NULL,
      message_at TEXT,
      doc_date TEXT NOT NULL,
      parsed_json TEXT,
      status TEXT NOT NULL DEFAULT 'new',
      document_id TEXT,
      error TEXT,
      edited INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    )
  `);
  run(`
    CREATE TABLE IF NOT EXISTS telegram_aliases (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      alias_key TEXT NOT NULL,
      target_id TEXT NOT NULL,
      variant_id TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  try { run('CREATE UNIQUE INDEX IF NOT EXISTS idx_telegram_topics_chat ON telegram_topics(chat_id, thread_id)'); } catch { /* */ }
  try { run('CREATE UNIQUE INDEX IF NOT EXISTS idx_telegram_inbox_msg ON telegram_inbox(chat_id, message_id, part)'); } catch { /* */ }
  try { run('CREATE INDEX IF NOT EXISTS idx_telegram_inbox_branch ON telegram_inbox(branch_id, status, doc_date)'); } catch { /* */ }
  try { run('CREATE INDEX IF NOT EXISTS idx_telegram_inbox_document ON telegram_inbox(document_id)'); } catch { /* */ }
  try { run('CREATE UNIQUE INDEX IF NOT EXISTS idx_telegram_aliases_key ON telegram_aliases(branch_id, kind, alias_key)'); } catch { /* */ }
}

function migrateReconciliationMarks() {
  run(`
    CREATE TABLE IF NOT EXISTS reconciliation_marks (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL,
      counterparty_id TEXT NOT NULL,
      firm_id TEXT,
      contract_id TEXT,
      date TEXT NOT NULL,
      balance REAL NOT NULL DEFAULT 0,
      comment TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  try {
    run('CREATE INDEX IF NOT EXISTS idx_reconciliation_marks_cp ON reconciliation_marks(branch_id, counterparty_id, date)');
  } catch { /* */ }
}

/** Строки калькуляции из Excel, ещё не сопоставленные с товаром справочника. */
function migrateCalculationPendingLines() {
  run(`
    CREATE TABLE IF NOT EXISTS calculation_pending_lines (
      id TEXT PRIMARY KEY,
      calculation_id TEXT NOT NULL REFERENCES calculations(id) ON DELETE CASCADE,
      raw_name TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      unit TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0
    )
  `);
  try {
    run('CREATE INDEX IF NOT EXISTS idx_calc_pending_calc ON calculation_pending_lines(calculation_id)');
  } catch { /* */ }
}

function migratePayrollFaceId() {
  run(`
    CREATE TABLE IF NOT EXISTS payroll_employees (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL,
      faceid_id TEXT,
      tab_no TEXT,
      full_name TEXT NOT NULL,
      department TEXT,
      position TEXT,
      active INTEGER DEFAULT 1,
      balance REAL DEFAULT 0,
      base_salary REAL DEFAULT 0,
      last_event_type TEXT,
      last_event_at TEXT,
      synced_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  run(`
    CREATE TABLE IF NOT EXISTS payroll_attendance (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      event_at TEXT NOT NULL,
      external_id TEXT,
      source TEXT,
      raw_json TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  run(`
    CREATE TABLE IF NOT EXISTS payroll_ledger (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      entry_type TEXT NOT NULL,
      amount REAL NOT NULL,
      balance_after REAL NOT NULL,
      date TEXT NOT NULL,
      comment TEXT,
      created_by TEXT,
      payment_id TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  try { run('CREATE INDEX IF NOT EXISTS idx_payroll_emp_branch ON payroll_employees(branch_id, department)'); } catch { /* */ }
  try { run('CREATE INDEX IF NOT EXISTS idx_payroll_emp_faceid ON payroll_employees(branch_id, faceid_id)'); } catch { /* */ }
  try { run('CREATE INDEX IF NOT EXISTS idx_payroll_att_branch ON payroll_attendance(branch_id, event_at)'); } catch { /* */ }
  try { run('CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_att_ext ON payroll_attendance(branch_id, external_id)'); } catch { /* */ }
  try { run('CREATE INDEX IF NOT EXISTS idx_payroll_ledger_emp ON payroll_ledger(employee_id, date)'); } catch { /* */ }
  migratePayrollViewTokens();
  const done = queryOne("SELECT value FROM settings WHERE key = 'payroll_faceid_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('payroll_faceid_v1', '1')");
    saveDb();
  }
}

function migratePayrollViewTokens() {
  try { run('ALTER TABLE payroll_employees ADD COLUMN view_token TEXT'); } catch { /* exists */ }
  try {
    const rows = queryAll("SELECT id FROM payroll_employees WHERE view_token IS NULL OR view_token = ''");
    if (rows.length) {
      const used = new Set(
        queryAll("SELECT view_token FROM payroll_employees WHERE view_token IS NOT NULL AND view_token != ''")
          .map((r) => r.view_token),
      );
      for (const row of rows) {
        let token = '';
        for (let i = 0; i < 8; i += 1) {
          token = randomBytes(18).toString('base64url');
          if (!used.has(token)) break;
        }
        used.add(token);
        run('UPDATE payroll_employees SET view_token = ? WHERE id = ?', [token, row.id]);
      }
    }
  } catch (err) {
    console.error('⚠️ payroll view_token backfill:', err.message);
  }
  try { run('CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_emp_view_token ON payroll_employees(view_token)'); } catch { /* */ }
  const done = queryOne("SELECT value FROM settings WHERE key = 'payroll_view_token_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('payroll_view_token_v1', '1')");
    saveDb();
  }
}

function migrateUsersDepartment() {
  const cols = queryAll('PRAGMA table_info(users)').map((c) => c.name);
  if (!cols.includes('department_id')) {
    run('ALTER TABLE users ADD COLUMN department_id TEXT REFERENCES departments(id)');
  }
  try {
    run('CREATE INDEX IF NOT EXISTS idx_users_department ON users(department_id)');
  } catch {
    // ignore
  }
  const done = queryOne("SELECT value FROM settings WHERE key = 'users_department_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('users_department_v1', '1')");
    saveDb();
  }
}

function migrateUserLoginTokens() {
  const cols = queryAll('PRAGMA table_info(users)').map((c) => c.name);
  if (!cols.includes('login_token')) {
    run('ALTER TABLE users ADD COLUMN login_token TEXT');
  }
  try {
    run('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_login_token ON users(login_token)');
  } catch {
    // ignore
  }
  const done = queryOne("SELECT value FROM settings WHERE key = 'users_login_token_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('users_login_token_v1', '1')");
    saveDb();
  }
}

function migrateUsersPayrollLink() {
  try { run('ALTER TABLE users ADD COLUMN payroll_employee_id TEXT'); } catch { /* exists */ }
  try {
    const users = queryAll(
      "SELECT id, name, branch_id, payroll_employee_id FROM users WHERE payroll_employee_id IS NULL OR payroll_employee_id = ''",
    );
    for (const u of users) {
      const name = String(u.name || '').trim();
      if (!name) continue;
      const params = [name];
      let sql = "SELECT id FROM payroll_employees WHERE full_name = ? COLLATE NOCASE AND active = 1";
      if (u.branch_id) {
        sql += ' AND branch_id = ?';
        params.push(u.branch_id);
      }
      const matches = queryAll(sql, params);
      if (matches.length !== 1) continue;
      const taken = queryOne(
        'SELECT id FROM users WHERE payroll_employee_id = ?',
        [matches[0].id],
      );
      if (taken) continue;
      run('UPDATE users SET payroll_employee_id = ? WHERE id = ?', [matches[0].id, u.id]);
    }
    const linked = queryAll(
      "SELECT id, payroll_employee_id FROM users WHERE payroll_employee_id IS NOT NULL AND payroll_employee_id != ''",
    );
    for (const u of linked) {
      const emp = queryOne('SELECT view_token FROM payroll_employees WHERE id = ?', [u.payroll_employee_id]);
      if (!emp?.view_token) continue;
      const clash = queryOne(
        'SELECT id FROM users WHERE login_token = ? AND id != ?',
        [emp.view_token, u.id],
      );
      if (clash) continue;
      run('UPDATE users SET login_token = ? WHERE id = ?', [emp.view_token, u.id]);
    }
  } catch (err) {
    console.error('⚠️ users payroll_employee_id backfill:', err.message);
  }
  try { run('CREATE INDEX IF NOT EXISTS idx_users_payroll_employee ON users(payroll_employee_id)'); } catch { /* */ }
  const done = queryOne("SELECT value FROM settings WHERE key = 'users_payroll_employee_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('users_payroll_employee_v1', '1')");
    saveDb();
  }
}

function migrateInventoryCoverage() {
  const docCols = queryAll('PRAGMA table_info(documents)').map((c) => c.name);
  if (!docCols.includes('inventory_coverage')) {
    run("ALTER TABLE documents ADD COLUMN inventory_coverage TEXT DEFAULT 'partial'");
  }
  if (!docCols.includes('article_id')) {
    run('ALTER TABLE documents ADD COLUMN article_id TEXT');
  }
  if (!docCols.includes('liable_user_id')) {
    run('ALTER TABLE documents ADD COLUMN liable_user_id TEXT REFERENCES users(id)');
  }
  if (!docCols.includes('liable_department_id')) {
    run('ALTER TABLE documents ADD COLUMN liable_department_id TEXT REFERENCES departments(id)');
  }
  const payCols = queryAll('PRAGMA table_info(payments)').map((c) => c.name);
  if (!payCols.includes('liable_user_id')) {
    run('ALTER TABLE payments ADD COLUMN liable_user_id TEXT REFERENCES users(id)');
  }
  if (!payCols.includes('liable_department_id')) {
    run('ALTER TABLE payments ADD COLUMN liable_department_id TEXT REFERENCES departments(id)');
  }
  run(`
    UPDATE documents
    SET inventory_coverage = 'partial'
    WHERE type = 'inventory' AND (inventory_coverage IS NULL OR inventory_coverage = '')
  `);
  const done = queryOne("SELECT value FROM settings WHERE key = 'inventory_coverage_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('inventory_coverage_v1', '1')");
    saveDb();
  }
}

function migrateCounterpartyInn() {
  const cols = queryAll('PRAGMA table_info(counterparties)').map((c) => c.name);
  if (!cols.includes('inn')) {
    run('ALTER TABLE counterparties ADD COLUMN inn TEXT');
  }
  const done = queryOne("SELECT value FROM settings WHERE key = 'counterparty_inn_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('counterparty_inn_v1', '1')");
    saveDb();
  }
}

function migratePaymentBankImport() {
  const cols = queryAll('PRAGMA table_info(payments)').map((c) => c.name);
  if (!cols.includes('external_ref')) {
    run('ALTER TABLE payments ADD COLUMN external_ref TEXT');
  }
  if (!cols.includes('import_batch_id')) {
    run('ALTER TABLE payments ADD COLUMN import_batch_id TEXT');
  }
  if (!cols.includes('contract_id')) {
    run('ALTER TABLE payments ADD COLUMN contract_id TEXT');
  }
  try {
    run('CREATE INDEX IF NOT EXISTS idx_payments_external_ref ON payments(branch_id, external_ref)');
  } catch {
    /* ignore */
  }
  const done = queryOne("SELECT value FROM settings WHERE key = 'payment_bank_import_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('payment_bank_import_v1', '1')");
    saveDb();
  }
}

function migratePaymentAiRecognized() {
  const cols = queryAll('PRAGMA table_info(payments)').map((c) => c.name);
  if (!cols.includes('ai_recognized')) {
    run('ALTER TABLE payments ADD COLUMN ai_recognized INTEGER DEFAULT 0');
  }
  // Расчёты между филиалами: филиал-контрагент операции (не P&L)
  if (!cols.includes('counter_branch_id')) {
    run('ALTER TABLE payments ADD COLUMN counter_branch_id TEXT');
  }
}

function migrateCounterpartyFirms() {
  run(`
    CREATE TABLE IF NOT EXISTS counterparty_firms (
      id TEXT PRIMARY KEY,
      counterparty_id TEXT NOT NULL REFERENCES counterparties(id) ON DELETE CASCADE,
      branch_id TEXT NOT NULL REFERENCES branches(id),
      name TEXT NOT NULL,
      inn TEXT,
      bank_account TEXT,
      mfo TEXT,
      contract_id TEXT REFERENCES counterparty_contracts(id),
      is_default INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  const docCols = queryAll('PRAGMA table_info(documents)').map((c) => c.name);
  if (!docCols.includes('firm_id')) {
    run('ALTER TABLE documents ADD COLUMN firm_id TEXT REFERENCES counterparty_firms(id)');
  }
  const payCols = queryAll('PRAGMA table_info(payments)').map((c) => c.name);
  if (!payCols.includes('firm_id')) {
    run('ALTER TABLE payments ADD COLUMN firm_id TEXT REFERENCES counterparty_firms(id)');
  }
  const firmCols = queryAll('PRAGMA table_info(counterparty_firms)').map((c) => c.name);
  if (!firmCols.includes('bank_account')) {
    run('ALTER TABLE counterparty_firms ADD COLUMN bank_account TEXT');
  }
  if (!firmCols.includes('mfo')) {
    run('ALTER TABLE counterparty_firms ADD COLUMN mfo TEXT');
  }
  try {
    run('CREATE INDEX IF NOT EXISTS idx_cp_firms_counterparty ON counterparty_firms(counterparty_id, branch_id)');
    run('CREATE INDEX IF NOT EXISTS idx_cp_firms_inn ON counterparty_firms(branch_id, inn)');
  } catch {
    /* ignore */
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'counterparty_firms_v1'");
  if (!done) {
    const legacy = queryAll(`
      SELECT id, branch_id, name, inn FROM counterparties
      WHERE inn IS NOT NULL AND TRIM(inn) != ''
    `);
    for (const cp of legacy) {
      const inn = String(cp.inn).replace(/\D/g, '');
      if (inn.length !== 9) continue;
      const exists = queryOne(
        'SELECT id FROM counterparty_firms WHERE counterparty_id = ? AND inn = ?',
        [cp.id, inn],
      );
      if (exists) continue;
      run(`
        INSERT INTO counterparty_firms (id, counterparty_id, branch_id, name, inn, is_default)
        VALUES (?, ?, ?, ?, ?, 1)
      `, [uuidv4(), cp.id, cp.branch_id || 'main', cp.name, inn]);
    }
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('counterparty_firms_v1', '1')");
    saveDb();
  }

  const firmLinkDone = queryOne("SELECT value FROM settings WHERE key = 'contract_firm_link_v1'");
  if (!firmLinkDone) {
    run(`
      UPDATE counterparty_contracts
      SET firm_id = (
        SELECT f.id FROM counterparty_firms f
        WHERE f.contract_id = counterparty_contracts.id
        LIMIT 1
      )
      WHERE firm_id IS NULL
        AND EXISTS (
          SELECT 1 FROM counterparty_firms f WHERE f.contract_id = counterparty_contracts.id
        )
    `);
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('contract_firm_link_v1', '1')");
    saveDb();
  }
}

function migrateBankAccounts() {
  run(`
    CREATE TABLE IF NOT EXISTS bank_accounts (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL REFERENCES branches(id),
      name TEXT NOT NULL,
      account_number TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'UZS',
      is_default INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  try {
    run('CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_accounts_number ON bank_accounts(branch_id, account_number)');
    run('CREATE INDEX IF NOT EXISTS idx_bank_accounts_branch ON bank_accounts(branch_id, active)');
  } catch {
    /* ignore */
  }

  const payCols = queryAll('PRAGMA table_info(payments)').map((c) => c.name);
  if (!payCols.includes('bank_account_id')) {
    run('ALTER TABLE payments ADD COLUMN bank_account_id TEXT REFERENCES bank_accounts(id)');
  }
  const oblCols = queryAll('PRAGMA table_info(opening_balance_lines)').map((c) => c.name);
  if (!oblCols.includes('bank_account_id')) {
    run('ALTER TABLE opening_balance_lines ADD COLUMN bank_account_id TEXT REFERENCES bank_accounts(id)');
  }
  if (!oblCols.includes('balance_mode')) {
    run("ALTER TABLE opening_balance_lines ADD COLUMN balance_mode TEXT DEFAULT 'add'");
  }
  if (!oblCols.includes('target_amount')) {
    run('ALTER TABLE opening_balance_lines ADD COLUMN target_amount REAL');
  }
  try {
    run('CREATE INDEX IF NOT EXISTS idx_payments_bank_account ON payments(bank_account_id, date)');
  } catch {
    /* ignore */
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'bank_accounts_v1'");
  if (!done) {
    const branches = queryAll('SELECT id FROM branches');
    for (const b of branches) {
      const branchId = b.id || 'main';
      const hasPay = queryOne(
        `SELECT COUNT(*) as c FROM payments
         WHERE branch_id = ? OR (branch_id IS NULL AND ? = 'main')`,
        [branchId, branchId],
      )?.c || 0;
      if (!hasPay) {
        const hasOb = queryOne(
          `SELECT COUNT(*) as c FROM opening_balance_lines obl
           JOIN documents d ON d.id = obl.document_id
           WHERE obl.line_type = 'bank' AND d.branch_id = ?`,
          [branchId],
        )?.c || 0;
        if (!hasOb) continue;
      }

      let acc = queryOne(
        `SELECT id FROM bank_accounts WHERE branch_id = ? AND account_number = ?`,
        [branchId, '20208000707073001001'],
      );
      if (!acc) {
        const id = uuidv4();
        run(
          `INSERT INTO bank_accounts (id, branch_id, name, account_number, currency, is_default, active)
           VALUES (?, ?, ?, ?, 'UZS', 1, 1)`,
          [id, branchId, 'Основной', '20208000707073001001'],
        );
        acc = { id };
      }
      run(
        `UPDATE payments SET bank_account_id = ?
         WHERE bank_account_id IS NULL
           AND (branch_id = ? OR (branch_id IS NULL AND ? = 'main'))`,
        [acc.id, branchId, branchId],
      );
      run(
        `UPDATE opening_balance_lines
         SET bank_account_id = ?
         WHERE bank_account_id IS NULL
           AND line_type = 'bank'
           AND document_id IN (SELECT id FROM documents WHERE branch_id = ?)`,
        [acc.id, branchId],
      );
    }
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('bank_accounts_v1', '1')");
    saveDb();
  }

  const renameDone = queryOne("SELECT value FROM settings WHERE key = 'bank_account_rename_osnovnoy_v1'");
  if (!renameDone) {
    run(
      `UPDATE bank_accounts SET name = 'Основной'
       WHERE name = 'Основной сумовый' OR name = 'Основной сумовой'`,
    );
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('bank_account_rename_osnovnoy_v1', '1')");
    saveDb();
  }
}

function migrateCalculationKind() {
  const cols = queryAll('PRAGMA table_info(calculations)').map((c) => c.name);
  if (!cols.includes('kind')) {
    run("ALTER TABLE calculations ADD COLUMN kind TEXT NOT NULL DEFAULT 'razdelka'");
    run("UPDATE calculations SET kind = 'razdelka' WHERE kind IS NULL OR kind = ''");
  }
  const done = queryOne("SELECT value FROM settings WHERE key = 'calculations_kind_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('calculations_kind_v1', '1')");
    saveDb();
  }
}

function migrateProductKind() {
  const cols = queryAll('PRAGMA table_info(products)').map((c) => c.name);
  if (!cols.includes('product_kind')) {
    run("ALTER TABLE products ADD COLUMN product_kind TEXT NOT NULL DEFAULT 'goods'");
    run("UPDATE products SET product_kind = 'goods' WHERE product_kind IS NULL OR product_kind = ''");
  }
  const done = queryOne("SELECT value FROM settings WHERE key = 'product_kind_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('product_kind_v1', '1')");
    saveDb();
  }
}

function migrateUnits() {
  db.run(`
    CREATE TABLE IF NOT EXISTS units (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  const done = queryOne("SELECT value FROM settings WHERE key = 'units_v1'");
  if (!done) {
    const DEFAULT_UNITS = ['шт', 'кг', 'г', 'л', 'мл', 'м', 'м²', 'м³', 'уп', 'пач', 'кор'];
    DEFAULT_UNITS.forEach((name, index) => {
      const exists = queryOne('SELECT id FROM units WHERE name = ? COLLATE NOCASE', [name]);
      if (!exists) {
        run('INSERT INTO units (id, name, sort_order) VALUES (?, ?, ?)', [randomUUID(), name, index + 1]);
      }
    });
    const orphanUnits = queryAll(`
      SELECT DISTINCT unit as name
      FROM products
      WHERE unit IS NOT NULL AND TRIM(unit) != ''
        AND unit NOT IN (SELECT name FROM units)
    `);
    let nextSort = queryOne('SELECT COALESCE(MAX(sort_order), 0) as n FROM units').n;
    for (const row of orphanUnits) {
      const name = (row.name || '').trim();
      if (!name) continue;
      const exists = queryOne('SELECT id FROM units WHERE name = ? COLLATE NOCASE', [name]);
      if (exists) continue;
      nextSort += 1;
      run('INSERT INTO units (id, name, sort_order) VALUES (?, ?, ?)', [randomUUID(), name, nextSort]);
    }
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('units_v1', '1')");
    saveDb();
  }
}

function migrateShopOrderDocument() {
  const cols = queryAll('PRAGMA table_info(shop_orders)').map((c) => c.name);
  if (!cols.includes('document_id')) {
    run('ALTER TABLE shop_orders ADD COLUMN document_id TEXT REFERENCES documents(id)');
  }
  run('CREATE INDEX IF NOT EXISTS idx_shop_orders_document ON shop_orders(document_id)');
  const done = queryOne("SELECT value FROM settings WHERE key = 'shop_order_document_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('shop_order_document_v1', '1')");
    saveDb();
  }
}

function migrateOpeningBalance() {
  const cpCols = queryAll('PRAGMA table_info(counterparties)').map((c) => c.name);
  if (!cpCols.includes('opening_balance')) {
    run('ALTER TABLE counterparties ADD COLUMN opening_balance REAL DEFAULT 0');
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS branch_opening_balances (
      branch_id TEXT PRIMARY KEY,
      as_of_date TEXT,
      cash_balance REAL DEFAULT 0,
      notes TEXT DEFAULT '',
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE
    )
  `);

  const branches = queryAll('SELECT id FROM branches');
  for (const { id } of branches) {
    const exists = queryOne('SELECT branch_id FROM branch_opening_balances WHERE branch_id = ?', [id]);
    if (!exists) {
      run('INSERT INTO branch_opening_balances (branch_id, cash_balance, notes) VALUES (?, 0, ?)', [id, '']);
    }
  }

  saveDb();
}

function migrateOpeningBalanceDocuments() {
  db.run(`
    CREATE TABLE IF NOT EXISTS opening_balance_lines (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      line_type TEXT NOT NULL CHECK(line_type IN ('stock', 'debtor', 'creditor', 'cash', 'bank')),
      product_id TEXT REFERENCES products(id),
      variant_id TEXT REFERENCES product_variants(id),
      department_id TEXT REFERENCES departments(id),
      counterparty_id TEXT REFERENCES counterparties(id),
      quantity REAL DEFAULT 0,
      unit_cost REAL DEFAULT 0,
      amount REAL DEFAULT 0,
      comment TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    )
  `);

  const done = queryOne("SELECT value FROM settings WHERE key = 'opening_balance_docs_v1'");
  if (done) return;

  const branches = queryAll('SELECT id FROM branches');
  for (const { id: branchId } of branches) {
    const settings = queryOne('SELECT * FROM branch_opening_balances WHERE branch_id = ?', [branchId]);
    const counterparties = queryAll(
      `SELECT id, type, opening_balance FROM counterparties
       WHERE branch_id = ? AND ABS(COALESCE(opening_balance, 0)) > 0.005`,
      [branchId],
    );
    const hasCash = (settings?.cash_balance || 0) > 0;
    const hasLegacy = hasCash || counterparties.length > 0;
    if (!hasLegacy) continue;

    const docId = `legacy_ob_${branchId}`;
    const existing = queryOne('SELECT id FROM documents WHERE id = ?', [docId]);
    if (existing) continue;

    const date = settings?.as_of_date || '2020-01-01';
    const comment = settings?.notes
      ? `Перенос: ${settings.notes}`
      : 'Автоперенос начального сальдо';

    run(
      `INSERT INTO documents (id, number, type, date, comment, branch_id, total_amount, status)
       VALUES (?, '1', 'opening_balance', ?, ?, ?, 0, 'confirmed')`,
      [docId, date, comment, branchId],
    );

    let sort = 0;
    if (hasCash) {
      run(
        `INSERT INTO opening_balance_lines
          (id, document_id, line_type, amount, sort_order)
         VALUES (?, ?, 'cash', ?, ?)`,
        [`${docId}_cash`, docId, settings.cash_balance, sort++],
      );
    }

    for (const cp of counterparties) {
      const lineType = cp.type === 'supplier' ? 'creditor' : 'debtor';
      run(
        `INSERT INTO opening_balance_lines
          (id, document_id, line_type, counterparty_id, amount, sort_order)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [`${docId}_${cp.id}`, docId, lineType, cp.id, cp.opening_balance, sort++],
      );
    }

    const total = queryOne(
      'SELECT COALESCE(SUM(amount), 0) as v FROM opening_balance_lines WHERE document_id = ?',
      [docId],
    )?.v || 0;
    run('UPDATE documents SET total_amount = ? WHERE id = ?', [total, docId]);
    run("UPDATE counterparties SET opening_balance = 0 WHERE branch_id = ?", [branchId]);
    run("UPDATE branch_opening_balances SET cash_balance = 0, as_of_date = NULL WHERE branch_id = ?", [branchId]);
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('opening_balance_docs_v1', '1')");
  saveDb();
}

function migrateDocumentItemCost() {
  const itemCols = queryAll('PRAGMA table_info(document_items)').map((c) => c.name);
  if (!itemCols.includes('unit_cost')) {
    run('ALTER TABLE document_items ADD COLUMN unit_cost REAL DEFAULT 0');
  }
  if (!itemCols.includes('cost_amount')) {
    run('ALTER TABLE document_items ADD COLUMN cost_amount REAL DEFAULT 0');
  }
  const done = queryOne("SELECT value FROM settings WHERE key = 'document_item_cost_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('document_item_cost_v1', '1')");
    saveDb();
  }
}

function migrateDocumentItemNetWeight() {
  const itemCols = queryAll('PRAGMA table_info(document_items)').map((c) => c.name);
  if (!itemCols.includes('net_weight')) {
    run('ALTER TABLE document_items ADD COLUMN net_weight REAL');
  }
  const done = queryOne("SELECT value FROM settings WHERE key = 'document_item_net_weight_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('document_item_net_weight_v1', '1')");
    saveDb();
  }
}

function migrateDocumentItemCounted() {
  const itemCols = queryAll('PRAGMA table_info(document_items)').map((c) => c.name);
  if (!itemCols.includes('counted')) {
    run('ALTER TABLE document_items ADD COLUMN counted INTEGER DEFAULT 0');
  }
  const done = queryOne("SELECT value FROM settings WHERE key = 'document_item_counted_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('document_item_counted_v1', '1')");
    saveDb();
  }
}

function migrateDocumentItemBookQty() {
  const itemCols = queryAll('PRAGMA table_info(document_items)').map((c) => c.name);
  if (!itemCols.includes('book_qty')) {
    run('ALTER TABLE document_items ADD COLUMN book_qty REAL DEFAULT 0');
  }
  const done = queryOne("SELECT value FROM settings WHERE key = 'document_item_book_qty_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('document_item_book_qty_v1', '1')");
    saveDb();
  }
}

function migrateDocumentItemSortOrder() {
  const itemCols = queryAll('PRAGMA table_info(document_items)').map((c) => c.name);
  if (!itemCols.includes('sort_order')) {
    run('ALTER TABLE document_items ADD COLUMN sort_order INTEGER DEFAULT 0');
  }
  const done = queryOne("SELECT value FROM settings WHERE key = 'document_item_sort_order_v1'");
  if (done) return;

  const docs = queryAll('SELECT DISTINCT document_id FROM document_items');
  for (const d of docs) {
    const rows = queryAll(
      'SELECT id FROM document_items WHERE document_id = ? ORDER BY rowid ASC',
      [d.document_id],
    );
    rows.forEach((row, idx) => {
      run('UPDATE document_items SET sort_order = ? WHERE id = ?', [idx, row.id]);
    });
  }
  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('document_item_sort_order_v1', '1')");
  saveDb();
}

function migrateDocumentExtraCosts() {
  run(`
    CREATE TABLE IF NOT EXISTS document_extra_costs (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      title TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      capitalize INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    )
  `);
  run('CREATE INDEX IF NOT EXISTS idx_doc_extra_costs_doc ON document_extra_costs (document_id)');
  const done = queryOne("SELECT value FROM settings WHERE key = 'document_extra_costs_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('document_extra_costs_v1', '1')");
    saveDb();
  }
}

function migrateProductBranchesBackfill() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'product_branches_backfill_v1'");
  if (done) return;

  const products = queryAll('SELECT id FROM products');
  const branches = queryAll('SELECT id FROM branches');

  for (const branch of branches) {
    for (const product of products) {
      const existing = queryOne(
        'SELECT id FROM product_branches WHERE product_id = ? AND branch_id = ?',
        [product.id, branch.id],
      );
      if (existing) continue;
      run(
        `INSERT INTO product_branches (id, product_id, branch_id, visible, price)
         VALUES (?, ?, ?, 1, NULL)`,
        [uuidv4(), product.id, branch.id],
      );
    }
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('product_branches_backfill_v1', '1')");
}

function migrateShopOrders() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'shop_orders_v1'");
  if (done) return;

  run(`
    CREATE TABLE IF NOT EXISTS shop_orders (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL,
      number INTEGER NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      delivery_type TEXT NOT NULL DEFAULT 'pickup' CHECK(delivery_type IN ('pickup', 'delivery')),
      address TEXT,
      comment TEXT,
      status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new', 'processing', 'done', 'cancelled')),
      total_amount REAL NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (branch_id) REFERENCES branches(id)
    )
  `);

  run(`
    CREATE TABLE IF NOT EXISTS shop_order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      variant_id TEXT,
      product_name TEXT NOT NULL,
      variant_name TEXT,
      quantity REAL NOT NULL,
      price REAL NOT NULL,
      unit TEXT,
      line_total REAL NOT NULL,
      FOREIGN KEY (order_id) REFERENCES shop_orders(id) ON DELETE CASCADE
    )
  `);

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('shop_orders_v1', '1')");
}

function migrateShopOrdersDepartment() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'shop_orders_dept_v1'");
  if (done) return;

  const cols = queryAll('PRAGMA table_info(shop_orders)');
  if (!cols.some((col) => col.name === 'department_id')) {
    run('ALTER TABLE shop_orders ADD COLUMN department_id TEXT REFERENCES departments(id)');
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('shop_orders_dept_v1', '1')");
}

function migrateProductBranches() {
  run(`
    CREATE TABLE IF NOT EXISTS product_branches (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      visible INTEGER NOT NULL DEFAULT 1,
      price REAL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(product_id, branch_id)
    )
  `);
  run(`
    CREATE TABLE IF NOT EXISTS product_variant_branches (
      id TEXT PRIMARY KEY,
      variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
      branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      price REAL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(variant_id, branch_id)
    )
  `);
  run('CREATE INDEX IF NOT EXISTS idx_product_branches_branch ON product_branches(branch_id, visible)');
  run('CREATE INDEX IF NOT EXISTS idx_product_branches_product ON product_branches(product_id)');

  const done = queryOne("SELECT value FROM settings WHERE key = 'product_branches_v1'");
  if (done) return;

  const products = queryAll('SELECT id FROM products');
  const branches = queryAll('SELECT id FROM branches');
  for (const product of products) {
    for (const branch of branches) {
      run(
        `INSERT OR IGNORE INTO product_branches (id, product_id, branch_id, visible, price)
         VALUES (?, ?, ?, 1, NULL)`,
        [uuidv4(), product.id, branch.id],
      );
    }
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('product_branches_v1', '1')");
}

function migrateStaffLocations() {
  run(`
    CREATE TABLE IF NOT EXISTS staff_locations (
      user_id TEXT PRIMARY KEY,
      branch_id TEXT,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      accuracy REAL,
      recorded_at TEXT DEFAULT (datetime('now')),
      source TEXT DEFAULT 'pwa',
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  run(`
    CREATE TABLE IF NOT EXISTS staff_location_history (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      branch_id TEXT,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      accuracy REAL,
      recorded_at TEXT DEFAULT (datetime('now')),
      source TEXT DEFAULT 'pwa'
    )
  `);
  run('CREATE INDEX IF NOT EXISTS idx_staff_location_history_user ON staff_location_history(user_id, recorded_at DESC)');
}

function migratePushSubscriptions() {
  run(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      branch_id TEXT,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  run('CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id)');
  run('CREATE INDEX IF NOT EXISTS idx_push_subscriptions_branch ON push_subscriptions(branch_id)');
}

function migrateVisitLog() {
  run(`
    CREATE TABLE IF NOT EXISTS visit_log (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      username TEXT,
      action TEXT NOT NULL,
      success INTEGER DEFAULT 1,
      ip TEXT,
      user_agent TEXT,
      device_id TEXT,
      device_label TEXT,
      details TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  run('CREATE INDEX IF NOT EXISTS idx_visit_log_created ON visit_log(created_at DESC)');
  run('CREATE INDEX IF NOT EXISTS idx_visit_log_action ON visit_log(action)');
  run('CREATE INDEX IF NOT EXISTS idx_visit_log_username ON visit_log(username)');
}

function migrateBlockedDevices() {
  run(`
    CREATE TABLE IF NOT EXISTS blocked_devices (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL UNIQUE,
      user_id TEXT,
      ip TEXT,
      device_label TEXT,
      user_agent TEXT,
      blocked_by TEXT,
      reason TEXT,
      blocked_at TEXT DEFAULT (datetime('now')),
      expires_at TEXT
    )
  `);
  run('CREATE INDEX IF NOT EXISTS idx_blocked_devices_device ON blocked_devices(device_id)');
}

function migrateSessionsMeta() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'sessions_meta_v1'");
  if (done) return;

  const cols = queryAll('PRAGMA table_info(sessions)').map((c) => c.name);
  const adds = [
    ['ip', 'TEXT'],
    ['user_agent', 'TEXT'],
    ['device_label', 'TEXT'],
    ['device_id', 'TEXT'],
    ['last_seen_at', 'TEXT'],
    ['remember', 'INTEGER DEFAULT 0'],
  ];
  for (const [name, type] of adds) {
    if (!cols.includes(name)) {
      run(`ALTER TABLE sessions ADD COLUMN ${name} ${type}`);
    }
  }
  run('CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)');
  run('CREATE INDEX IF NOT EXISTS idx_sessions_device ON sessions(device_id)');
  run("UPDATE sessions SET last_seen_at = created_at WHERE last_seen_at IS NULL");
  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('sessions_meta_v1', '1')");
}

function migrateAuditLog() {
  run(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      username TEXT,
      action TEXT NOT NULL,
      entity_type TEXT,
      entity_id TEXT,
      details TEXT,
      ip TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  run('CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC)');
  run('CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action)');
}

function migrateMustChangePassword() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'must_change_pwd_v1'");
  if (done) return;

  const userCols = queryAll('PRAGMA table_info(users)').map((c) => c.name);
  if (!userCols.includes('must_change_password')) {
    run('ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0');
  }

  if (process.env.NODE_ENV === 'production') {
    run(
      "UPDATE users SET must_change_password = 1 WHERE LOWER(username) = 'admin' AND role = 'admin'",
    );
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('must_change_pwd_v1', '1')");
  saveDb();
}

function migrateDocumentHistoryRetention() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'document_history_retain_v1'");
  if (done) return;

  const fkRows = queryAll('PRAGMA foreign_key_list(document_history)');
  const hasCascade = fkRows.some((fk) => (
    fk.table === 'documents'
    && String(fk.on_delete || '').toUpperCase() === 'CASCADE'
  ));

  if (hasCascade) {
    rebuildTableWithRowCheck({
      table: 'document_history',
      settingKey: 'document_history_retain_v1',
      label: 'document_history_retain_v1',
      createNewSql: `
        CREATE TABLE document_history_new (
          id TEXT PRIMARY KEY,
          document_id TEXT,
          action TEXT NOT NULL,
          snapshot TEXT NOT NULL,
          changed_by TEXT DEFAULT 'system',
          created_at TEXT DEFAULT (datetime('now'))
        )
      `,
    });
    run('CREATE INDEX IF NOT EXISTS idx_document_history_document ON document_history(document_id)');
    return;
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('document_history_retain_v1', '1')");
  saveDb();
}

function migrateVariantDepartmentStockV2() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'variant_department_stock_v2'");
  if (done) return;

  backupDatabaseFile('migration-pds-v2');
  const beforeCount = queryOne('SELECT COUNT(*) as c FROM product_department_stock')?.c ?? 0;
  run(`
    DELETE FROM product_department_stock
    WHERE (variant_id IS NULL OR variant_id = '')
      AND product_id IN (SELECT id FROM products WHERE COALESCE(has_variants, 0) = 1)
  `);

  run(`
    CREATE TABLE product_department_stock_new (
      id TEXT PRIMARY KEY,
      department_id TEXT NOT NULL REFERENCES departments(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      variant_id TEXT REFERENCES product_variants(id) ON DELETE CASCADE,
      stock REAL DEFAULT 0,
      avg_cost REAL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now'))
    )
  `);

  run(`
    INSERT INTO product_department_stock_new
      (id, department_id, product_id, variant_id, stock, avg_cost, updated_at)
    SELECT id, department_id, product_id, variant_id, stock, COALESCE(avg_cost, 0), updated_at
    FROM product_department_stock
  `);

  const afterCount = queryOne('SELECT COUNT(*) as c FROM product_department_stock_new')?.c ?? 0;
  if (afterCount < beforeCount) {
    throw new Error(`variant_department_stock_v2: потеря строк (${beforeCount} → ${afterCount})`);
  }

  run('DROP TABLE product_department_stock');
  run('ALTER TABLE product_department_stock_new RENAME TO product_department_stock');

  run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pds_dept_product_variant
    ON product_department_stock(department_id, product_id, IFNULL(variant_id, ''))`);

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('variant_department_stock_v2', '1')");
  saveDb();
}

function migrateVariantDepartmentStock() {
  const pdsCols = queryAll('PRAGMA table_info(product_department_stock)').map((c) => c.name);
  if (!pdsCols.includes('variant_id')) {
    run('ALTER TABLE product_department_stock ADD COLUMN variant_id TEXT REFERENCES product_variants(id) ON DELETE CASCADE');
  }

  run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pds_dept_product_variant
    ON product_department_stock(department_id, product_id, IFNULL(variant_id, ''))`);

  const done = queryOne("SELECT value FROM settings WHERE key = 'variant_department_stock_v1'");
  if (done) return;

  const variants = queryAll(`
    SELECT pv.id, pv.product_id, pv.stock, pv.price, p.id as pid
    FROM product_variants pv
    JOIN products p ON p.id = pv.product_id
    WHERE COALESCE(pv.stock, 0) != 0
  `);

  for (const variant of variants) {
    const defaultDept = queryOne(`
      SELECT id FROM departments
      WHERE branch_id = 'main' AND active = 1
      ORDER BY id = 'main_wh' DESC, name
      LIMIT 1
    `);
    if (!defaultDept) continue;

    const existing = queryOne(
      `SELECT id FROM product_department_stock
       WHERE department_id = ? AND product_id = ? AND variant_id = ?`,
      [defaultDept.id, variant.product_id, variant.id],
    );
    if (existing) continue;

    run(
      `INSERT INTO product_department_stock (id, department_id, product_id, variant_id, stock, avg_cost)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [uuidv4(), defaultDept.id, variant.product_id, variant.id, variant.stock, variant.price || 0],
    );
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('variant_department_stock_v1', '1')");
  saveDb();
}

function migrateDepartmentAvgCost() {
  const pdsCols = queryAll('PRAGMA table_info(product_department_stock)').map((c) => c.name);
  if (!pdsCols.includes('avg_cost')) {
    run('ALTER TABLE product_department_stock ADD COLUMN avg_cost REAL DEFAULT 0');
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'department_avg_cost_v1'");
  if (done) return;

  const rows = queryAll(`
    SELECT pds.department_id, pds.product_id, pds.stock, p.price
    FROM product_department_stock pds
    JOIN products p ON p.id = pds.product_id
    WHERE pds.stock != 0 AND COALESCE(pds.avg_cost, 0) = 0
  `);
  for (const row of rows) {
    run(
      'UPDATE product_department_stock SET avg_cost = ? WHERE department_id = ? AND product_id = ?',
      [row.price || 0, row.department_id, row.product_id],
    );
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('department_avg_cost_v1', '1')");
  saveDb();
}

function migrateProductVariants() {
  const prodCols = queryAll('PRAGMA table_info(products)').map((c) => c.name);
  if (!prodCols.includes('has_variants')) {
    run('ALTER TABLE products ADD COLUMN has_variants INTEGER DEFAULT 0');
  }

  run(`
    CREATE TABLE IF NOT EXISTS product_variants (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      price REAL NOT NULL DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  const imgCols = queryAll('PRAGMA table_info(product_images)').map((c) => c.name);
  if (!imgCols.includes('variant_id')) {
    run('ALTER TABLE product_images ADD COLUMN variant_id TEXT REFERENCES product_variants(id) ON DELETE CASCADE');
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'product_variants_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('product_variants_v1', '1')");
    saveDb();
  }
}

function migrateProductVariantArchive() {
  const variantCols = queryAll('PRAGMA table_info(product_variants)').map((c) => c.name);
  if (!variantCols.includes('archived')) {
    run('ALTER TABLE product_variants ADD COLUMN archived INTEGER DEFAULT 0');
  }
}

function migrateProductArchive() {
  const prodCols = queryAll('PRAGMA table_info(products)').map((c) => c.name);
  if (!prodCols.includes('archived')) {
    run('ALTER TABLE products ADD COLUMN archived INTEGER DEFAULT 0');
  }
}

function migrateProductVariantStock() {
  const variantCols = queryAll('PRAGMA table_info(product_variants)').map((c) => c.name);
  if (!variantCols.includes('stock')) {
    run('ALTER TABLE product_variants ADD COLUMN stock REAL DEFAULT 0');
  }

  const itemCols = queryAll('PRAGMA table_info(document_items)').map((c) => c.name);
  if (!itemCols.includes('variant_id')) {
    run('ALTER TABLE document_items ADD COLUMN variant_id TEXT REFERENCES product_variants(id)');
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'product_variant_stock_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('product_variant_stock_v1', '1')");
    saveDb();
  }
}

function migrateCounterpartyContracts() {
  run(`
    CREATE TABLE IF NOT EXISTS counterparty_contracts (
      id TEXT PRIMARY KEY,
      counterparty_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      number TEXT NOT NULL,
      title TEXT,
      date TEXT,
      end_date TEXT,
      direction TEXT,
      amount REAL DEFAULT 0,
      is_default INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (counterparty_id) REFERENCES counterparties(id) ON DELETE CASCADE
    )
  `);

  const contractCols = queryAll('PRAGMA table_info(counterparty_contracts)').map((c) => c.name);
  if (!contractCols.includes('title')) {
    run('ALTER TABLE counterparty_contracts ADD COLUMN title TEXT');
  }
  if (!contractCols.includes('end_date')) {
    run('ALTER TABLE counterparty_contracts ADD COLUMN end_date TEXT');
  }
  if (!contractCols.includes('direction')) {
    run('ALTER TABLE counterparty_contracts ADD COLUMN direction TEXT');
  }
  if (!contractCols.includes('amount')) {
    run('ALTER TABLE counterparty_contracts ADD COLUMN amount REAL DEFAULT 0');
  }
  if (!contractCols.includes('firm_id')) {
    run('ALTER TABLE counterparty_contracts ADD COLUMN firm_id TEXT');
  }
  try {
    run('CREATE INDEX IF NOT EXISTS idx_cp_contracts_firm ON counterparty_contracts(firm_id)');
  } catch {
    /* ignore */
  }

  const docCols = queryAll('PRAGMA table_info(documents)').map((c) => c.name);
  if (!docCols.includes('contract_id')) {
    run('ALTER TABLE documents ADD COLUMN contract_id TEXT REFERENCES counterparty_contracts(id)');
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'counterparty_contracts_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('counterparty_contracts_v1', '1')");
    saveDb();
  }
}

function migrateReturnSupplierSourceDocument() {
  const cols = queryAll('PRAGMA table_info(documents)').map((c) => c.name);
  if (!cols.includes('source_document_id')) {
    run('ALTER TABLE documents ADD COLUMN source_document_id TEXT REFERENCES documents(id)');
  }
  run('CREATE INDEX IF NOT EXISTS idx_documents_source_document ON documents(source_document_id)');

  const done = queryOne("SELECT value FROM settings WHERE key = 'return_supplier_source_doc_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('return_supplier_source_doc_v1', '1')");
    saveDb();
  }
}

function migrateDocNumberPerType() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'doc_number_per_type_v1'");
  if (done) return;

  backupDatabaseFile('migration-doc-number');

  run("UPDATE documents SET branch_id = COALESCE(NULLIF(branch_id, ''), NULLIF(from_branch_id, ''), 'main')");

  rebuildTableWithRowCheck({
    table: 'documents',
    label: 'doc_number_per_type_v1',
    settingKey: 'doc_number_per_type_v1',
    createNewSql: `
      CREATE TABLE documents_new (
        id TEXT PRIMARY KEY,
        number TEXT NOT NULL,
        type TEXT NOT NULL,
        counterparty_id TEXT,
        contract_id TEXT,
        source_document_id TEXT,
        date TEXT NOT NULL,
        comment TEXT,
        from_location TEXT,
        to_location TEXT,
        branch_id TEXT,
        from_branch_id TEXT,
        to_branch_id TEXT,
        from_department_id TEXT,
        to_department_id TEXT,
        total_amount REAL DEFAULT 0,
        status TEXT DEFAULT 'draft',
        calculation_id TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        UNIQUE(branch_id, type, number)
      )
    `,
  });
}

function migrateProductImages() {
  db.run(`
    CREATE TABLE IF NOT EXISTS product_images (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      original_name TEXT,
      mime_type TEXT NOT NULL,
      media_type TEXT NOT NULL CHECK(media_type IN ('photo', 'gif')),
      size INTEGER NOT NULL,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    )
  `);

  const done = queryOne("SELECT value FROM settings WHERE key = 'product_images_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('product_images_v1', '1')");
    saveDb();
  }

  const cols = queryAll('PRAGMA table_info(product_images)').map((c) => c.name);
  if (!cols.includes('is_primary')) {
    run('ALTER TABLE product_images ADD COLUMN is_primary INTEGER DEFAULT 0');
    saveDb();
  }
}

function migrateProductCategories() {
  db.run(`
    CREATE TABLE IF NOT EXISTS product_categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  const prodCols = queryAll('PRAGMA table_info(products)').map((c) => c.name);
  if (!prodCols.includes('category_id')) {
    run('ALTER TABLE products ADD COLUMN category_id TEXT REFERENCES product_categories(id)');
  }
  if (!prodCols.includes('barcode')) {
    run('ALTER TABLE products ADD COLUMN barcode TEXT');
  }
  if (!prodCols.includes('net_weight')) {
    run('ALTER TABLE products ADD COLUMN net_weight REAL');
  }
  if (!prodCols.includes('gross_weight')) {
    run('ALTER TABLE products ADD COLUMN gross_weight REAL');
  }
  if (!prodCols.includes('keywords')) {
    run('ALTER TABLE products ADD COLUMN keywords TEXT');
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'product_categories_v1'");
  if (!done) {
    run("INSERT OR IGNORE INTO product_categories (id, name, sort_order) VALUES ('other', 'Прочее', 999)");
    run("INSERT OR IGNORE INTO product_categories (id, name, sort_order) VALUES ('electronics', 'Электроника', 1)");
    run("UPDATE products SET category_id = 'other' WHERE category_id IS NULL OR category_id = ''");
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('product_categories_v1', '1')");
    saveDb();
  }

  migrateProductSubcategories();
}

function migrateProductSubcategories() {
  const cols = queryAll('PRAGMA table_info(product_categories)').map((c) => c.name);
  if (!cols.includes('parent_id')) {
    run('ALTER TABLE product_categories ADD COLUMN parent_id TEXT REFERENCES product_categories(id)');
    saveDb();
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'product_subcategories_v1'");
  if (done) return;

  db.run(`
    CREATE TABLE product_categories_new (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      parent_id TEXT REFERENCES product_categories(id),
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  run(`
    INSERT INTO product_categories_new (id, name, parent_id, sort_order, created_at)
    SELECT id, name, NULL, sort_order, created_at FROM product_categories
  `);
  run('DROP TABLE product_categories');
  run('ALTER TABLE product_categories_new RENAME TO product_categories');
  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('product_subcategories_v1', '1')");
  saveDb();
}

function migrateCounterpartiesBranch() {
  const cpCols = queryAll('PRAGMA table_info(counterparties)').map((c) => c.name);
  if (!cpCols.includes('branch_id')) {
    run('ALTER TABLE counterparties ADD COLUMN branch_id TEXT REFERENCES branches(id)');
  }

  const psCols = queryAll('PRAGMA table_info(product_suppliers)').map((c) => c.name);
  if (!psCols.includes('branch_id')) {
    run('ALTER TABLE product_suppliers ADD COLUMN branch_id TEXT REFERENCES branches(id)');
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'counterparties_branch_v1'");
  if (done) return;

  run("UPDATE counterparties SET branch_id = 'main' WHERE branch_id IS NULL OR branch_id = ''");
  run("UPDATE product_suppliers SET branch_id = 'main' WHERE branch_id IS NULL OR branch_id = ''");
  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('counterparties_branch_v1', '1')");
  saveDb();
}

function migrateBranches() {
  db.run(`
    CREATE TABLE IF NOT EXISTS branches (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      address TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS product_branch_stock (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      stock REAL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      UNIQUE(branch_id, product_id)
    )
  `);

  const done = queryOne("SELECT value FROM settings WHERE key = 'branches_v1'");
  if (done) return;

  const mainExists = queryOne('SELECT id FROM branches WHERE id = ?', ['main']);
  if (!mainExists) {
    run('INSERT INTO branches (id, name, address, active) VALUES (?, ?, ?, 1)', ['main', 'Главный филиал', '']);
  }

  const userCols = queryAll('PRAGMA table_info(users)').map((c) => c.name);
  if (!userCols.includes('branch_id')) {
    run('ALTER TABLE users ADD COLUMN branch_id TEXT REFERENCES branches(id)');
  }

  const docCols = queryAll('PRAGMA table_info(documents)').map((c) => c.name);
  if (!docCols.includes('branch_id')) {
    run('ALTER TABLE documents ADD COLUMN branch_id TEXT REFERENCES branches(id)');
  }
  if (!docCols.includes('from_branch_id')) {
    run('ALTER TABLE documents ADD COLUMN from_branch_id TEXT REFERENCES branches(id)');
  }
  if (!docCols.includes('to_branch_id')) {
    run('ALTER TABLE documents ADD COLUMN to_branch_id TEXT REFERENCES branches(id)');
  }

  const payCols = queryAll('PRAGMA table_info(payments)').map((c) => c.name);
  if (!payCols.includes('branch_id')) {
    run('ALTER TABLE payments ADD COLUMN branch_id TEXT REFERENCES branches(id)');
  }

  run("UPDATE documents SET branch_id = 'main' WHERE branch_id IS NULL OR branch_id = ''");
  run("UPDATE payments SET branch_id = 'main' WHERE branch_id IS NULL OR branch_id = ''");

  const products = queryAll('SELECT id, stock FROM products');
  for (const p of products) {
    const existing = queryOne(
      'SELECT id FROM product_branch_stock WHERE branch_id = ? AND product_id = ?',
      ['main', p.id],
    );
    if (!existing) {
      run(
        'INSERT INTO product_branch_stock (id, branch_id, product_id, stock) VALUES (?, ?, ?, ?)',
        [uuidv4(), 'main', p.id, p.stock || 0],
      );
    }
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('branches_v1', '1')");
  saveDb();
}

/** Undo mistaken Mahalle 90 rename — restore branch label Tandoor */
function migrateBranchRestoreTandoor() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'branch_restore_tandoor_v1'");
  if (done) return;
  run(`UPDATE branches SET name = 'Tandoor' WHERE name = 'Mahalle 90'`);
  run("DELETE FROM settings WHERE key = 'branch_rename_mahalle90_v1'");
  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('branch_restore_tandoor_v1', '1')");
  if (!usePostgres) saveDb();
}

function migrateDepartments() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'departments_v1'");
  if (done) return;

  run(`
    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL REFERENCES branches(id),
      name TEXT NOT NULL,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  run(`
    CREATE TABLE IF NOT EXISTS product_department_stock (
      id TEXT PRIMARY KEY,
      department_id TEXT NOT NULL REFERENCES departments(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      stock REAL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(department_id, product_id)
    )
  `);

  const docCols = queryAll('PRAGMA table_info(documents)').map((c) => c.name);
  if (!docCols.includes('from_department_id')) {
    run('ALTER TABLE documents ADD COLUMN from_department_id TEXT REFERENCES departments(id)');
  }
  if (!docCols.includes('to_department_id')) {
    run('ALTER TABLE documents ADD COLUMN to_department_id TEXT REFERENCES departments(id)');
  }

  run("INSERT OR IGNORE INTO departments (id, branch_id, name, active) VALUES ('main_wh', 'main', 'Склад', 1)");

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('departments_v1', '1')");
  saveDb();
}

function migrateRazdelka() {
  const itemCols = queryAll('PRAGMA table_info(document_items)').map((c) => c.name);
  if (!itemCols.includes('item_role')) {
    run("ALTER TABLE document_items ADD COLUMN item_role TEXT DEFAULT 'input'");
    run("UPDATE document_items SET item_role = 'input' WHERE item_role IS NULL OR item_role = ''");
  }
  if (!itemCols.includes('toza')) {
    run('ALTER TABLE document_items ADD COLUMN toza REAL DEFAULT 0');
  }
  if (!itemCols.includes('qiymali')) {
    run('ALTER TABLE document_items ADD COLUMN qiymali REAL DEFAULT 0');
  }
  if (!itemCols.includes('otkhod')) {
    run('ALTER TABLE document_items ADD COLUMN otkhod REAL DEFAULT 0');
  }

  try {
    db.run(`INSERT INTO documents (id, number, type, date, total_amount, status)
      VALUES ('__migrate_razdelka__', '__migrate_razdelka__', 'razdelka', '2026-01-01', 0, 'draft')`);
    db.run(`DELETE FROM documents WHERE id='__migrate_razdelka__'`);
  } catch {
    migrateDocumentsTableRazdelka();
  }

  run("INSERT OR IGNORE INTO departments (id, branch_id, name, active) VALUES ('razdel_cn', 'main', 'Разделочный цех', 1)");

  const done = queryOne("SELECT value FROM settings WHERE key = 'razdelka_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('razdelka_v1', '1')");
    saveDb();
  }
}

function migrateCalculations() {
  run(`
    CREATE TABLE IF NOT EXISTS calculations (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL REFERENCES branches(id),
      name TEXT NOT NULL,
      source_product_id TEXT NOT NULL REFERENCES products(id),
      base_quantity REAL DEFAULT 1,
      active INTEGER DEFAULT 1,
      comment TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    )
  `);

  run(`
    CREATE TABLE IF NOT EXISTS calculation_items (
      id TEXT PRIMARY KEY,
      calculation_id TEXT NOT NULL REFERENCES calculations(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity REAL NOT NULL,
      price REAL DEFAULT 0,
      sort_order INTEGER DEFAULT 0
    )
  `);

  const done = queryOne("SELECT value FROM settings WHERE key = 'calculations_v1'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('calculations_v1', '1')");
    saveDb();
  }
}

function migrateCalculationsV2() {
  run(`
    CREATE TABLE IF NOT EXISTS calculation_sources (
      id TEXT PRIMARY KEY,
      calculation_id TEXT NOT NULL REFERENCES calculations(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity REAL NOT NULL DEFAULT 1,
      sort_order INTEGER DEFAULT 0
    )
  `);

  const itemCols = queryAll('PRAGMA table_info(calculation_items)').map((c) => c.name);
  if (!itemCols.includes('is_waste')) {
    run('ALTER TABLE calculation_items ADD COLUMN is_waste INTEGER DEFAULT 0');
  }

  const docCols = queryAll('PRAGMA table_info(documents)').map((c) => c.name);
  if (!docCols.includes('calculation_id')) {
    run('ALTER TABLE documents ADD COLUMN calculation_id TEXT REFERENCES calculations(id)');
  }

  const calcs = queryAll('SELECT id, source_product_id, base_quantity FROM calculations');
  for (const calc of calcs) {
    const hasSources = queryOne(
      'SELECT 1 as ok FROM calculation_sources WHERE calculation_id = ? LIMIT 1',
      [calc.id],
    );
    if (!hasSources && calc.source_product_id) {
      run(`
        INSERT INTO calculation_sources (id, calculation_id, product_id, quantity, sort_order)
        VALUES (?, ?, ?, ?, 0)
      `, [uuidv4(), calc.id, calc.source_product_id, calc.base_quantity || 1]);
    }
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'calculations_v2'");
  if (!done) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('calculations_v2', '1')");
    saveDb();
  }
}

function migrateCalculationsVariants() {
  const srcCols = queryAll('PRAGMA table_info(calculation_sources)').map((c) => c.name);
  if (!srcCols.includes('variant_id')) {
    run('ALTER TABLE calculation_sources ADD COLUMN variant_id TEXT REFERENCES product_variants(id) ON DELETE SET NULL');
  }

  const itemCols = queryAll('PRAGMA table_info(calculation_items)').map((c) => c.name);
  if (!itemCols.includes('variant_id')) {
    run('ALTER TABLE calculation_items ADD COLUMN variant_id TEXT REFERENCES product_variants(id) ON DELETE SET NULL');
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'calculations_variants_v1'");
  if (done) return;

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('calculations_variants_v1', '1')");
  saveDb();
}

function migrateDocumentsTableRazdelka() {
  const hasSourceDoc = queryAll('PRAGMA table_info(documents)').some((c) => c.name === 'source_document_id');
  db.run(`
    CREATE TABLE documents_new (
      id TEXT PRIMARY KEY,
      number TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK(type IN ('prihod', 'rashod', 'return_supplier', 'peremeshchenie', 'razdelka')),
      counterparty_id TEXT,
      source_document_id TEXT,
      date TEXT NOT NULL,
      comment TEXT,
      from_location TEXT,
      to_location TEXT,
      branch_id TEXT REFERENCES branches(id),
      from_branch_id TEXT REFERENCES branches(id),
      to_branch_id TEXT REFERENCES branches(id),
      from_department_id TEXT REFERENCES departments(id),
      to_department_id TEXT REFERENCES departments(id),
      total_amount REAL DEFAULT 0,
      status TEXT DEFAULT 'draft' CHECK(status IN ('draft', 'confirmed', 'cancelled')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (counterparty_id) REFERENCES counterparties(id)
    )
  `);
  db.run(`
    INSERT INTO documents_new (
      id, number, type, counterparty_id, date, comment, from_location, to_location,
      branch_id, from_branch_id, to_branch_id, from_department_id, to_department_id, source_document_id,
      total_amount, status, created_at, updated_at
    )
    SELECT
      id, number, type, counterparty_id, date, comment, from_location, to_location,
      branch_id, from_branch_id, to_branch_id, from_department_id, to_department_id, ${hasSourceDoc ? 'source_document_id' : 'NULL'},
      total_amount, status, created_at, updated_at
    FROM documents
  `);
  db.run('DROP TABLE documents');
  db.run('ALTER TABLE documents_new RENAME TO documents');
  saveDb();
}

function migrateCashArticles() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'cash_articles_v1'");
  if (done) return;

  run(`
    CREATE TABLE IF NOT EXISTS cash_articles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('income', 'expense')),
      sort_order INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1
    )
  `);

  const payCols = queryAll('PRAGMA table_info(payments)').map((c) => c.name);
  if (!payCols.includes('article_id')) {
    run('ALTER TABLE payments ADD COLUMN article_id TEXT REFERENCES cash_articles(id)');
  }

  const incomeArticles = [
    ['ca_inc_sales', 'Выручка', 1],
    ['ca_inc_return', 'Возврат', 2],
    ['ca_inc_other', 'Прочий приход', 3],
  ];
  const expenseArticles = [
    ['ca_exp_purchase', 'Закуп', 1],
    ['ca_exp_salary', 'Зарплата', 2],
    ['ca_exp_rent', 'Аренда', 3],
    ['ca_exp_household', 'Хозрасходы', 4],
    ['ca_exp_other', 'Прочий расход', 5],
  ];

  for (const [id, name, sort] of incomeArticles) {
    run(
      'INSERT OR IGNORE INTO cash_articles (id, name, direction, sort_order, active) VALUES (?, ?, ?, ?, 1)',
      [id, name, 'income', sort],
    );
  }
  for (const [id, name, sort] of expenseArticles) {
    run(
      'INSERT OR IGNORE INTO cash_articles (id, name, direction, sort_order, active) VALUES (?, ?, ?, ?, 1)',
      [id, name, 'expense', sort],
    );
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('cash_articles_v1', '1')");
  saveDb();
}

function migrateCashArticlesBranch() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'cash_articles_branch_v1'");
  if (done) return;

  ensureMainBranchExists();

  const cols = queryAll('PRAGMA table_info(cash_articles)').map((c) => c.name);
  if (!cols.includes('branch_id')) {
    run('ALTER TABLE cash_articles ADD COLUMN branch_id TEXT REFERENCES branches(id)');
  }
  if (!cols.includes('code')) {
    run('ALTER TABLE cash_articles ADD COLUMN code TEXT');
  }

  db.run('PRAGMA foreign_keys = OFF');
  try {
    for (const [legacyId, code] of Object.entries(LEGACY_ARTICLE_CODES)) {
      run("UPDATE cash_articles SET branch_id = 'main', code = ? WHERE id = ?", [code, legacyId]);
    }
    run("UPDATE cash_articles SET branch_id = 'main' WHERE branch_id IS NULL OR branch_id = ''");

    const branches = queryAll('SELECT id FROM branches');
    for (const branch of branches) {
      for (const article of DEFAULT_CASH_ARTICLES) {
        const id = cashArticleId(branch.id, article.code);
        run(
          `INSERT OR IGNORE INTO cash_articles
            (id, name, direction, sort_order, active, branch_id, code)
           VALUES (?, ?, ?, ?, 1, ?, ?)`,
          [id, article.name, article.direction, article.sort_order, branch.id, article.code],
        );
      }
    }

    for (const [legacyId, code] of Object.entries(LEGACY_ARTICLE_CODES)) {
      run(
        `UPDATE payments
         SET article_id = COALESCE(NULLIF(branch_id, ''), 'main') || '__' || ?
         WHERE article_id = ?`,
        [code, legacyId],
      );
    }

    for (const [legacyId] of Object.entries(LEGACY_ARTICLE_CODES)) {
      const refs = queryOne('SELECT COUNT(*) as c FROM payments WHERE article_id = ?', [legacyId])?.c ?? 0;
      if (refs === 0) {
        run('DELETE FROM cash_articles WHERE id = ?', [legacyId]);
      }
    }

    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('cash_articles_branch_v1', '1')");
  } finally {
    db.run('PRAGMA foreign_keys = ON');
  }
}

function migrateCashArticlesSurplusShortage() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'cash_articles_surplus_v1'");
  if (done) return;

  ensureMainBranchExists();

  const extraArticles = DEFAULT_CASH_ARTICLES.filter(
    (a) => a.code === 'inc_surplus' || a.code === 'exp_shortage',
  );

  const branchIds = new Set(queryAll('SELECT id FROM branches').map((b) => b.id));
  for (const row of queryAll('SELECT DISTINCT branch_id as id FROM cash_articles WHERE branch_id IS NOT NULL')) {
    branchIds.add(row.id);
  }
  if (!branchIds.size) branchIds.add('main');

  for (const branchId of branchIds) {
    for (const article of extraArticles) {
      const id = cashArticleId(branchId, article.code);
      run(
        `INSERT OR IGNORE INTO cash_articles
          (id, name, direction, sort_order, active, branch_id, code)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        [id, article.name, article.direction, article.sort_order, branchId, article.code],
      );
    }
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('cash_articles_surplus_v1', '1')");
  saveDb();
}

function migrateCashArticlesClientDebt() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'cash_articles_client_debt_v1'");
  if (done) return;

  ensureMainBranchExists();

  const extraArticles = DEFAULT_CASH_ARTICLES.filter((a) => a.code === 'exp_client_debt');

  const branchIds = new Set(queryAll('SELECT id FROM branches').map((b) => b.id));
  for (const row of queryAll('SELECT DISTINCT branch_id as id FROM cash_articles WHERE branch_id IS NOT NULL')) {
    branchIds.add(row.id);
  }
  if (!branchIds.size) branchIds.add('main');

  for (const branchId of branchIds) {
    for (const article of extraArticles) {
      const id = cashArticleId(branchId, article.code);
      run(
        `INSERT OR IGNORE INTO cash_articles
          (id, name, direction, sort_order, active, branch_id, code)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        [id, article.name, article.direction, article.sort_order, branchId, article.code],
      );
    }
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('cash_articles_client_debt_v1', '1')");
  saveDb();
}

function migrateCashArticlesDebtReturn() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'cash_articles_debt_return_v1'");
  if (done) return;

  ensureMainBranchExists();

  const extraArticles = DEFAULT_CASH_ARTICLES.filter((a) => a.code === 'inc_debt_return');

  const branchIds = new Set(queryAll('SELECT id FROM branches').map((b) => b.id));
  for (const row of queryAll('SELECT DISTINCT branch_id as id FROM cash_articles WHERE branch_id IS NOT NULL')) {
    branchIds.add(row.id);
  }
  if (!branchIds.size) branchIds.add('main');

  for (const branchId of branchIds) {
    for (const article of extraArticles) {
      const id = cashArticleId(branchId, article.code);
      run(
        `INSERT OR IGNORE INTO cash_articles
          (id, name, direction, sort_order, active, branch_id, code)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        [id, article.name, article.direction, article.sort_order, branchId, article.code],
      );
    }
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('cash_articles_debt_return_v1', '1')");
  saveDb();
}

function migrateCashArticlesBankService() {
  ensureMainBranchExists();

  const extraArticles = DEFAULT_CASH_ARTICLES.filter((a) => a.code === 'exp_bank_service');

  const branchIds = new Set(queryAll('SELECT id FROM branches').map((b) => b.id));
  for (const row of queryAll('SELECT DISTINCT branch_id as id FROM cash_articles WHERE branch_id IS NOT NULL')) {
    branchIds.add(row.id);
  }
  if (!branchIds.size) branchIds.add('main');

  for (const branchId of branchIds) {
    for (const article of extraArticles) {
      const id = cashArticleId(branchId, article.code);
      run(
        `INSERT OR IGNORE INTO cash_articles
          (id, name, direction, sort_order, active, branch_id, code)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        [id, article.name, article.direction, article.sort_order, branchId, article.code],
      );
    }
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'cash_articles_bank_service_v1'");
  if (done) return;

  // firm_id появляется позже в migrateCounterpartyFirms — не ломаем свежую SQLite
  const payCols = queryAll('PRAGMA table_info(payments)').map((c) => c.name);
  const clearFirmSql = payCols.includes('firm_id') ? ',\n             firm_id = NULL' : '';

  for (const branchId of branchIds) {
    for (const article of extraArticles) {
      const id = cashArticleId(branchId, article.code);
      // Already imported bank commissions → «Услуга банка» (без ложного контрагента)
      run(
        `UPDATE payments
         SET article_id = ?,
             counterparty_id = NULL${clearFirmSql}
         WHERE type = 'other_expense'
           AND (branch_id = ? OR (branch_id IS NULL AND ? = 'main'))
           AND (
             comment LIKE '%комиссионн%'
             OR comment LIKE '%оп.обс%'
             OR comment LIKE '%оп обс%'
             OR comment LIKE '%услуг%банка%'
           )
           AND (
             article_id IS NULL
             OR article_id = ''
             OR article_id LIKE '%exp_other%'
             OR article_id = 'ca_exp_other'
           )`,
        [id, branchId, branchId],
      );
    }
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('cash_articles_bank_service_v1', '1')");
  saveDb();
}

function uuidv4() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

function migrateRolesBranch() {
  const cols = queryAll('PRAGMA table_info(roles)').map((c) => c.name);
  if (!cols.includes('branch_id')) {
    run('ALTER TABLE roles ADD COLUMN branch_id TEXT REFERENCES branches(id)');
  }

  const done = queryOne("SELECT value FROM settings WHERE key = 'roles_branch_v1'");
  if (done) return;

  ensureMainBranchExists();
  run("UPDATE roles SET branch_id = NULL WHERE id = 'admin'");

  const validBranchIds = new Set(queryAll('SELECT id FROM branches').map((b) => b.id));
  validBranchIds.add('main');
  const roles = queryAll("SELECT id FROM roles WHERE id != 'admin'");
  for (const { id } of roles) {
    const branchRows = queryAll(
      'SELECT DISTINCT branch_id FROM users WHERE role = ? AND branch_id IS NOT NULL',
      [id],
    ).filter((row) => validBranchIds.has(row.branch_id));
    if (branchRows.length === 0) {
      run("UPDATE roles SET branch_id = 'main' WHERE id = ?", [id]);
    } else if (branchRows.length === 1) {
      run('UPDATE roles SET branch_id = ? WHERE id = ?', [branchRows[0].branch_id, id]);
    } else {
      const [firstBranch, ...otherBranches] = branchRows.map((r) => r.branch_id);
      run('UPDATE roles SET branch_id = ? WHERE id = ?', [firstBranch, id]);
      for (const branchId of otherBranches) {
        try {
          cloneRoleForBranch(id, branchId);
        } catch (err) {
          console.error(`⚠️ Роль ${id} / филиал ${branchId}: ${err.message}`);
        }
      }
    }
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('roles_branch_v1', '1')");
  saveDb();
}

function cloneRoleForBranch(roleId, branchId) {
  if (!branchId) throw new Error('Не указан филиал');
  ensureMainBranchExists();

  let newId = `${roleId}_${branchId}`.replace(/[^a-z0-9_]/g, '_').slice(0, 32);
  let suffix = 1;
  while (queryOne('SELECT id FROM roles WHERE id = ?', [newId])) {
    newId = `${roleId}_${branchId}_${suffix}`.replace(/[^a-z0-9_]/g, '_').slice(0, 32);
    suffix += 1;
    if (suffix > 100) throw new Error('Не удалось сгенерировать уникальный код роли');
  }

  const src = queryOne('SELECT label, description, is_system FROM roles WHERE id = ?', [roleId]);
  if (!src) return;

  run(
    'INSERT INTO roles (id, label, description, is_system, branch_id) VALUES (?, ?, ?, ?, ?)',
    [newId, src.label, src.description, src.is_system, branchId],
  );

  const perms = queryAll('SELECT permission FROM role_permissions WHERE role = ?', [roleId]);
  for (const { permission } of perms) {
    run('INSERT OR IGNORE INTO role_permissions (role, permission) VALUES (?, ?)', [newId, permission]);
  }

  run('UPDATE users SET role = ? WHERE role = ? AND branch_id = ?', [newId, roleId, branchId]);
}

function migrateRolesFlexible() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'roles_flexible_v1'");
  if (done) return;
  run("UPDATE roles SET is_system = 0 WHERE id != 'admin'");
  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('roles_flexible_v1', '1')");
  saveDb();
}

function migrateRolesAndUsers() {
  db.run(`
    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      description TEXT DEFAULT '',
      is_system INTEGER DEFAULT 0
    )
  `);

  const migrated = queryOne("SELECT value FROM settings WHERE key = 'users_role_v2'");
  if (!migrated) {
    migrateUsersTableWithoutRoleCheck();
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('users_role_v2', '1')");
    saveDb();
  }
}

function migrateUsersTableWithoutRoleCheck() {
  db.run(`
    CREATE TABLE users_new (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  db.run(`
    INSERT INTO users_new (id, username, password_hash, name, role, active, created_at)
    SELECT id, username, password_hash, name, role, active, created_at FROM users
  `);
  db.run('DROP TABLE users');
  db.run('ALTER TABLE users_new RENAME TO users');
}

function migrateDocumentsTable() {
  const hasSourceDoc = queryAll('PRAGMA table_info(documents)').some((c) => c.name === 'source_document_id');
  db.run(`
    CREATE TABLE documents_new (
      id TEXT PRIMARY KEY,
      number TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK(type IN ('prihod', 'rashod', 'return_supplier', 'peremeshchenie')),
      counterparty_id TEXT,
      source_document_id TEXT,
      date TEXT NOT NULL,
      comment TEXT,
      from_location TEXT,
      to_location TEXT,
      total_amount REAL DEFAULT 0,
      status TEXT DEFAULT 'draft' CHECK(status IN ('draft', 'confirmed', 'cancelled')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (counterparty_id) REFERENCES counterparties(id)
    )
  `);
  db.run(`
    INSERT INTO documents_new (id, number, type, counterparty_id, source_document_id, date, comment, from_location, to_location, total_amount, status, created_at, updated_at)
    SELECT id, number, type, counterparty_id, ${hasSourceDoc ? 'source_document_id' : 'NULL'}, date, comment, NULL, NULL, total_amount, status, created_at, updated_at FROM documents
  `);
  db.run('DROP TABLE documents');
  db.run('ALTER TABLE documents_new RENAME TO documents');
  saveDb();
}

function isDemoSeedDisabled() {
  if (process.env.DISABLE_DEMO_SEED === '1' || process.env.DISABLE_DEMO_SEED === 'true') return true;
  return process.env.NODE_ENV === 'production';
}

function seedIfEmpty() {
  const seeded = queryOne("SELECT value FROM settings WHERE key = 'demo_seed_done'");
  if (seeded) return;

  const productCount = queryOne('SELECT COUNT(*) as c FROM products').c;
  const counterpartyCount = queryOne('SELECT COUNT(*) as c FROM counterparties').c;
  if (productCount > 0 || counterpartyCount > 0) {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('demo_seed_done', '1')");
    saveDb();
    return;
  }

  const richBackup = listBackups().find((b) => b.size > 260000);
  if (richBackup && !usePostgres) {
    console.warn('');
    console.warn('⚠️  База пустая, но в data/backups/ есть копия с вашими данными:');
    console.warn(`    ${richBackup.filename}`);
    console.warn('    Восстановите: npm run db:restore -- best');
    console.warn('');
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('demo_seed_done', '1')");
    saveDb();
    return;
  }

  if (isDemoSeedDisabled()) {
    console.warn('');
    console.warn('⚠️  База пустая. Демо-данные не загружаются (production / DISABLE_DEMO_SEED).');
    if (usePostgres) {
      console.warn('    Движок: Postgres (DATABASE_URL)');
    } else {
      console.warn(`    Файл БД: ${dbPath}`);
      console.warn('    Укажите DATA_DIR на постоянный диск или восстановите бэкап.');
    }
    console.warn('');
    run("INSERT OR REPLACE INTO settings (key, value) VALUES ('demo_seed_done', '1')");
    saveDb();
    return;
  }

  const products = [
    ['p1', 'Ноутбук Dell', 'NB-001', 'шт', 8500000, 10],
    ['p2', 'Мышь Logitech', 'MS-002', 'шт', 150000, 50],
    ['p3', 'Клавиатура', 'KB-003', 'шт', 350000, 30],
    ['p4', 'Монитор 24"', 'MN-004', 'шт', 2200000, 15],
    ['p5', 'USB-кабель', 'CB-005', 'шт', 25000, 100],
  ];
  for (const p of products) {
    run('INSERT INTO products (id, name, sku, unit, price, stock) VALUES (?, ?, ?, ?, ?, ?)', p);
  }

  run(`INSERT INTO counterparties (id, name, type, phone, email, address) VALUES (?, ?, ?, ?, ?, ?)`,
    ['c1', 'ООО "ТехноСнаб"', 'supplier', '+998901234567', 'supply@tech.uz', 'Ташкент']);
  run(`INSERT INTO counterparties (id, name, type, phone, email, address) VALUES (?, ?, ?, ?, ?, ?)`,
    ['c2', 'ИП Каримов', 'supplier', '+998909876543', 'karimov@mail.uz', 'Самарканд']);
  run(`INSERT INTO counterparties (id, name, type, phone, email, address) VALUES (?, ?, ?, ?, ?, ?)`,
    ['c3', 'Магазин "Электро"', 'client', '+998931112233', 'electro@shop.uz', 'Ташкент']);
  run(`INSERT INTO counterparties (id, name, type, phone, email, address) VALUES (?, ?, ?, ?, ?, ?)`,
    ['c4', 'ООО "ОфисПлюс"', 'client', '+998944556677', 'office@plus.uz', 'Бухара']);

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('demo_seed_done', '1')");
}

function addPerformanceIndexes() {
  const done = queryOne("SELECT value FROM settings WHERE key = 'performance_indexes_v1'");
  if (done) return;

  const indexes = [
    'CREATE INDEX IF NOT EXISTS idx_docs_branch_type_status_date ON documents(branch_id, type, status, date)',
    'CREATE INDEX IF NOT EXISTS idx_docs_from_branch ON documents(from_branch_id, status, date)',
    'CREATE INDEX IF NOT EXISTS idx_docs_to_branch ON documents(to_branch_id, status, date)',
    'CREATE INDEX IF NOT EXISTS idx_doc_items_doc ON document_items(document_id)',
    'CREATE INDEX IF NOT EXISTS idx_payments_branch_date ON payments(branch_id, date, type)',
    'CREATE INDEX IF NOT EXISTS idx_payments_counterparty ON payments(counterparty_id)',
    'CREATE INDEX IF NOT EXISTS idx_payments_document ON payments(document_id)',
    'CREATE INDEX IF NOT EXISTS idx_docs_counterparty ON documents(counterparty_id)',
    'CREATE INDEX IF NOT EXISTS idx_doc_items_product ON document_items(product_id)',
  ];

  for (const sql of indexes) {
    try {
      run(sql);
    } catch {
      // ignore if index already exists under a different name
    }
  }

  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('performance_indexes_v1', '1')");
  saveDb();
}

export async function reloadDb() {
  if (usePostgres) {
    pgClose();
    usePostgres = false;
    return initDb();
  }
  if (db) {
    try {
      db.close();
    } catch {
      // ignore
    }
    db = null;
  }
  return initDb();
}

export { dbPath, dataDir, backupDir } from './dbBackup.js';
export {
  backupDatabaseFile, listBackups, restoreDatabaseFromBackup, verifyDatabaseFile,
} from './dbBackup.js';
export { pgHealth };

export default { initDb, reloadDb, queryAll, queryOne, run, transaction, getDb, isUsingPostgres };
