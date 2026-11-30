# Документация системы для ИИ-агента

> **Прочитай этот файл целиком перед любыми изменениями.** Не исследуй проект с нуля — здесь описана вся архитектура, бизнес-логика и соглашения.
>
> **При любом изменении кода обязательно обнови соответствующий раздел этого файла** (см. правило `.cursor/rules/update-agent-docs.mdc`).

**Последнее обновление документации:** 2026-12-01 (долги поставщикам: разбивка по фирмам)

---

## 1. Назначение системы

**Приход расход** (`prihod-rashod`) — русскоязычное веб-приложение складского и финансового учёта для ресторанного/ритейл-бизнеса (сеть «Mahalla»).

Основные возможности:

| Область | Что делает |
|---------|-----------|
| Склад | Приход, расход, перемещение, возвраты поставщику/клиенту, инвентаризация |
| Производство | Разделка, калькуляции (рецептуры), продажа блюд со списанием ингредиентов, инвентаризация |
| Справочники | Номенклатура (4 вида товаров), категории, единицы, контрагенты, договоры, **прайсы поставщиков** |
| Финансы | Касса, банк/оплаты, статьи кассы, P&L, начальное сальдо |
| MyShop | Онлайн-витрина для сотрудников, заявки на продукты, конструктор витрины |
| Администрирование | Филиалы, отделы, роли/права, сотрудники, аудит, безопасность |
| Интеграции | Telegram-бот, Web Push (браузер/PWA), FCM Push (Android APK), приложение снабженца |

---

## 2. Технологический стек

| Слой | Технологии |
|------|-----------|
| Backend | Node.js ≥20, Express 4, ESM (`"type": "module"`), **Postgres** (`pg`, при `DATABASE_URL`) или sql.js (SQLite-файл без `DATABASE_URL`) |
| Frontend | React 18, Vite, React Router 7, plain CSS (без UI-фреймворка) |
| Mobile | Capacitor 7 (Android), PWA service worker, TypeScript для `capacitor.config.ts` |
| Тесты | Node test runner (`server/test/`), Playwright E2E (`e2e/`), ESLint; `npm run test:pg` — PGlite |
| Хранение | Postgres (Coolify) или `data/warehouse.db`; `data/backups/` (SQLite); `data/uploads/` (volume) |

**Продакшен:** один процесс Express отдаёт API + статику `client/dist` на одном порту.

---

## 3. Структура проекта

```
prihod-rashod/
├── server/                 # Backend
│   ├── index.js            # Точка входа: env, DB init, permissions, Telegram, push
│   ├── app.js              # Express: CORS, middleware, маршруты, static dist
│   ├── db.js               # Точка входа БД: sql.js или Postgres (DATABASE_URL)
│   ├── sqlTranslate.js     # SQLite→Postgres диалект
│   ├── pgSchema.js         # Финальная Postgres-схема
│   ├── pgAdapter.js        # Sync pg API (synckit)
│   ├── pgWorker.mjs        # Worker: pool / PGlite
│   ├── dbBackup.js         # SQLite-бэкапы / пути dataDir
│   ├── auth.js             # Пользователи, хеширование паролей (scrypt)
│   ├── sessions.js         # Сессии, cookie, bearer token для native
│   ├── permissions.js      # Роли, права, пресеты (источник истины для backend)
│   ├── middleware.js       # requireAuth, requirePermission, branch context
│   ├── routes/             # Тонкие HTTP-маршруты (делегируют в services/)
│   ├── services/           # Бизнес-логика: documents (+ documentCore / documentInventory / documentRazdelka), products, payments, reports...
│   ├── inventoryCost.js    # Средневзвешенная себестоимость, движение по отделам
│   ├── stockMovementGuard.js # Запрет отмены, если есть более поздние движения склада
│   ├── searchText.js # Текстовый поиск по спискам (matchKey: латиница/кириллица, раскладка)
│   ├── documentSnapshot.js # Полный снимок документа → document_history (addDocumentHistory)
│   ├── documentHistoryDiff.js # «Было → стало» между соседними снимками истории
│   ├── documentExtraCosts.js # Доп. расходы прихода → avg_cost
│   ├── calculations.js     # Калькуляции/рецептуры
│   ├── dishSales.js        # Продажа блюд: план списания ингредиентов
│   ├── productKinds.js     # Виды товаров и допустимые роли в документах
│   ├── branches.js         # Филиалы, branch stock
│   ├── departments.js      # Отделы/склады внутри филиала
│   ├── myShop.js           # Витрина MyShop, layout
│   ├── shopOrders.js       # Заявки MyShop
│   ├── telegram.js         # Telegram-бот (уведомления + сообщения групп/тем → приходы)
│   ├── telegramPrihodParser.js # Разбор «Жалилдан: / Сон-45,8кг», вставки истории, matchKey
│   ├── push.js             # Push: Web Push (VAPID) + FCM (Android native)
│   ├── fcm.js              # FCM HTTP v1 (service account → OAuth) + legacy fallback
│   ├── snabAppVersion.js   # Метаданные APK, URL скачивания
│   ├── staffLocation.js    # Геолокация снабженцев
│   └── test/               # Unit/integration тесты backend
├── client/
│   ├── src/
│   │   ├── main.jsx        # Роутинг: публичный shop, mobile snab, основное приложение
│   │   ├── App.jsx         # Layout, sidebar, навигация по правам
│   │   ├── api.js          # Единый API-клиент (все fetch-вызовы)
│   │   ├── permissions.js  # Проверка прав на frontend (зеркало backend)
│   │   ├── AuthContext.jsx # Сессия пользователя
│   │   ├── BranchContext.jsx # Активный филиал
│   │   ├── pages/          # Страницы приложения (pages/reports/ — отчёты, pages/documents/ — части Documents.jsx)
│   │   ├── components/     # Переиспользуемые компоненты
│   │   ├── hooks/          # React-хуки
│   │   ├── utils/          # nativeApp, nativePush, nativeApkUpdate, pwaPush, date, lazyPage...
│   │   └── components/     # SnabProfileView, SnabAppPanel, AdminPushTab (в pages/)...
│   └── public/             # Статика, PWA; APK — зеркало на GitHub Releases
├── android/                # Capacitor Android (com.tandoor.snab)
│   ├── app/google-services.json   # Firebase (не в git — секрет CI / локально)
│   └── app-version.json    # versionCode/versionName для API
├── capacitor.config.ts     # Capacitor; CAPACITOR_SERVER_URL при сборке APK
├── e2e/                    # Playwright тесты
├── scripts/                # Сборка Android, иконки
├── docs/                   # SNAB_ANDROID.md, POSTGRES_CUTOVER.md
├── data/                   # БД и uploads (НЕ в git!)
├── AGENTS.md               # ← ЭТОТ ФАЙЛ
└── .cursor/rules/          # Правила для Cursor AI
```

---

## 4. Запуск и команды

```bash
npm run setup          # Установка зависимостей (root + client)
npm run dev            # Dev: backend :3001 + Vite :5173
npm run build          # Сборка frontend → client/dist
npm start              # Продакшен (после build)
npm test               # Backend тесты (SQLite / sql.js): server/test/*.test.js
npm run test:pg        # Backend тесты на PGlite (Postgres)
npm run test:e2e       # Playwright E2E
npm run lint           # ESLint
```

**База данных:**

```bash
npm run db:backup              # Ручной бэкап SQLite
npm run db:list-backups         # Список бэкапов
npm run db:restore -- best     # Восстановить лучший бэкап SQLite
npm run db:migrate-pg          # Импорт warehouse.db → Postgres
npm run db:reset-operations    # Сброс операционных данных
npm run db:import-payroll -- file.xlsx # Импорт сотрудников зарплаты из Excel Face ID
npm run db:repair-transfers [-- --apply] # Старые межфилиальные перемещения без отделов → перенос остатка отделов (без --apply только список)
```

**Движок:** `DATABASE_URL` → Postgres; без URL → sql.js + `warehouse.db`. Cutover: `docs/POSTGRES_CUTOVER.md`.

**Dev-логины** (только `NODE_ENV !== production`):
- `admin` / `admin123`
- `sklad` / `sklad123`
- `kassir` / `kassir123`

---

## 5. Backend: архитектура

### 5.1 Поток запуска

`server/index.js` → `createApp()` → `db.initDb()` → `initPermissions()` → `seedDefaultUsers()` → `departments.migrateDepartmentStockSync()` → Telegram/Push.

### 5.2 Паттерн маршрутов

- `server/routes/*.routes.js` — регистрация HTTP, валидация входа, вызов `services/*`
- `server/services/*.js` — бизнес-логика, транзакции БД
- `server/routes/index.js` — агрегатор всех маршрутов

### 5.3 База данных

- **Движок (прод):** PostgreSQL при наличии `DATABASE_URL` (`pg` + sync-адаптер `synckit` / `server/pgWorker.mjs`)
- **Движок (откат/dev без URL):** sql.js (SQLite в памяти, периодически сбрасывается на диск)
- **Файл SQLite:** `data/warehouse.db` (путь через `DATA_DIR` env) — uploads и rollback
- **Схема Postgres:** `server/pgSchema.js` (финальный эквивалент post-migration SQLite)
- **Bootstrap Postgres:** новые колонки — `ALTER … ADD COLUMN IF NOT EXISTS` в `pgWorker.mjs` **до** индексов по ним. Не класть `CREATE INDEX` на новую колонку в `PG_CREATE_TABLES`: на существующей таблице `CREATE TABLE IF NOT EXISTS` колонку не добавит, индекс упадёт и healthcheck Coolify (`/api/health`) не станет ready
- **Диалект:** `server/sqlTranslate.js` (`?`→`$n`, `datetime('now')`, `INSERT OR REPLACE/IGNORE`, `IFNULL`, `IS ?`+null, `strftime`, `COLLATE NOCASE`)
- **Миграции SQLite:** встроены в `server/db.js`, отслеживаются ключами в таблице `settings`
- **Импорт:** `npm run db:migrate-pg` → `server/scripts/migrate-sqlite-to-postgres.mjs` (`MIGRATE_TRUNCATE=true`; bulk load с `session_replication_role=replica`; orphan SQLite-строки лучше вычистить в локальной копии перед импортом; `settings` в PG может быть `[OK~]` из‑за ключей схемы)
- **Cutover:** `docs/POSTGRES_CUTOVER.md`
- **Бэкапы SQLite:** автоматически при старте и перед миграциями → `data/backups/` (до 30 шт.)
- **Запись SQLite:** атомарная через `writeDatabaseAtomic()` в `dbBackup.js`
- **Транзакции:** `db.transaction(fn)` — BEGIN/COMMIT/ROLLBACK (на PG — один client в worker)

> ⚠️ Нет отдельного migration framework для SQLite. Изменения схемы добавляются в `db.js` с проверкой `settings` key. Для Postgres — обновляй `server/pgSchema.js` + при необходимости settings keys.
### 5.4 Таблицы БД (основные)

| Группа | Таблицы |
|--------|---------|
| Каталог | `products` (+ `keywords` — другие названия через запятую: поиск и приходы из Telegram), `product_variants`, `product_categories`, `units`, `product_images`, `product_suppliers`, `product_branches`, `product_variant_branches` |
| Склад | `departments`, `product_department_stock`, `product_branch_stock` |
| Документы | `documents` (+ `firm_id` у прихода, `inventory_coverage` / `article_id` / `liable_user_id` / `liable_department_id` у инвентаризации, `ai_recognized` / `ai_pending_json` / `ai_unconfirmed_count` у прихода из фото ИИ), `document_items` (+ `net_weight` в строках прихода/перемещения/инвентаризации, `book_qty` и `counted` (строка посчитана — прогресс пересчёта) в инвентаризации, `ai_confirmed` / `ai_raw_name` у строк ИИ), `document_extra_costs` (доп. расходы прихода), `document_attachments` (исходное фото/скан прихода: файл в `uploads/documents/{id}/`, `source` telegram/upload), `document_history`, `opening_balance_lines` (+ `balance_mode` add/set, `target_amount` у установки долга) |
| Контрагенты | `counterparties`, `counterparty_firms` (юрлица: ИНН, bank_account, mfo), `counterparty_contracts` (title, number, date, end_date, direction, amount, `firm_id`) |
| Финансы | `payments` (+ `external_ref`, `import_batch_id`, `contract_id`, `firm_id`, `bank_account_id`, `liable_user_id` / `liable_department_id` для возврата долга по remainder-инвентаризации, `ai_recognized` — операции с фото листа кассы), `bank_accounts`, `cash_articles`, `branch_opening_balances` |
| Калькуляции | `calculations`, `calculation_items` (выход), `calculation_sources` (вход/ингредиенты), `calculation_pending_lines` (строки из Excel, ещё не сопоставленные с товаром: `raw_name`, `quantity`, `unit`) |
| Auth/Admin | `users` (+ `department_id` → отдел филиала, `login_token` — уникальная ссылка входа с телефона `/e/{token}`, `payroll_employee_id` → карточка зарплаты), `sessions`, `roles`, `role_permissions`, `audit_log`, `visit_log`, `blocked_devices` |
| MyShop/Mobile | `shop_orders`, `shop_order_items`, `push_subscriptions`, `staff_locations`, `staff_location_history` |
| Зарплата / Face ID | `payroll_employees` (синк из Face ID или Excel, `balance` = долг, `view_token` — единая ссылка `/e/{token}`), `payroll_attendance` (приход/уход), `payroll_ledger` (начисление/выплата); настройки в `settings` ключ `faceid_config_{branchId}` |
| Отчёты | `reconciliation_marks` — отметки акта сверки (counterparty_id, срез `firm_id`/`contract_id` как в фильтре акта, `date`, снимок `balance`, comment, created_by) |
| Telegram-приходы | `telegram_topics` (группа `chat_id` + тема `thread_id`, `mode` off/prihod, `branch_id`, `department_id`, флаги `auto_create` / `auto_confirm` / `notify`), `telegram_inbox` (сообщение → `part` на каждого поставщика; `parsed_json`, `doc_date`, `status` new/error/created/ignored, `document_id`, `source` telegram/paste/ai_photo, `media_file_name` / `media_mime` — исходное фото в `uploads/telegram-inbox/{id}/`, `media_telegram_file_id` — для повторной загрузки), `telegram_aliases` (выученные сопоставления `kind` product/supplier: `alias_key` → `target_id` / `variant_id`, по филиалу) |
| Прочее | `telegram_messages`, `settings` (в т.ч. `openrouter_config` — API-ключ, модель, кэш списка моделей), `branches` |

---

## 6. Frontend: архитектура

### 6.1 Роутинг (`client/src/main.jsx`)

| Путь | Компонент | Auth |
|------|-----------|------|
| `/shop/:branchId` | `PublicShop` | Нет |
| `/shop/:branchId/dept/:departmentId` | `PublicShop` | Нет |
| `/e/:token` | `EmployeeLogin` | Нет (единая ссылка: с логином → сессия в систему; без логина → кабинет долг/рейтинг) |
| `/s/:token` | `EmployeeLogin` | Нет (старый alias той же ссылки) |
| `/me` | `EmployeeCabinet` (embedded) | Да (кабинет после входа в систему) |
| `/warehouse/orders`, `/snab` | `ShopOrdersMobile` | Да (mobile snab) |
| `/warehouse/prihod` | `PrihodMobile` | Да (mobile приход) |
| `/warehouse/transfer` | `TransferMobile` | Да (mobile перемещение по отделам; нужен `users.department_id`) |
| `/*` | `App` (основное приложение) | Да |

### 6.2 Контексты

- `AuthContext` — текущий пользователь, login/logout, `must_change_password`
- `BranchContext` — список филиалов, активный `branchId` (admin может переключать)
- `ThemeContext` — светлая/тёмная тема

### 6.3 API-клиент (`client/src/api.js`)

- Все HTTP-запросы через объект `api`
- Автоматически добавляет `branch_id` query param через `setActiveBranchId()` (**не дублировать** `branch_id` в params — qs превращает `branch_id=a&branch_id=a` в массив, `attachBranch`/`getDepartments` ломаются; `request()` пропускает авто-добавление, если `branch_id` уже в URL)
- Native app: Bearer token из `getNativeSessionToken()`, заголовок `X-Native-Client: 1`
- Cookie-based сессия: `credentials: 'include'`

**Модалки (`Modal.jsx`):** рендер через `createPortal(..., document.body)`, чтобы `position: fixed` не клипался `overflow: hidden` у `.main` / phone-lock (критично для fullscreen на iPhone Safari). Открытая модалка ставит `app-modal-open` на `html` и блокирует скролл `.main-content` (иначе колесо в окне крутит список под оверлеем). Опционально `headerLeading` / `headerTrailing` (на телефоне у документа — ← и ✓). Инвентаризация: список позиций скроллится в `.inv-sheet-scroll`, оверлей не скроллится.

### 6.4 Навигация и права (`App.jsx`)

Sidebar строится динамически по `hasPermission()`. В сайдбаре только **родительские** разделы (Закупки, Продажи, Справочники, Деньги, Производство, Отчёты, Администрирование) и плоские пункты (`Главная`, `Telegram`). Клик по родителю → переход на **первый доступный** child. Подразделы — горизонтальные вкладки (`.section-tabs` в `.section-tabs-bar`) в `<main>` сразу под `.main-topbar`; полоса вкладок только если у активной секции **≥ 2** пунктов; полоса **закреплена** вне скролла (скроллится только `.main-content`) и на desktop **в одном уровне** с шапкой сайдбара (одинаковые вертикальные отступы 14/12, высота пункта 36px). Аккордеон/flyout подразделов в сайдбаре нет.

**Блок аккаунта (`sidebar-account`):** по умолчанию скрыт; стрелка вниз в шапке сайдбара открывает филиал/профиль/Telegram/выход (`localStorage` `warehouse-sidebar-account-open`). Шапка сайдбара без логотипа «Склад» — только ряд кнопок: профиль / свернуть / тема / избранное. Иконки в синем mark как у прежнего `logo-mark` (филиал/Telegram/выход).

**Избранное:** список только из звезды в шапке (в одном ряду с профилем / сворачиванием / темой). Звезда — на вкладках подразделов (не у «Главная»/«Telegram» и не у групп в сайдбаре); ключ `localStorage` `warehouse-nav-favorites_v1`. В меню отдельного пункта «Избранное» нет.

**Телефон (≤768px):** сайдбар — **не используется** в mobile admin (вместо него нижний лист «Ещё» / ⋮); на desktop сайдбар как раньше. **Единый mobile shell (`app-mobile-admin`, обычный современный дизайн — стиль 1С убран 2026-11-30):** палитра `--ones-*` (белая шапка `--ones-bar` с тонкой границей, синий акцент `--ones-yellow` = `#2563eb` + белый текст `--ones-on-accent`, фон `#f1f5f9`, рамки `#e2e8f0`, скругления 10px); заголовок страницы без ☰ + домой/⋮; **dock** (Стол / Приход / Касса / Товары / Ещё) **скрыт на Главной**; скролл только в `.main-content > div`; **Главная `/`:** сетка «Быстрый доступ» + Telegram; **документы** (Приход/Расход/Перемещение…): на телефоне **карточки** без горизонтального скролла таблицы; фильтры с рамками; **окно документа** `.modal-doc-phone` — белая шапка с ←/✓, дата+Итого, сетка полей 2×2, позиции карточками, «Провести» на всю ширину. Инвентаризация: FAB «Новый». Layout `app-phone-lock` + без бокового скролла страницы.

**Единый мобильный дизайн (все телефонные экраны, ≤768px):** палитра `--ones-*` и общие примитивы применяются не только к `app-mobile-admin`, но и к `warehouse-orders-mobile-shell` (снабжение / приход / перемещение / профиль снабженца), `app-cashier-mode` (режим кассира), `emp-cabinet` (личный кабинет) и `login-page` (вход, в т.ч. по ссылке `/e/:token`). Общий блок в конце `client/src/index.css` («Единый мобильный дизайн») задаёт: палитру (акцент `--ones-yellow` — имя историческое, значение синее `#2563eb`; фон `#f1f5f9` / рамки `#e2e8f0`), класс **`.mobile-appbar`** — одинаковая белая шапка 48px (тёмные иконки, заголовок, ← Назад, тонкая граница и тень), вкладки и чипы как `.section-tab` (активный — синий с белым текстом), списки строками во всю ширину с разделителями (как `docs-doc-card`), поля с рамкой `--ones-border-strong` и радиусом 10px, primary-кнопки синие с белым текстом. Жёлтый остаётся только как смысловая метка ИИ (`badge-ai`, строки `ai_recognized`). Тема на телефоне **всегда светлая**, поэтому переключатели темы скрыты (`.mobile-appbar .theme-toggle`, `.warehouse-orders-mobile-theme-btn`). Баннер `PhoneAppSetupBanner` рендерится **под** шапкой. В режиме кассира `.main` без отступов — шапка и карточки во всю ширину, `.emp-cabinet-embed-bar` на `/me` рисуется как та же белая шапка.

**Планшет (769–1100px):** сайдбар desktop (уже к 992px); шапки документов/фильтров в 2 колонки; модалки документов (`.modal-doc`) на весь экран как на desktop; у номенклатуры скрыты sku/нетто/брутто/магазин.

**Упрощённый UI кассира:** `isCashierOnlyLayout()` — без sidebar, только `/cashier`.

---

## 7. Аутентификация и авторизация

### 7.1 Сессии

- Cookie: `warehouse_session` (HttpOnly)
- Native: Bearer token в ответе `/api/auth/login` и `/api/auth/login-link` (заголовок `X-Native-Client: 1`)
- Срок: 12 часов (или 7 дней с `remember`)
- Пароли: `crypto.scryptSync`
- Production admin: принудительный `must_change_password`
- **Личная ссылка с телефона:** одна URL `/e/:token` (`POST /api/auth/login-link`, публичный, rate-limit). Токен — `users.login_token` или `payroll_employees.view_token` (у привязанного логина они совпадают). Если у сотрудника есть активный логин (`users.payroll_employee_id` или тот же `login_token`) — ставится cookie и вход в систему (`phoneHomePath`: кассир → `/cashier`; `shop_orders.view` → `/warehouse/orders`; `documents.prihod` → `/warehouse/prihod`; `documents.transfer` + отдел → `/warehouse/transfer`; иначе `/`). Если логина нет — `{ mode: 'cabinet' }` без сессии: только долг, рейтинг явки, выплаты. Старый `/s/:token` открывает то же. Отдел не обязателен. Смена ссылки: `POST /api/users/:id/login-link` или `POST /api/payroll/employees/:id/view-link` — крутит оба токена вместе. API отдаёт `login_path` / `view_path` (`/e/{token}`), сам токен в JSON не светит.
- **PWA на телефонных экранах:** компактный баннер `PhoneAppSetupBanner` (один шаг: сначала на домашний экран, потом Web Push) на `/cashier` (режим кассира), `/warehouse/orders`, `/warehouse/prihod`, `/warehouse/transfer`. Динамический манифест `GET /api/app/web-manifest?start=…` (и `/manifest.webmanifest`) задаёт `start_url` и имя под роль; **splash:** `background_color=#f1f5f9`, `theme_color=#ffffff`; `apple-mobile-web-app-status-bar-style=default`; на телефоне/standalone принудительно **light** (иначе чёрный экран из тёмного body). SW `client/public/sw.js`. Подписка `POST /api/push/subscribe` доступна ролям с `shop_orders.view` / `cashier.view|edit` / `documents.prihod|transfer|view`. На iOS push только после установки на экран; «Не сейчас» скрывает на сессию. iOS: Share → «На экран Домой» (нет `beforeinstallprompt`).

### 7.2 Роли (встроенные)

| Роль | Описание |
|------|----------|
| `admin` | Полный доступ (`*` permissions) |
| `warehouse` | Склад, документы, MyShop, калькуляции |
| `cashier` | Касса за смену |
| `accountant` | Касса, оплаты, отчёты, прошлые даты |

Кастомные роли создаются per-branch (клонирование с префиксом `cashier_<branchId>` и т.д.).

### 7.3 Ключевые permission keys

```
dashboard.view
products.view / products.edit
counterparties.view / counterparties.edit
calculations.view / calculations.edit
documents.prihod / documents.rashod / documents.transfer / documents.razdelka / documents.dish_sale / documents.inventory
documents.view / documents.edit / documents.confirm / documents.delete
cashier.view / cashier.edit / cashier.delete / cashier.edit_past
payments.view / payments.edit / payments.delete / payments.edit_past
cash_articles.view / cash_articles.edit
reports.view
opening_balance.view / opening_balance.edit
myshop.view / myshop.edit
shop_orders.view / shop_orders.edit
telegram.view / telegram.settings / telegram.send
users.view / users.edit
```

Филиалы (`/api/branches` POST/PUT/DELETE, `/branches`) — только `admin`, отдельных прав нет.

Источник истины: `server/permissions.js` (PERMISSION_GROUPS, DEFAULT_ROLE_PERMISSIONS).
Frontend зеркало: `client/src/permissions.js`.

### 7.4 Ограничения по датам

- Кассир видит последние 3 дня (`CASHIER_VIEW_DAYS = 3`)
- Операции за прошлые даты: только с `cashier.edit_past` / `payments.edit_past`

---

## 8. Мультифилиальность

- **Не мультитенантность**, а **branch-scoped** данные: **каждый филиал = отдельная фирма**
- `branch_id` передаётся: query param или заголовок `X-Branch-Id`
- Admin на `main` филиале может переключать филиал в UI; данные чужого филиала **недоступны** без смены активного `branchId`
- Обычный пользователь привязан к `user.branch_id`
- Отделы (`departments`) принадлежат филиалу
- Остатки ведутся на уровне **отдела** (`product_department_stock`), агрегируются в branch stock
- Документы: тело запроса не может подменить `branch_id`; перемещение списывает **только** с активного филиала (`from_branch_id === req.branchId`); провести/отменить/удалить перемещение может **только отправитель** (получатель видит документ)
- Номенклатура (товары/категории/ед.) — **общий каталог** сети; видимость/цены — через `product_branches`
- Платежи/статьи/контрагенты/фирмы/договоры/банк/НС — строго по `req.branchId`; legacy `payments.branch_id IS NULL` считается только для `main`

---

## 9. Бизнес-логика

### 9.1 Виды товаров (`productKinds.js`)

| kind | Русское | Использование |
|------|---------|---------------|
| `goods` | Товар | Розница, разделка (выход) |
| `raw` | Сырьё | Ингредиенты, MyShop |
| `semi_finished` | Полуфабрикат | Ингредиенты, разделка (выход), MyShop |
| `dish` | Готовое блюдо | Продажа блюд |

### 9.2 Типы документов

| type | Русское | Направление |
|------|---------|-------------|
| `prihod` | Приход | +остаток (от поставщика); на склад: `net_weight × qty` если нетто > 0, иначе `qty` |
| `rashod` | Расход | −остаток (клиенту) |
| `return_supplier` | Возврат поставщику | −остаток, привязка к prihod; нетто строки берётся из прихода (`net × qty`, как пришло) |
| `return_customer` | Возврат от клиента | +остаток по себестоимости, привязка к rashod |
| `peremeshchenie` | Перемещение | между отделами или филиалами |
| `razdelka` | Разделка | −вход, +выход по калькуляции |
| `dish_sale` | Продажа блюд | −ингредиенты, +выручка в P&L |
| `inventory` | Инвентаризация | факт − живой учёт отдела на момент проведения; ±остаток по avg_cost; P&L без кассы; один черновик на отдел |
| `opening_balance` | Начальное сальдо | стартовые остатки/долги/касса |

**Dept-scoped перемещение:** у `users.department_id` сотрудник видит только transfers, где его отдел = from или to (`direction=in|out` в `GET /api/documents`); создавать/проводить/менять может только как **отправитель** (`from_department_id` принудительно = свой отдел, только внутри филиала). В UI (`Documents.jsx` / `TransferMobile.jsx`): **Откуда** зафиксирован (название отдела без выбора), **Куда** — выпадающий список других складов филиала. Получатель только смотрит список. Mobile: `/warehouse/transfer` (`TransferMobile.jsx`).

### 9.3 Статусы документов

`draft` → `confirmed` (проведение, движение остатков) → `cancelled` (отмена, обратное движение). **Инвентаризация** и **начальное сальдо**: снятие проведения возвращает в `draft` (можно править и провести заново), не в «отменён навсегда».

**Откат проведённого документа** (отмена, удаление и **правка** проведённого) проходит одни и те же проверки `assertConfirmedDocCanReverse()` в `documents.js`: разделка, остаток получателя перемещения (нетто×шт), нет более поздних движений (`stockMovementGuard`). Обычным ролям отмена дополнительно запрещена, если к документу привязаны оплаты или проведён возврат (поставщику / от клиента); remainder-списание отдельно не отменяется (только через родительскую инвентаризацию). **Админ** (`role === 'admin'`, `cascade !== false` в `POST /api/documents/:id/cancel` и `DELETE /api/documents/:id`; `force !== false` в `PUT /api/documents/:id` и `POST /api/opening-balance/documents/:id/cancel`): каскадно отменяет/удаляет связанные возвраты, **отвязывает** оплаты (`payments.document_id = NULL`, пометка в comment — сами оплаты и касса не трогаются) и **откатывает принудительно**: `withForcedStockReverse()` в `inventoryCost.js` (флаг на модуль, код синхронный) отключает `assertConfirmedDocCanReverse` (поздние движения, остаток получателя перемещения, разделка) и `assertNoLaterStockMovements` у НС; `reverseReceiveDepartmentStock` при нехватке остатка в этом режиме **обнуляет** позицию (товар уже списан другими документами), вне режима — **бросает ошибку**. avg_cost по таким позициям может разойтись — осознанный выбор админа; аудит `document.cancel` / `document.delete` (`admin_cascade`), `document.edit_confirmed` / `opening_balance.cancel` (`admin_force`). Обычные роли — все проверки как раньше. При правке проведённого документа проверка остатка идёт **после** отката (внутри транзакции), черновики перемещения сохраняются без проверки остатка. Расход, возврат поставщику и вход разделки пишут `unit_cost`/`cost_amount` при проведении (отмена возвращает по той же себестоимости). **Частичный PUT** (`updateDocument` без поля) не стирает шапку: неуказанные дата/контрагент/комментарий/позиции берутся из документа.

Каждое действие сохраняется в `document_history` (snapshot JSON **после** действия: `document`, `items` с `product_name`/`variant_name`, `extra_costs`, у НС — `lines`, `counterparty`). Писать только через `addDocumentHistory()` из `server/documentSnapshot.js` (в `documents.js` — `addHistory`), чтобы снимок был полным. Прайсы поставщиков пишут created/updated/confirmed/cancel_to_draft (в т.ч. автообновление из прихода — `system`), НС — created/updated/confirmed/unconfirmed.

**История изменений** (`GET /api/documents/:id/history`): `documentHistoryDiff.js` сортирует записи по времени (при равном времени created → updated → confirmed → прочее) и сравнивает каждый снимок с предыдущим полным: поля шапки (номер, дата, статус, контрагент, договор, фирма, отделы/филиалы, покрытие, статья, должник, комментарий, Итого) с названиями вместо id; позиции (ключ товар+вариант+роль; добавлено / удалено / изменено кол-во, нетто, учёт, цена, себест., сумма; скрытые строки `consumption` не показываются); доп. расходы; строки НС. Ответ: новые сверху, `{ action, user_name, created_at, details_available, is_initial, summary, changes: { fields[], items, extra_costs, lines } }`, без сырого snapshot. Старые записи без `document` в снимке → `details_available: false`. UI — общий `components/DocumentHistoryModal.jsx` (время из UTC переводится в локальное).

### 9.4 Себестоимость (`inventoryCost.js`)

- **Средневзвешенная** (`avg_cost`) в `product_department_stock`
- Приход: `receiveDepartmentStock()` — пересчёт avg
- **Нетто в приходе, перемещении и инвентаризации** (`document_items.net_weight`): сумма строки сохраняется в `document_items.amount`. Если клиент прислал `amount`, она главная (`price = amount / qty`); иначе `amount = qty × price`. В UI цена и сумма двусторонние (ввод суммы → цена = сумма/кол-во, ввод цены → сумма = цена×кол-во); **Сохранить** шлёт `amount`, чтобы правка суммы не терялась из‑за округления цены до копеек. На склад идёт `stockQty = net × qty` при `net > 0`, иначе `qty`. В приходе `unitCost = (amount + доля доп. расходов) / stockQty` (avg за ед. остатка, л/кг). Каталожное `products.net_weight` — только префилл строки в UI
- **Доп. расходы прихода** (`document_extra_costs`): название, сумма, флаг `capitalize`. Не входят в `documents.total_amount` (долг поставщику без дороги). «В себестоимость» раскидывается пропорционально `stockQty` (`net × qty`) и увеличивает `avg_cost`. «В расходы» только в документе — касса и P&L не меняются (оплата отдельно; для капитализированных — статья «Закуп», иначе задвоится с COGS). Прайс поставщика без доп. расходов. Касса при проведении не создаётся
- Расход: `issueDepartmentStock()` — списание по avg_cost
- **Округление:** `avg_cost` пишется с 4 знаками, в справочнике показывается как `0,00`; остаток пишется и показывается с 3 знаками (без `24.400000000000002`)
- Каталожная `products.price` / «Цена справочника» **не** складская себестоимость. Список товаров: `avg_cost` — средневзвешенная **по филиалу** (без подстановки цены справочника, если склада нет); на карточке — разбивка `department_stock` по отделам. Дашборд «Топ по стоимости» считает `stock × avg_cost`
- **Отмена** confirmed складского документа и снятие проведения НС запрещены, если по тому же товару/отделу есть **более позднее** confirmed движение (`stockMovementGuard.js`)
- **Инвентаризация** (`documents.type = inventory`): один отдел (`to_department_id`). Один **черновик** на отдел филиала: «Новый» / выбор отдела открывает его, повторный create пишет в него и мержит строки (не ошибка «уже есть черновик»). «Заполнить по учёту» не затирает уже введённый факт/нетто и ручные позиции; добавление строки пишет живой остаток/`avg` отдела в `book_qty` (`suggest_cost` = последний приход, если avg = 0) и префилл **нетто** из каталога: если нетто > 0, факт в штуках = `book / net` (стартовая разница 0), иначе факт = учёт. Черновик хранит этот снимок для подсчёта. Черновик инвентаризации сохраняет факт, нетто, `book_qty`, `variant_id` и себестоимость как введены. **Проведение переснимает учёт** с текущего остатка отдела, затем `diff = складской факт − живой учёт` (`складской факт = net × qty` если нетто > 0, иначе qty, как в приходе): излишек → `receiveDepartmentStock` по себестоимости: avg отдела → avg филиала (складская средняя) → `unit_cost` строки → последний приход в отдел → последний приход в филиал; если ничего нет — ошибка (розничную цену справочника не подставляем); недостача → `issueDepartmentStock(|diff|)`. После проведения остаток = складской факт по строкам документа. Касса не создаётся. Дата документа не пересчитывает историю — снимок всегда «сейчас». **Покрытие** `inventory_coverage`: `partial` (по умолчанию) — склад двигается только по строкам документа (факт = учёт не трогает, SKU вне списка не трогает); `full` — то же по строкам, плюс невыбранный остаток отдела обнуляется автодокументом `remainder` (`source_document_id` = родитель, факт 0). Остаток списания: статья расхода (`article_id`, дефолт «Недостача»), кассы нет; опционально долг на **сотрудника** (`liable_user_id`) или **отдел** (`liable_department_id`), не на клиента. Список инвентаризаций скрывает `remainder`; у родителя `remainder_document`. **Состав списания** (`remainder_items` в `GET /api/documents/:id`): черновик — живой остаток отдела вне строк документа; проведённый — позиции remainder-документа. В карточке — блок «Не пересчитано — спишется» на вкладке Товары; клик по «Списание» в итоге прокручивает к списку. **Снятие проведения** родителя → снова `draft` (остатки и P&L откатываются, remainder `cancelled`); карандаш в списке как у НС; если по отделу уже есть другой черновик — ошибка. P&L: пересчитанные расхождения — «Инвентаризация»; remainder — по названию статьи. Погашение долга: `other_income` «Возврат долга» с `document_id` remainder. **Выплаты по списанию:** обычная роль не может снять проведение / править / удалить, пока на списании есть выплаты. Админ может: при снятии проведения выплаты остаются на старом (отменённом) списании, при повторном проведении `relinkRemainderPayments` (`documentInventory.js`) переносит их на новое списание того же должника (`liable_user_id`/`liable_department_id`); должник сменился или списания больше нет — выплата отвязывается с пометкой в комментарии (касса не меняется). Удаление инвентаризации удаляет **все** её списания (`listInventoryRemainders`), не только последнее
- **Пересчёт месяца** (`server/services/inventoryMonth.js`, `/inventory/month`, `InventoryMonth.jsx`): сессия = документы `inventory` филиала с одной датой (не remainder, не отменённые, без «Обнуление остатка…»), по одному на активный отдел. `startMonthCount` (`POST /api/inventory-month/start` `{ date }`) по каждому отделу без документа сессии создаёт **частичный** черновик через `createDocument` со всеми позициями с остатком: факт = учёт (`counted = 0`; штуки при нетто только если учёт делится нацело, иначе факт в ед. склада без нетто — чтобы нетронутая строка не давала копеечной разницы); открытый черновик отдела на другую дату переносится на эту дату и дополняется недостающими позициями; отдел без остатков — `empty`, документ не создаётся. Ввод с телефона — `saveCountLine` (`PUT /api/inventory-month/line` `{ document_id, product_id, variant_id, quantity, net_weight?, counted }`, автосохранение строки, только draft; товара нет в документе — добавляется с живым учётом/avg отдела), история по строкам не пишется. Сводка `getMonthCountSummary` (`GET /api/inventory-month?date=&rows=1`): у черновиков учёт и себестоимость **живые** (`applyInventoryBookSnapshot`; излишек без цены → `needs_cost`, сводка не падает), отделы (прогресс `counted_lines/lines`, недостача/излишек/итог, сумма факта) + строки отделы × товары; **прошлый пересчёт** отдела = последняя дата < даты сессии с проведённой инвентаризацией (недостача/излишек + remainder) и `prev_diff` по товару. `exportMonthCountXlsx` (`GET /api/inventory-month/export.xlsx?date=`) — настоящий .xlsx (листы «Сводка» и «Отделы»). `confirmMonthCount` (`POST /api/inventory-month/confirm`, нужны `documents.inventory` + `documents.confirm`) проводит черновики сессии по одному через `confirmDocument` (каждый своей транзакцией; закрытие периода и проверки как обычно), ошибки собираются по отделам; непосчитанные строки проходят как факт = учёт. Аудит `inventory_month.start` / `inventory_month.confirm`. Печатный бланк отдела (товар / учёт / пустой «Факт») генерирует клиент из `GET /api/inventory-month/sheet/:id`
- Перемещение: `transferDepartmentStock()` — cost следует за товаром; списывается тот же `stockQty` (нетто×шт). В UI под «Кол-во» — остаток в шт (склад/нетто), под «Нетто» — остаток склада-источника в ед. товара. **Отмена** проверяет остаток отдела-получателя тоже в `stockQty` (нетто×шт), не в штуках
- **Межфилиальное перемещение** (без отделов в запросе): при проведении остаток идёт из отдела по умолчанию филиала-отправителя (`getDefaultDepartmentId`) в отдел по умолчанию филиала-получателя; оба отдела записываются в документ (`from/to_department_id`), синхронизируются остатки обоих филиалов. Проверка остатка — по отделу-источнику; нет активного отдела у филиала → ошибка. Отделы разных филиалов допустимы, только если указаны оба. Старые проведённые межфилиальные без отделов отменяются по-старому (`adjustBranchStock`). UI определяет режим «Филиал» по `to_branch_id ≠ from_branch_id`, а не по наличию отделов
- **Расчёты между филиалами** (`server/services/interBranch.js`): каждый филиал — отдельная фирма. Проведённое межфилиальное перемещение = требование отправителя к получателю **по себестоимости** (`net×qty × document_items.unit_cost` на момент проведения; старые без отделов с `unit_cost=0` дают 0). Оплата — `createInterBranchSettlement` (admin, `POST /api/inter-branch/settlements` `{ payer_branch_id, receiver_branch_id, amount, date, comment }`, аудит `inter_branch.settlement`): пара **наличных** кассовых операций в одной транзакции — у плательщика `other_expense`, у получателя `other_income`, обе с `payments.counter_branch_id` и общим `external_ref = ib:<uuid>`. Такие операции **не входят в P&L**; сумму/тип/дату менять нельзя; удаление одной половины удаляет обе; `deletePaymentsByDate` их не трогает. `getInterBranchBalances(branchId)` → строки по филиалам (`sent`, `received`, `paid`, `got`, `balance` = sent − received + paid − got; > 0 — нам должны), `receivable` / `payable`. В сводке НС `branches.{receivable,payable}` входят в чистую позицию (отправитель не «теряет» ушедший товар). UI: «Задолженности → Филиалы» (`/reports/debts/branches`, `InterBranchReport`, кнопка «Оплата» у admin); подсказки «филиалы должны / долг филиалам» в карточках НС
- **Отчёт «Движение товаров»** (`server/services/stockMovement.js`): строит движение по отделам филиала **из проведённых документов**, повторяя проводку: приход `+to` (нетто×шт), возврат от клиента `+to`, расход `−from` (шт), возврат поставщику `−from` (нетто×шт), перемещение `−from / +to` (нетто×шт; пустой отдел → `getDefaultDepartmentId` филиала-отправителя; межфилиальное — по записанным отделам обоих филиалов, старые без отделов не учитываются), разделка вход `−from` / выход `+to`, продажа блюд — строки `consumption` `−from`, инвентаризация `факт (net×qty) − book_qty` (излишек / недостача, включая remainder), НС — строки `stock` `+department_id`. Остаток на начало = движения до `date_from`; конец = начало + приход − расход. Обнуление из отчёта «Остатки» (`zeroStockPosition` в `services/documents.js`, admin, `POST /api/reports/stock/zero` `{ department_id, product_id, variant_id, comment }`) создаёт **проведённый документ инвентаризации** «факт 0» по одной строке (`book_qty` = остаток, себестоимость = avg отдела; `standalone` — не сливается с черновиком отдела), дата = сегодня по Asia/Tashkent, проверяется закрытие периода; недостача идёт в P&L «Инвентаризация» и видна в движении как недостача. **При изменении проводки документа — обнови и `collectEvents()`**

### 9.5 Калькуляции

- Рецептура: входные позиции (`calculation_items`) + выход (`calculation_sources`)
- `POST /api/calculations/:id/apply` — применить к разделке
- **Себестоимость разделки:** при проведении выход получает **фактически списанную** себестоимость сырья (сумма `issued.totalCost` по входу, весь вес сырья, в т.ч. потери), а не цену из черновика. Распределение `allocateRazdelkaCost` (`documentRazdelka.js`): если у всех продаваемых позиций выхода есть цена справочника — **по стоимости продаж** (кол-во × цена: вырезка дороже костей), иначе поровну на кг; отход 0. При проведении пишутся `price`/`amount`/`unit_cost`/`cost_amount` строк выхода и `documents.total_amount`; отмена возвращает по той же цене. Цена сырья в черновике — только предпросмотр: средняя отдела, **розничная цена справочника не подставляется** (`enrichRazdelkaItemPrices`, `getPickCost` в `Razdelka.jsx`, предпросмотр выхода по той же формуле)
- Продажа блюд: `buildDishSalePlan()` → видимые строки продажи + скрытые строки списания ингредиентов
- **Импорт из Excel** (`server/calculationImport.js`, `POST /api/calculations/import-xlsx` multipart `file`, `calculations.edit`; шаблон `GET /api/calculations/import-template.xlsx`; аудит `calculation.import`). Лист «Калькуляции», строка = ингредиент: `Калькуляция | Назначение (Блюдо/Полуфабрикат) | Выход | Ед. выхода | Ингредиент | Кол-во | Ед. | Комментарий`; пустое название — та же калькуляция. «Блюдо» → `recipe` (выход `dish`), «Полуфабрикат» → `razdelka` (выход `semi_finished`); выходной товар создаётся с ценой 0, если его нет (нужно `products.edit`; «(п/ф)» в конце названия в товар не идёт; одноимённый товар другого вида → калькуляция пропускается). Ингредиент привязывается сразу только при точном совпадении названия по `matchKey` (или «товар вариант»; неоднозначные не привязываются) либо к полуфабрикату из того же файла (п/ф создаются первыми); остальные → `calculation_pending_lines`. Калькуляция с таким же названием в филиале пропускается (повторный импорт не дублирует).
- **Несопоставленные строки:** рецепт/разделка может сохраняться без ингредиентов, если есть pending-строки (служебный `calculations.source_product_id` тогда указывает на выход). Пока они есть, `applyCalculation` и `computeRecipeConsumption` бросают «В калькуляции … не сопоставлены ингредиенты» (`assertCalculationMapped`) — продажа блюд и разделка не проводятся. PUT без `pending_lines` их не трогает, с `pending_lines: []` — очищает. В UI жёлтый блок «Не сопоставлено» над ингредиентами: выбор товара переносит строку в ингредиенты с той же нормой (тот же товар уже есть — нормы складываются), × — не списывать (вода)

### 9.6 P&L (`services/reports.js`)

- **Основа выручки** — настройка филиала (`server/revenueSource.js`, `settings.revenue_source_{branchId}`, по умолчанию `documents`; `PUT /api/reports/revenue-source` `{ source }` — только admin, аудит `pnl.revenue_source`):
  - `documents`: выручка = confirmed `rashod` + `dish_sale` − возвраты (как раньше);
  - `money`: выручка = касса `other_income` со статьёй «Выручка» (`inc_sales` / legacy `ca_inc_sales`) + `customer_income` на розничного «Клиента» без `document_id` (каналы эквайринга, **кроме Инкассо** — это сданная наличность) + `rashod` прочим клиентам (в долг) − их возвраты. «Продажа блюд» и «Расход» на «Клиента»/без клиента дают только COGS. Розничный «Клиент» (`getRetailClientId`) в этом режиме **скрыт из дебиторки** (`getDebtorsReport`), его оплаты — продажи.
  - Касса «Выручка» **никогда** не попадает в «Прочие доходы» (раньше считалась там и задваивалась с документами).
  - `getRevenueSourcesBreakdown()` → `revenue.sources` в ответе P&L: касса, каналы эквайринга, продажа блюд, расход розница/прочим, возвраты, `documents_total` / `money_total`. UI: блок «Выручка по источникам» с переключателем на `/reports/pnl`. COGS, by_category, by_month — всегда по документам.
- COGS: сумма `cost_amount` по строкам документов (`rashod`, `dish_sale` sale − `return_customer`; `return_supplier` в COGS не входит)
- Долги (`getDebtorsReport` / `getCreditorsReport`): начислено = расход / приход **минус** возвраты от клиента / поставщику (`returned`), оплачено = `customer_income` / `supplier_payment` (по документу или по контрагенту), **плюс денежные возвраты** (`refunded`: `other_income` с поставщиком = поставщик вернул деньги; `other_expense` с клиентом = выдали клиенту — возврат, «Долг клиентам»), + начальное сальдо (все confirmed НС, без фильтра даты — это долг «сейчас»). `getCounterpartyDebtAsOf` — тот же долг на дату. В акте сверки и «Движении долга поставщикам» строки НС учитываются **по дате документа** (до периода → входящее, внутри → операция / «Корр. сальдо»). Оплата, привязанная к документу без контрагента, получает контрагента документа. Те же денежные возвраты учитывают «Долги поставщикам» и акт сверки (строки «Возврат денег от поставщика» / «Выдано клиенту», дебет)
- Такие расчёты с контрагентом **не входят в P&L** (прочие доходы/расходы без `document_id` с контрагентом соответствующего типа)
- Долги сотрудников / отделов (`getLiableDebtsReport`): remainder-документы с `liable_user_id` / `liable_department_id`, начислено = сумма списания, погашено = `other_income` с `document_id` списания
- **Зарплата по начислению:** расход P&L = начисления ведомости (`payroll_ledger.entry_type = 'accrual'` по дате, строка «Зарплата (начислено по ведомости)», `source: 'payroll_accrual'`); кассовые выплаты из ведомости (`payroll_ledger.payment_id`) в расходы **не входят** — это погашение долга. Ручные кассовые расходы «Зарплата» без ведомости (в т.ч. импорт листа кассы) остаются расходом. Долг по зарплате (сумма положительных `payroll_employees.balance`) — `payroll_debt` в сводке НС, вычитается из чистой позиции, подсказка под «Кредиторской задолженностью».
- Прочие доходы/расходы: кассовые операции (кроме расчётов между филиалами `counter_branch_id`) + confirmed `inventory` без `remainder` (недостача → расход «Инвентаризация», излишек → доход; сверка **складской факт** `net×qty` с `book_qty`, не штуки с учётом) + remainder-списание по `article_id` (не дублировать в «Инвентаризация»)

### 9.7 MyShop

- Публичная витрина: `/shop/:branchId` (без auth)
- Заявки сотрудников: `shop_orders` → статусы → опционально генерация документа
- Конструктор layout: `GET/PUT /api/myshop/layout`

### 9.8 Начальное сальдо

Типы строк: stock, debtor, creditor, cash, bank. Документ `opening_balance` + `opening_balance_lines`.
**Сводка на `/opening-balance`** (`getBusinessBalanceSummary` / `getMoneyBalances` в `server/openingBalance.js`): **Касса** = НС кассы + только наличные оплаты (`bank_account_id IS NULL`) с даты самого раннего проведённого НС **со строкой «касса»** (`cash_start_date` из `getConfirmedOpeningTotals`; НС только с долгами дату не задаёт); **Банк** = НС банка + все операции по счетам (`bank_account_id IS NOT NULL`), как сальдо на `/payments`. «В кассе» у кассира (`getCashShiftSummary`) считается так же — банковская выписка кассу не меняет. **Дебиторка / кредиторка** — только положительные балансы (как отчёт «Задолженности»); отрицательные отдельно: `debtors.overpaid` (переплаты клиентов, в т.ч. эквайринг без расходов) и `creditors.prepaid` (авансы поставщикам), в карточках подсказкой. Чистая позиция = склад + дебиторка − переплаты − кредиторка + авансы − долг по зарплате + требования к филиалам − долг филиалам + касса + банк.
Строки **bank** требуют `bank_account_id` (остаток вручную по каждому р/с из справочника `bank_accounts`).
Строки **stock** при проведении **прибавляют** остаток по себестоимости (`receiveDepartmentStock`, как приход), снятие проведения вычитает (`reverseReceiveDepartmentStock`; если товар уже ушёл — ошибка). Раньше НС перезаписывала остаток.
В списке: колонка **Название** (`title` / `type_label` из состава строк: «Сальдо товаров», «Сальдо кассы», «Сальдо банка», «Клиенты нам должны», «Долг поставщикам»); иконки `ActionIcons` (карандаш / глаз / урна); у проведённого карандаш с подтверждением снимает проведение → снова **черновик** (можно править и провести заново), **если нет более поздних складских движений** по тем же товарам/отделам (админ — без этой проверки, см. 9.3). Старые «Отменён» тоже открываются на правку.
**Старое поле «Сальдо» в карточке контрагента** (`counterparties.opening_balance`): больше **не редактируется** — create/update с другим значением → ошибка «…вводится документом «Начальное сальдо»» (клиент поле не шлёт; в форме показывается только ненулевое, read-only). Ненулевые значения пока учитываются в долгах/акте сверки как раньше. Перенос: `GET /api/opening-balance/legacy-counterparty` (список), `POST /api/opening-balance/legacy-counterparty/transfer` `{ counterparty_id? }` (`opening_balance.edit`, аудит `opening_balance.legacy_transfer`) → `transferLegacyCounterpartyBalances` создаёт **проведённый** НС (строки debtor/creditor, add) датой **за день до первой операции филиала** (или сегодня) и обнуляет поле в одной транзакции — долги и входящее сальдо акта не меняются; закрытие периода не проверяется (сумма только переезжает). На `/opening-balance` — баннер «Старое сальдо в карточках контрагентов» с кнопкой «Перенести в документ».
Строки **debtor/creditor** («Клиенты нам должны» / «Долг поставщикам»): выбор контрагента — `CounterpartySearchSelect` (имя, ИНН карточки и фирм, раскладка/транслит), не длинный `<select>`. Выбран контрагент, сумма пустая или 0 — это **0**, долга нет (и add, и set). Строки без контрагента при сохранении отбрасываются.
Админ в «Долг поставщикам»: галочка **«Долг на дату»** (`balance_mode=set`) — сумма в строке = какой долг должен быть на **дату сверки** (дата документа; по умолчанию сегодня, можно выбрать прошлую — приходы/оплаты после неё считаются сверху); пусто = 0; при проведении `amount` = цель − `getCounterpartyDebtAsOf` на эту дату (дельта, может быть отрицательной), `target_amount` сохраняется. Без галочки сумма по-прежнему **добавляется**. Не админ — только add (иначе 403). Повторная установка той же суммы не проводится. В акте сверки set-строка — «Корректировка долга» на дату документа (`/opening-balance?open=`).
**«Разницу в P&L»** (`pnl_correction` в create/update, только вместе с set-строками): `documents.article_id` = статья `exp_supplier_adjust` «Корректировка расчётов с поставщиками» (`ensureDefaultCashArticle`); в `getPnLReport` дельты set-строк (creditor +, debtor −) по дате НС: рост долга поставщику → прочий расход, падение → прочий доход (`source: 'debt_adjustment'`). Без галочки корректировка меняет только долг, P&L не трогает. Касса не создаётся.
**Закрытие периода** (`server/periodLock.js`, `settings.period_lock_{branchId}`): операции с датой **≤ даты закрытия** нельзя проводить, отменять, править и удалять — **никому, включая admin** (`assertPeriodOpen`, ошибка 409 «Период по … закрыт»). Проверяется: `createDocument` (status confirmed), `updateDocument` (проведённый — старая и новая дата; draft→confirmed — новая), `confirmDocument`, `cancelDocument`/`deleteDocument` у проведённых, `createPayment`/`updatePayment`/`deletePayment`/`deletePaymentsByDate`, импорт выписки (`confirmBankStatementImport`), НС (create confirmed / confirm / снятие проведения). Черновики создаются и правятся свободно. API: `GET /api/period-lock` (`opening_balance.view`) → `{ locked_until }`, `PUT /api/period-lock` `{ locked_until | null }` — только admin, аудит `period_lock.set`. UI — блок «Закрытие периода» на `/opening-balance`.

### 9.9 Импорт банковской выписки (Ipak Yuli)

- Формат: Excel `AccReferenceReport*.xlsx` (Internet Bank Ipak Yuli, «Справка о работе счета»); шаблон: `/templates/AccReferenceReport-template.xlsx`
- **Справочник счетов** `bank_accounts` (название, р/с, валюта); дефолтный счёт — **«Основной»**; из шапки файла (`Счет: 2020…`) определяется р/с; **если счёта нет — предупреждение**, сохранение блокируется
- UI: `/payments` → выбор счёта → «Загрузить выписку» → превью (строки **сгруппированы по датам**) → подтверждение
- Список дней: кнопка **«Столбцы»** — показать/скрыть колонки (portal поверх `.card`, чтобы меню не обрезалось; `localStorage` `bank_days_visible_columns_v1`); шапка колонок при скролле — **fixed pin** (`.bank-days-head-pin`, z-index ниже сайдбара); геометрия pin при toggle сайдбара обновляется через DOM (без setState-шторма), список остаётся видимым; зелёная вспышка при закреплении
- После импорта в списке Банка: **одна календарная дата = одна строка** по выбранному счёту (тип = название счёта); внутри — операции дня (`payments`); открытие/редактирование/удаление строк
- Confirm импорта: JSON до **20mb** (месячная выписка ~400 строк); клиент шлёт урезанные поля строк
- Удаление выписки: `DELETE /api/payments/by-date/:date?bank_account_id=`
- Повторная загрузка той же даты (того же счёта): diff → замена без дублей
- В списке и карточке дня: **сальдо нач. / дебет / кредит / сальдо кон.** от НС этого счёта + обороты дней (`GET /api/payments/bank-opening?bank_account_id=`)
- Ручные операции попадают в выписку своей даты и счёта; фильтры С/По по дате
- Операции остаются в `payments` (не складской `documents.type`); P&L/долги без изменений
- API: `GET/POST/PUT/DELETE /api/bank-accounts`; `POST /api/payments/import/parse`, `POST /api/payments/import/confirm` `{ rows, bank_account_id, replace_dates }`
- **Дебет** по ИНН фирмы клиента → `other_expense` (выдача/возврат клиенту), не оплата поставщику
- **Дебет:** оплата поставщику по ИНН — сверка **ИНН + название + р/с** (ИНН **только из названия** контрагента в выписке, не из назначения платежа): новый ИНН → новая фирма; ИНН и название совпали, р/с другой → новый счёт у той же фирмы; иначе legacy `counterparties.inn`; **комиссии банка / РКО** (`комиссионн`, `оп.обс`, счёт `16401`) → `other_expense` + статья **«Услуга банка»** (`exp_bank_service`); расход клиенту по ИНН → `other_expense`
- **Кредит эквайринг** (Click / Payme / Терминал / Инкассо / Humo / Uzcard / Uzum): один контрагент **«Клиент»** с **фирмами-каналами** (как фирмы у поставщика) + договоры с тем же именем; при старте/импорте `ensureRetailClientSetup` создаёт недостающие; в списке дня под «Клиент» — название канала
- **Кредит** по ИНН клиента/поставщика: приход от клиента или возврат от поставщика
- Новые юрлица без ИНН/названия в справочнике: уведомление в превью; при сохранении автосоздание поставщика + фирмы (можно выбрать существующего вручную)
- ИНН и название совпали, р/с другой: флаг `is_new_account` — при сохранении обновляется `counterparty_firms.bank_account`
- Дедупликация: `payments.external_ref`; пакет: `import_batch_id`; договор на оплате: `contract_id`; фирма: `payments.firm_id`; счёт: `payments.bank_account_id`
- Привязка к складским документам — следующий этап

### 9.10 Фирмы поставщика (юрлица)

- **Контрагент-поставщик** — торговое имя (напр. «Мурод»); **фирмы** (`counterparty_firms`) — юрлица с ИНН для оплат и сверки
- У поставщика в карточке (`/counterparties`): компактная форма; «Фирмы (N)» → список фирм; в карточке фирмы — договоры (создать/редактировать); также иконка договоров в списке фирм; договоры с `firm_id`
- У клиента: кнопка «Договоры» в карточке (Click/Payme/Терминал)
- API договоров: `GET/POST /api/counterparties/:id/contracts?firm_id=`, `PUT/DELETE .../contracts/:contractId`
- API: `GET/POST /api/counterparties/:id/firms`, `PUT/DELETE /api/counterparties/:id/firms/:firmId`
- **Объединение** автосозданных карточек под торговое имя: в карточке контрагента — **«Присоединить к…»** (`POST /api/counterparties/:id/merge-into` `{ target_id }`); в карточке фирмы — **«Перенести к…»** (`POST /api/counterparties/:id/firms/:firmId/move` `{ target_id }`). Тот же филиал и `type`; фирмы источника → к цели (совпадение ИНН → склейка: договоры/ссылки на существующую, доп. р/с в заметки); документы, оплаты, НС, отметки сверки, `product_suppliers`, telegram aliases перепривязываются; пустая карточка удаляется. Аудит `counterparty.merge` / `counterparty.firm_move`. UI: `MergeCounterpartyModal` + `CounterpartySearchSelect`
- Импорт выписки и ручные оплаты: `firm_id` на платеже; поиск по ИНН через `findCounterpartyFirmByInn`
- **Акт сверки** (`/reports/reconciliation`): считается на сервере `GET /api/reports/reconciliation` (`server/services/reconciliation.js`, право `reports.view` — без `getPayments`, нет 403 у склада и обрезки кассира 3 днями). Поставщик: приход (дебет) / возврат поставщику / оплата (кредит); клиент: расход (дебет) / **возврат от клиента** / оплата (кредит). Оплата учитывается по `counterparty_id` или по контрагенту привязанного проведённого документа. **Сальдо на начало периода** = начальное сальдо (без фильтра фирмы/договора) + все движения до `date_from`. Контрагент выбирается поиском (`CounterpartySearchSelect`, имя/ИНН, раскладка/транслит); фильтр «Фирма» (все / конкретная); строки без `firm_id` видны только при «Все фирмы»; клик по строке документа открывает `DocumentPreviewModal` — **только просмотр** (шапка, позиции, доп. расходы, итог; без полей ввода и кнопок изменения); кнопка **«История»** — `DocumentHistoryModal`; кнопка **«Открыть документ ↗»** открывает оригинал в новой вкладке для редактирования (`/prihod|/rashod|/return-supplier|/return-customer|/transfer?open={id}` при праве на тип, иначе `/documents?open={id}` при `documents.view`; без прав кнопки нет)
- **Отметки сверки** (`reconciliation_marks`): кнопка «✓ Отметить сверку» → дата (в пределах периода акта) + комментарий; сальдо на дату берётся из строк акта и сохраняется снимком. Отметка привязана к срезу фильтра (контрагент + фирма + договор; пусто = «все»). В шапке — «Последняя сверка: дата · сальдо · кто»; в таблице зелёная строка «✓ Сверено на …» после операций этой даты. Удалить может автор отметки или admin; создание/удаление пишутся в `audit_log` (`reconciliation.mark` / `reconciliation.unmark`)
- Миграция: существующий `counterparties.inn` → первая фирма поставщика (`cfm_<counterparty_id>`)
- **Реквизиты из выписки** (без сумм, только справочник): `/statement-requisites` — вставка текста Client Bank или Excel AccReferenceReport → уникальные контрагенты по ИНН/названию, все р/с, договоры из назначения; `POST /api/counterparties/from-statement/parse` / `parse-text` / `apply` (`statementRequisites.js`, `parseAccReferenceReportText`). Эквайринг и комиссии пропускаются. Несколько р/с у одной фирмы — первый в `bank_account`, остальные в заметки карточки
- **Следующий этап:** выбор фирмы в приходе (`documents.firm_id`)

---

### 9.11 Прайсы поставщиков

- Документ `documents.type = supplier_price`: дата, поставщик (`counterparty_id`), строки в `document_items` (товар/вариант + цена; qty=1)
- Статусы: `draft` → `confirmed` (без движения остатков); отмена проведения → снова `draft`
- UI: `/supplier-prices` (права `products.view` / `products.edit`)
- API: `GET/POST /api/supplier-prices`, `GET/PUT/DELETE /api/supplier-prices/:id`, `POST .../confirm`, `POST .../cancel`
- Prefill цены в приходе (`getProducts?last_doc_type=prihod&counterparty_id=`): **прайс поставщика** (последний confirmed с датой ≤) → иначе last price из приходов → avg_cost → каталог
- При **проведении прихода**: автосоздание/обновление прайса на ту же дату+поставщика (цены из строк прихода мержатся в документ)
- История цен = сами прайс-документы + строки приходов; отдельной history-таблицы цен нет

### 9.12 Face ID и зарплата на кассе

- Внешний сервис Face ID (Swagger `/docs`): адрес **задаётся в настройках филиала** (`base_url`), значения по умолчанию нет. Старый `faceid.up.railway.app` удалён — сохранённый адрес `*.railway.app` считается пустым (`normalizeFaceIdBaseUrl`), синк без адреса → ошибка «Укажите адрес сервиса Face ID». Авторизация к Face ID: заголовок `X-Device-Key`.
- Настройки филиала в `settings.faceid_config_{branchId}`: `enabled`, `base_url`, `device_key`, `webhook_secret`. UI: Касса → Зарплата → «Face ID» (admin).
- Синхронизация: `POST /api/faceid/sync/employees` → `GET /api/integration/employees`; `POST /api/faceid/sync/attendance` → `GET /api/integration/attendance`.
- Входящие отметки (push): публичный `POST /api/integrations/faceid/events?branch_id=` с `X-Device-Key` или `X-Webhook-Secret`; тело — одно событие или `{ events: [...] }` (`type` in/out/auto, `employeeId`/`tabNo`/`fullName`, `timestamp`). CSRF для `/api/integrations/*` отключён.
- Сотрудники зарплаты: `payroll_employees` (синк из Face ID или импорт Excel, `balance` = долг к выплате).
- Личный кабинет: у каждого `view_token` (base64url). Единая ссылка `/e/:token` (`view_path`). Без логина в систему — кабинет (долг, оклад, рейтинг явки, вход/выход сегодня, выплаты). С логином (`users.payroll_employee_id`) — вход в работу. Старый `/s/:token` и `GET /api/public/payroll/:token` остаются. Копирование/ротация: `POST /api/payroll/employees/:id/view-link` (`users.edit`) — та же ссылка, что и на вкладке «Вход в систему». Внутри приложения кабинет ещё на `/me` (`GET /api/payroll/me`).
- При создании/редактировании логина выбор ФИО из зарплаты пишет `users.payroll_employee_id`.
- Импорт Excel (экспорт Face ID): кнопка **«Импорт Excel»** на `/employees` (вкладка «Зарплата / Face ID»); `POST /api/payroll/employees/import-xlsx` (multipart `file`, `users.edit`); фирма → филиал (`scope=all` создаёт филиалы — **только admin на главном филиале**; остальным сервер принудительно ставит `scope=branch` — только текущий); также JSON `POST /api/payroll/employees/import` и CLI `npm run db:import-payroll -- file.xlsx`.
- **Связь выплаты с кассой:** выплата пишет `payroll_ledger` (`payout`, `payment_id`). Удаление этой кассовой операции (`deletePayment`, `deletePaymentsByDate`) удаляет запись выплаты и **возвращает долг** сотруднику; сумму/тип такой операции менять нельзя (ошибка — удалить и выплатить заново), смена даты синхронизирует дату в ведомости.
- Выплата на кассе: кнопка **Зарплата** → ведомость в стиле печатного листа (2 колонки таблиц по отделам: № / отдел / OYLIK / KIRISH—CHIQISH / IMZO; SANA + название филиала; нумерация с 1 в каждом отделе; модалка шире ~1320px, ячейки с отступами) → клик по строке → **Начислить** + **Выплатить**; остаток (`balance + accrue − pay`) копится как долг. Создаётся кассовый `other_expense` со статьёй `exp_salary`.
- KIRISH/CHIQISH: первая «вход» и последняя «выход» за дату смены (`GET /api/payroll/employees?date=YYYY-MM-DD`); IMZO — два квадрата (вход/выход).
- По умолчанию ведомость с галочкой **«Только с отметкой»** (`present=1`) — только сотрудники с Face ID-отметкой за дату смены; снять галочку — весь список филиала.
- API: `GET /api/payroll/employees?date=&present=`, `POST .../accrue`, `POST .../pay`, `GET .../ledger`, `POST .../:id/view-link`, `GET /api/payroll/attendance/recent`, `GET /api/public/payroll/:token`, `GET /api/payroll/me`.

### 9.13 Удаление справочников

- **Контрагент:** только при 0 упоминаний (документы, оплаты, строки НС); telegram-сообщения отвязываются, отметки сверки удаляются
- **Договор:** нельзя, если есть в документах или оплатах; у фирм ссылка снимается
- **Товар:** удалить безвозвратно нельзя, если он есть в документах, калькуляциях (в т.ч. как исходный), НС, заявках MyShop — только архив
- **Филиал:** нельзя при сотрудниках, документах, контрагентах, оплатах, калькуляциях, зарплате, заявках, остатках; иначе удаляются засеянные отделы/статьи/счета/роли филиала
- **Сотрудник:** нельзя, если на нём долг по инвентаризации (`liable_user_id`) — только отключить
- **Импорт зарплаты** при создании филиала досеивает роли филиала (`seedBranchRoles`)

### 9.14 Приходы из Telegram (группа с темами)

- Бот (polling) слушает `message` / `edited_message` в группах. Чтобы видеть обычные сообщения, бот должен быть **админом** группы или с выключенным privacy (`/setprivacy` → Disable). Каждая увиденная группа/тема пишется в `telegram_topics` (название темы — из `forum_topic_created`); `/topic` в теме отвечает Chat ID / ID темы
- Тема включается на `/prihod-telegram` → «Темы»: режим «Приход» + отдел-склад (привязывает тему к активному филиалу; тему чужого филиала менять нельзя). Флаги: **автосоздание** (по умолчанию да), **автопроведение** (нет; только если у всех строк найдена цена), **ответ в теме** (да)
- Разбор (`telegramPrihodParser.js`): строка без цифр с `:` или окончанием `-дан/-тан/dan` — поставщик (стем без окончания: «Жалилдан» → «Жалил»), несколько поставщиков в одном сообщении → отдельные `part`. Строка товара: название + с конца числа с ед. (`кг/kg/г/л/шт/та/дона`), разделители `-–=:`. Вес главнее штук («-2та-26,2кг» → 26,2 кг, `pieces` = 2); граммы → кг; вес перед штуками считается фасовкой в названии. «К,ўзи» → «Қўзи». Строки без чисел — `notes`, сообщение без товаров игнорируется
- **Порядок разбора: дата → поставщик → товары поставщика.** Дата документа (`doc_date`) — **всегда дата сообщения в Telegram** (Asia/Tashkent; при вставке истории — дата из заголовка «Автор, [дд.мм.гггг чч:мм]»). Дата, написанная в тексте (`parseDateLine`: «06.10», «Сана: 6.10», «06.10 Жалилдан:»), **не используется** — строка просто пропускается (не попадает в заметки, заголовок поставщика после неё распознаётся); «Сон 4.5 кг» датой не считается
- Товары сначала ищутся среди **товаров этого поставщика** (`product_suppliers` + его приходы и прайсы, не отменённые): уверенный выбор там — берём его (`matched_via: 'supplier'`), иначе весь справочник. В подсказках товары поставщика первыми (★)
- **Ключевые слова товара** (`products.keywords`, «Ковурга, Корейка» у «Сарпанжа») сравниваются как дополнительные названия (у товара с вариантами — «слово + вариант»)
- Сопоставление (`services/telegramPrihod.js`, считается при чтении): сначала `telegram_aliases`, затем пословное сравнение (`matchTokens` / `tokenSimilarity` / `scoreTokens` в `telegramPrihodParser.js`). `matchKey` сводит латиницу и кириллицу (рус./узб.) к одному написанию: регистр, латиница→кириллица (o'→у, q→к, x/h→х, sh/ch/ye…), ё/қ/ғ/ў/ҳ → е/к/г/у/х, й/ы→и, э→е, щ→ш, ц→с, без ъ/ь и двойных букв — «Qo'zi» = «Қўзи» = «Кузи». Слова совпадают точно (1), с окончанием до 3 букв (0,85: «Жигар»/«Jigari», «Сон»/«soni», «Жалил»/«Jalil aka»), с опечаткой в 1 букву при длине ≥ 4 (0,8: «Мурот»/«Murod»). Балл: все слова сообщения найдены → 50 + 30×сходство + 15×доля покрытых слов названия (полное = 95), иначе ≤ 40. Подсказки ≥ 25; авто-выбор если лучший ≥ 70 и отрыв от второго ≥ 5 (сначала среди товаров поставщика, потом по всему справочнику). Поставщик — так же по имени без «-дан» и по исходному слову. В карточке входящих при несовпадении показывается «похоже: …». Товары с вариантами сопоставляются только с вариантом. Кол-во конвертируется в ед. товара (кг→г, кг→шт если указаны штуки)
- Цена префилла — `getPrihodPrefillPriceMap` (прайс поставщика → последний **проведённый** приход поставщика → любой), иначе 0
- Если всё распознано и включено автосоздание — **черновик** `prihod` (дата = дата сообщения по Asia/Tashkent, отдел темы, комментарий «Из Telegram · автор · дд.мм чч:мм»), недостающие связи `product_suppliers` создаются автоматически; бот отвечает в теме. Иначе запись ждёт в «Входящих»; ответ в теме перечисляет, что не сопоставлено
- Ручной разбор: поставщик/товары/кол-во/цена → «Создать черновик» / «Создать и провести» (`documents.confirm`); галочка «Запомнить сопоставления» пишет `telegram_aliases` — следующие такие сообщения создаются сами. **Нет поставщика** — «+ Новый» / «+ Создать поставщика «…»» (`counterparties.edit`, `CounterpartyCreateModal` с префиллом имени). **Нет товара** — «+ Новый товар «…»» (`products.edit`, `ProductCreateModal` с префиллом имени/ед. и привязкой к выбранному поставщику). **Нет нужного варианта** у товара с вариантами — кнопка «+ Новый вариант «…» в «товар»» (выбранный товар или товары из подсказок; право `products.edit`): строка из сообщения становится названием (можно поправить), при создании прихода `addProductVariant()` (`services/products.js`) добавляет вариант (цена каталога = цена товара, остаток 0, остальные варианты не трогаются; такое имя уже есть — берётся оно, из архива — восстанавливается), приход идёт на него, сопоставление запоминается. Товару без вариантов вариант так не добавить. «Создать готовые» — черновики по всем полностью распознанным
- Правка сообщения в Telegram: черновик обновляется (цены уже введённые сохраняются); если приход проведён — только предупреждение в теме. Повторная доставка того же `message_id` не дублирует
- Удаление прихода возвращает сообщение в «Входящие» (`deleteDocument` сбрасывает `telegram_inbox.document_id`). «Пропустить» нельзя при живом приходе
- История до подключения бота: «Вставить из Telegram» — текст из Telegram Desktop (`Нодирбек, [09.10.2026 8:39]` или `[09.10.2026 8:39] Нодирбек: …`), отдел и дата по умолчанию; дубли отсекаются по хешу (`chat_id = 'paste'`)
- Удаление филиала чистит `telegram_inbox` / `telegram_aliases` и отвязывает темы; сброс операционных данных чистит inbox и aliases
- **Фото прихода / умный приход (OpenRouter):** в теме «Приход» фото тетради → `recognizePrihodPhoto` (`openRouter.js`): JSON с **несколькими блоками** `groups[]` (заголовки «Перег: …», «Қолга олинган» и т.п.), у строк **qty/unit/price/amount** (цена из суммы если надо), **extra_costs** (стоянка/бензин → доп. расходы прихода, обычно не в себестоимость), `total`. `handleIncomingPhoto` создаёт **отдельный черновик на каждого поставщика** (`telegram_inbox.part`), фото во входящие и во вложения; несопоставленное — `ai_pending_json` / статус error на блок. В теме сводка «блоков N, черновиков M» + 🟡/👍. UI разбора: создать поставщика/товар на месте. Настройки: `/telegram` → ИИ. Ручная загрузка: `POST /api/documents/:id/attachments`, `POST /api/telegram-prihod/inbox/:id/media`

---

## 10. API (сводка)

Полная спецификация: `GET /api/openapi.json` и `GET /api/docs`.

### Публичные (без auth)

```
GET  /api/health
GET  /api/app-version
GET  /api/public/shop/:branchId/catalog
POST /api/public/shop/:branchId/orders
GET  /api/push/vapid-public-key
GET  /api/app/snab-update
GET  /api/app/web-manifest?start=…   # динамический PWA-манифест (start_url по роли)
GET  /manifest.webmanifest           # то же (публичный alias)
GET  /api/public/snab-apk
GET  /api/public/payroll/:token      # кабинет сотрудника зарплаты (view_token); вход по ссылке — POST /api/auth/login-link
GET  /downloads/snabzenie.apk        → 302 на GitHub Releases
POST /api/integrations/faceid/events # webhook приход/уход Face ID (X-Device-Key)
```

### Auth (дополнительно для снабжения / телефона)

```
GET  /api/app/snab-install           # shop_orders.view — ссылки APK/PWA
POST /api/push/subscribe             # Web Push или FCM; права: снабжение / касса / приход / перемещение / documents.view
POST /api/push/unsubscribe
```

### Auth

```
POST /api/auth/login
POST /api/auth/login-link            # публичный: { token } → { mode:'app', user, home } или { mode:'cabinet', cabinet }
GET  /api/auth/me
POST /api/auth/logout
POST /api/auth/change-password
GET  /api/auth/roles
```

### Основные группы (требуют auth)

| Префикс | Файл маршрутов | Назначение |
|---------|---------------|------------|
| `/api/products` | catalog.routes.js | Номенклатура, варианты, изображения; `department_id` — остатки отдела; `in_stock=1` — только остаток > 0; при `department_id` без требования `visible` (склад); права также transfer/prihod/rashod/view/inventory |
| `/api/calculations` | catalog.routes.js | Калькуляции; `pending_lines` / `pending_count`; `POST /import-xlsx`, `GET /import-template.xlsx` |
| `/api/documents` | documents.routes.js | Складские документы (`date_from`, `date_to`, `counterparty_id`, `product_id`, `variant_id`, type, status, **`q`** — текстовый поиск по номеру, контрагенту, комментарию, отделам/филиалам и товарам в строках (название, вариант, артикул, `keywords`; `server/searchText.js` поверх `matchKey`: регистр, латиница/кириллица, неверная раскладка, слова в любом порядке; `consumption`-строки не ищутся); при `q` у документа `search_matches` (до 3 совпавших товаров) и `search_matches_more`; `amount_sum`/страницы считаются уже по найденным); при `type=peremeshchenie` у пользователя с `department_id` — фильтр involving + `direction=in|out`; при `product_id` — JOIN `document_items`…; `GET /api/documents/inventory/stock?department_id=` (+ опционально `product_id`/`variant_id` — одна позиция, в т.ч. с нулевым остатком; в снимке `net_weight` из каталога) — права inventory/transfer/rashod/prihod/documents.view; `GET /api/documents/inventory/options` — статьи расхода и сотрудники филиала для полной инвентаризации; `type=inventory` скрывает `remainder` (у родителя `remainder_document`); `GET /api/documents/:id` у полной — `remainder_items` (товар, учёт, сумма); у строк документов — `variant_name`; у инвентаризации — `net_weight`; в шапке `firm_name` / `firm_inn`; доступ к карточке — как у списка (`documents.view` открывает любой тип, иначе право на тип); `GET /api/documents/:id/history` — история «было → стало» (те же права + `opening_balance.view` / `products.view` для НС и прайсов) |
| `/api/inventory-month` | inventoryMonth.routes.js | Пересчёт месяца (`documents.inventory`): `GET ?date=&rows=1` — сводка сессии (отделы, строки, прошлый пересчёт), `POST /start` `{ date }`, `GET /sheet/:id` — лист отдела, `PUT /line` — автосохранение факта строки, `GET /export.xlsx?date=`, `POST /confirm` `{ date }` (+ `documents.confirm`) |
| `/api/supplier-prices` | supplierPrices.routes.js | Прайс-документы поставщика (CRUD + confirm/cancel); `products.view`/`products.edit` |
| `/api/counterparties` | counterparties.routes.js | Контрагенты, договоры (`/:id/contracts` CRUD), `/:id/firms` — юрлица поставщика (CRUD); `POST /:id/merge-into` `{ target_id }` — присоединить карточку к другому (фирмы + документы/оплаты); `POST /:id/firms/:firmId/move` `{ target_id }` — перенести одну фирму; `POST /from-statement/parse` (multipart Excel AccReferenceReport), `POST /from-statement/parse-text` `{ text }` (копипаст Client Bank «Справка о работе счета», колонки `|`/Tab), оба → уникальные реквизиты без сумм; `POST /from-statement/apply` (`counterparties.edit`) |
| `/api/payments` | finance.routes.js | Оплаты; `GET/POST/PUT/DELETE /api/bank-accounts`; `GET /bank-opening?bank_account_id=`; `DELETE /by-date/:date?bank_account_id=`; import parse/confirm |
| `/api/payroll`, `/api/faceid` | faceid.routes.js | Зарплата + Face ID: settings (admin), sync, `POST /payroll/employees/import-xlsx` (Excel), JSON import, список по отделам, accrue/pay, `POST /payroll/employees/:id/view-link` |
| `/api/cash-articles` | finance.routes.js | Статьи кассы |
| `/api/stats`, `/api/reports/*` | org.routes.js | Отчёты, дашборд; `GET /api/reports/inter-branch` — расчёты с филиалами (`rows`, `receivable`, `payable`); `POST /api/inter-branch/settlements` — оплата между филиалами (admin); `GET /api/reports/liable-debts?include_zero=1` — долги сотрудников/отделов по списанию инвентаризации (`rows`: должник, `charged`, `repaid`, `balance`, `documents`); `GET /api/reports/stock-movement?date_from&date_to&department_id&category_id` — движение товаров по отделам в кол-ве (`kinds`, `departments`, `rows`: товар+вариант+отдел, `opening`, `movements{kind}`, `in_total`, `out_total`, `closing`); `GET /api/reports/stock-movement/details?product_id&variant_id&department_id&date_from&date_to` — документы позиции с нарастающим остатком; `/api/reports/supplier-debts` (`supplier_ids` через запятую или `supplier_id`; `by_firm=1` — у строк `firms[]`: фирма поставщика (`id`, `name`, `inn`) с теми же колонками + «Без фирмы» (`id: null`) = итог − сумма фирм; фирма документа: `documents.firm_id` → фирма договора → у возврата фирма исходного прихода; фирма оплаты: `payments.firm_id` → фирма привязанного прихода → фирма договора; НС всегда «Без фирмы»); `/api/reports/cash-articles?date_from&date_to` — обороты по статьям **только** `req.branchId` (платежи + JOIN статей по `ca.branch_id`); `GET /api/reports/reconciliation?counterparty_id&date_from&date_to&firm_id&contract_id` — акт сверки (`opening` на начало периода, `rows`); `GET/POST /api/reports/reconciliation-marks` (`counterparty_id`, `firm_id`, `contract_id`), `DELETE /api/reports/reconciliation-marks/:id` — отметки акта сверки (`reports.view`; удаление — автор или admin) |
| `/api/branches`, `/api/departments`, `/api/users` | org.routes.js | Оргструктура; `POST /api/users/:id/login-link` — новая ссылка входа (`users.edit`); в списке сотрудников `login_path` |
| `/api/roles` | org.routes.js | Роли и права |
| `/api/shop-orders` | shopOrders.routes.js | Заявки MyShop |
| `/api/opening-balance` | openingBalance.routes.js | Начальное сальдо; `GET /counterparty-debt?counterparty_id=&date=&exclude_document_id=` — долг на дату (`opening_balance.edit`); строки `balance_mode` add/set + `target_amount` |
| `/api/telegram/*` | telegram.routes.js | Telegram |
| `/api/ai/*` | ai.routes.js | OpenRouter (`telegram.settings`): `GET/PUT /api/ai/settings` (api_key, model; ключ маскируется), `POST /api/ai/models/refresh` — актуальный список моделей, `GET /api/ai/models` — кэш |
| `/api/telegram-prihod/*` | telegramPrihod.routes.js | Приходы из Telegram (`documents.prihod`): `GET /inbox?status=pending\|created\|ignored&date_from&date_to` (`items` с `analysis`, `source_kind`/`media_url`/`media_missing`, `counts`), `POST /inbox/:id/media` multipart `file` — прикрепить исходное фото (старые записи без файла; если приход уже создан — копирует во вложение), `POST /inbox/:id/create` `{ date, department_id, counterparty_id, items[{line_index, product_id, variant_id, new_variant_name?, quantity, price}], remember, confirm }` (confirm требует `documents.confirm`; `new_variant_name` — добавить вариант товару, требует `products.edit`), `POST /inbox/create-ready` `{ ids }`, `POST /inbox/:id/status` `{ status: ignored\|new }`, `POST /import-text` `{ text, department_id, date }`, `GET /topics`; `PUT /topics/:id` `{ mode, department_id, auto_create, auto_confirm, notify }` — `telegram.settings` |
| `/api/admin/*` | admin.routes.js | Аудит, бэкапы, сброс данных, сессии |
| `/api/staff/location` | staff.routes.js | Геолокация снабженца (POST, текущая точка + история) |
| `/api/admin/staff-locations` | staff.routes.js | Текущие позиции снабженцев (admin) |
| `/api/admin/staff-locations/history` | staff.routes.js | История точек за день/время для маршрута (admin) |
| `/api/admin/push/send` | push.routes.js | Рассылка push-уведомлений снабженцам (admin) |
| `/api/admin/push/subscribers` | push.routes.js | Список подписчиков push (admin) |

---

## 11. Страницы UI

| Маршрут | Файл | Права |
|---------|------|-------|
| `/` | Dashboard.jsx | dashboard.view; «Топ по стоимости остатка» — `stock × avg_cost` склада; **телефон (≤768px):** «Рабочий стол» — сетка «Быстрый доступ» (`MobileWorkspaceHome` + `mobileQuickLinks.js`) + Telegram внизу; dock скрыт; desktop-дашборд без изменений |
| `/products` | Products.jsx | products.view; поле **Ключевые слова** в карточке и в `ProductCreateModal` (другие названия через запятую; под названием в списке «Также: …»; поиск в списке и `ProductSelect` ищет и по ним); колонки **Цена справочника** и **Себест. склада** (филиал); у цен стрелка ▲/▼ по последним двум приходам (дороже/дешевле); в карточке — avg по отделам; клик по названию (при `documents.prihod` / `documents.view`) → модалка приходов с фильтром **Месяц / Год** и даты **С/По**; у варианта — только его строки (`variant_id`); у родителя — все по `product_id`; строка открывает `/prihod?open={id}` в **новой вкладке**; архивировать / удалить товар — только admin (как на сервере) |
| `/prihod-telegram` | TelegramPrihod.jsx | documents.prihod; меню «Закупки → Из Telegram». Вкладка **Входящие**: карточки с бейджем источника **Фото / Текст / Вставка**, синяя иконка Telegram (`telegram_url` → `t.me/c/…`) на исходное сообщение в группе/теме; для фото — превью (`media_url`) или зона **«Прикрепить фото / скрин»** если файл не сохранился (`media_missing`); распознанный поставщик/товары; фильтры Ждут проверки / Созданы / Пропущены / Все; «Разобрать и создать» → окно сопоставления (превью фото; **+ Новый поставщик** / **+ Новый товар** / новый вариант без ухода со страницы; права `counterparties.edit` / `products.edit`); «Создать готовые (N)», «Вставить из Telegram». Вкладка **Темы**: группы/темы (режим, склад, флаги — `telegram.settings`) |
| `/supplier-prices` | SupplierPrices.jsx | products.view; документы прайса поставщика (дата, поставщик, цены); edit — `products.edit` |
| `/product-categories` | ProductCategories.jsx | products.view |
| `/units` | Units.jsx | products.view |
| `/counterparties` | Counterparties.jsx | counterparties.view; поиск по названию/ИНН/телефону; шапка+поиск **sticky** (`.cp-page-sticky`, `top:0`) — padding сверху на шапке, у `.main-content:has(.cp-page)` `padding-top:0` (без negative margin); «Упоминания»; удаление только при 0 упоминаний; у поставщиков — фирмы; у «Клиент» — каналы оплаты; **«Присоединить к…»** / в фирме **«Перенести к…»** (`MergeCounterpartyModal`, `counterparties.edit`) |
| `/statement-requisites` | StatementRequisites.jsx | counterparties.view; меню «Справочники → Реквизиты из выписки». Кнопка **«+ Создать»** → модалка: вставка текста Client Bank (одна операция или несколько лет; `|`/Tab или свободный текст) или Excel; без лимита по числу строк; уникальные ИНН/р/с/договоры без сумм; «В справочник» — `statementRequisites.js` / `parseAccReferenceReportText` |
| `/prihod`, `/rashod`, `/return-*`, `/transfer` | Documents.jsx | documents.*; фильтры: **поиск** (поле первым; debounce 300 мс → `q`; Esc очищает; в списке подсветка номера/контрагента и чипы совпавших товаров `docs-search-matches`; пусто → «Ничего не найдено по «…»»), дата С/По, контрагент/поставщик (`CounterpartySearchSelect` — ввод с поиском по раскладке/транслиту вместо `<select>`), статус; иконка **История** (как и в разделке, продаже блюд, инвентаризации, НС, прайсах) → `DocumentHistoryModal`: кто, когда, было → стало; `?open={id}` открывает документ; приход — вкладки **Товары** / **Доп. расходы** в том же окне (в себестоимость / в расходы; шапка и итоги всегда видны); кнопка **«Файл прихода»** в шапке модалки (фото/PDF; счётчик вложений); превью только если файл уже есть; из Telegram — бейдж; в строке **Цена** стрелка ▲/▼ (дороже/дешевле vs последний приход; если цена как в последнем — vs предыдущий); в списке товара та же стрелка; **приход с ИИ** (`ai_recognized`) — жёлтый фон строки, бейджи «ИИ» / «Неподтв. N», баннер в карточке; перемещение — по умолчанию **между отделами**; у сотрудника с `department_id`: **Откуда** зафиксирован (свой отдел), **Куда** — выпадающий список складов филиала; компактная шапка в 1 ряд (номер в заголовке); модалка `.modal-doc` на весь экран (desktop/планшет); **телефон:** товары как маркетплейс; **в перемещении цена/сумма/Итого скрыты**; «Провести» снизу |
| `/documents` | Documents.jsx | documents.view; в меню «Отчёты → Журнал документов»; те же фильтры + тип документа; на телефоне — карточки как у typed-страниц |
| `/razdelka` | Razdelka.jsx | documents.razdelka |
| `/inventory` | Inventory.jsx | documents.inventory; `?open={id}` открывает документ; кнопка «Пересчёт месяца»; ввод факта ставит строке `counted`; на вкладке Документ сверху **Покрытие** радиокнопками (○ Частичная / ○ Полная), затем отдел квадратными кубиками с **галочкой** у выбранного; полная — статья списания + «В расход» / сотрудник / отдел кубиками; remainder связан с родителем; добавление строки берёт живой `book_qty`/`avg` отдела; колонки **Ед.** и **Нетто** как в приходе (факт — шт, на склад `net × qty` если нетто > 0); при «Сумма» — колонки **Себест.** (бирюза) и **Сумма** (синий); излишек без avg — поле ввода себестоимости; **«+»** у выбора товара — `ProductCreateModal` как в приходе (`products.edit`); без вариантов сразу в документ, несколько вариантов — выбрать в списке; в строках **№** и **товар — вариант**; «Новый» / выбор отдела открывает существующий черновик; повторный create пишет в него и **не затирает** уже посчитанные строки; **Заполнить по учёту** не чистит введённый факт/нетто и ручные позиции; черновик **Сохранить** пишет факт/нетто/учёт/вариант как введены и сразу подтягивает сохранённые строки с сервера (окно не закрывается); черновик в `sessionStorage` — после обновления страницы окно восстанавливается; **Сохранить и провести**; проведение переснимает учёт; **карандаш** в списке (как НС): черновик открыть, проведённый — снять проведение → снова черновик; глаз — просмотр; список — **сумма остатков** (складской факт × складская средняя + списание непересчитанного у полной) и **Итого** под таблицей; в карточке полной — список **непересчитанных** позиций (клик по «Списание»); **телефон:** ☰ + заголовок + филиал + «Новый» в topbar; список карточек (№/статус/дата·отдел/сумма); **2 вкладки** документа; desktop — **на весь экран**, кнопки Сохранить/Провести в шапке (телефон — снизу); portal Modal |
| `/inventory/month` | InventoryMonth.jsx (+ `InventoryMonth.css`) | documents.inventory; вкладка «Производство → Пересчёт месяца» (у «Инвентаризация» `end: true`), кнопка на `/inventory`. Дата в `?date=`; «Начать пересчёт (N)» — черновики по всем отделам; KPI (отделы, посчитано строк, недостача/излишек/итог); карточки отделов: прогресс, суммы, прошлый пересчёт, **Считать** (`?doc=` — лист ввода), **Бланк** (печать), **Документ** (`/inventory?open=`); вкладка «Сводка по товарам» (фильтр отдела, поиск, «Только расхождения», прошлый пересчёт); **Excel**; «Провести все (N)» с подтверждением и списком непроведённых. Дизайн страницы — белые скруглённые карточки, синие акценты, сегменты-вкладки, плашки статусов; свои токены `--im-*` и классы `im-btn` / `im-input` (на телефоне подстраиваются под `--ones-*` и `!important`-стили полей mobile shell). **Лист ввода** (телефон): поиск, чипы «Не посчитано / Все / Расхождения» (тронутая строка не прячется сразу после автосохранения), крупное поле факта (шт при нетто), «= учёт», ✓ сохранено, «+ Нашёл товар…» (`ProductSelect`), внизу недостача/излишек |
| `/calculations` | Calculations.jsx | calculations.view; кнопки **Шаблон Excel** / **Импорт Excel** (`calculations.edit`) → окно итога (создано, ждут выбора, пропущено с причиной); в списке бейдж «Не сопоставлено: N»; в карточке жёлтый блок несопоставленных строк из Excel с выбором товара; на телефоне окно скроллится целиком, таблицы во всю ширину |
| `/dish-sales` | DishSales.jsx | documents.dish_sale |
| `/cashier` | Cashier.jsx | cashier.*; рабочий стол: слева ввод (переключатель Приход/Расход, крупная сумма, чипы статей, недавние контрагенты), справа журнал смены всегда на экране; поиск и фильтр Все/Приход/Расход; «Повторить последнюю»; KPI «В кассе»; кнопка **Зарплата** (`CashierSalaryModal`) — ведомость по отделам филиала (стиль листа Mahalla: OYLIK / KIRISH—CHIQISH / IMZO), начисление/выплата, долг копится; журнал без банковских операций (`bank_account_id`); строки с `ai_recognized` — **жёлтый фон** + бейдж «ИИ» (импорт с фото листа); **телефон:** чипы статей (не select), карточки операций; в режиме кассира — баннер PWA/push (`PhoneAppSetupBanner`) |
| `/payments` | Payments.jsx | payments.view; справочник счетов («Основной»; в окне счёта — «Удалить», если нет операций/НС); список по датам (шапка колонок fixed pin при скролле); под поставщиком — фирма, под клиентом — канал (Payme/Click/Терминал/Инкассо); выбор столбцов; импорт AccReferenceReport |
| `/cash-articles` | CashArticles.jsx | cash_articles.view |
| `/reports/*` | Reports.jsx | reports.view; `/reports/movement` — **Движение товаров** (С/По, отдел или все отделы, «Свод по филиалу», категория, поиск, «Только с перемещениями»; колонки: остаток на начало → Приход по видам + Итого → Расход по видам + Итого → остаток на конец; пустые виды скрыты; Excel (CSV); клик по строке → документы с нарастающим остатком → `DocumentPreviewModal`); `/reports/debts/debtors|creditors|staff|branches` — задолженности (вкладка **Филиалы** — расчёты между филиалами, admin записывает оплату) (колонка «Выдано» / «Возврат денег»; вкладка **Сотрудники** — долги по инвентаризации с раскрытием по списаниям); `/reports/supplier-debts` — долги поставщикам (галочка **«По фирмам»** (`localStorage` `supplier_debt_by_firm_v1`): под поставщиком раскрывающиеся строки фирм с ИНН и «Без фирмы», клик по поставщику сворачивает, «Свернуть/Раскрыть все»; JPEG/PDF выгружают раскрытые фирмы; мультивыбор + **шаблоны** набора в `localStorage` `supplier_debt_templates_v1` по филиалу; колонка **Корр. сальдо** — НС в периоде); `/reports/cash-articles` — по статьям (изоляция филиала); акт сверки — поиск контрагента, фильтр «Фирма», «✓ Отметить сверку»; поставщик и период в `sessionStorage` `recon-act:{branchId}` (обновление страницы оставляет тот же срез; **Сбросить** очищает поставщика и даты); суммы подтягиваются сами (`useAutoRefresh`, 15 с и при возврате на вкладку) (последняя сверка в шапке, зелёные строки отметок в таблице), клик по документу → модалка просмотра без редактирования (`components/DocumentPreviewModal.jsx`) |
| `/opening-balance` | OpeningBalance.jsx | opening_balance.view; блок **Закрытие периода** (admin: дата + «Закрыть по дату» / «Снять»); список — колонка **Название** («Сальдо товаров», «Клиенты нам должны», «Долг поставщикам»…), иконки Редактировать/Открыть/Удалить (`ActionIcons`); создание и правка однотипного документа — **одно и то же окно** (поиск контрагента по имени и ИНН, галочка «Долг на сегодня» у админа); глаз — то же окно только просмотр; смешанные старые НС — полная страница; `?open={id}` открывает то же окно |
| `/myshop` | MyShop.jsx | myshop.view |
| `/myshop/constructor` | MyShopConstructor.jsx | myshop.edit |
| `/shop-orders` | ShopOrders.jsx | shop_orders.view |
| `/telegram` | Telegram.jsx | telegram.view; вкладки Бот / **Искусственный интеллект** (OpenRouter API-ключ, модель, «Обновить» список) / История — `telegram.settings` |
| `/e/:token` | EmployeeLogin.jsx | публично; единая ссылка: с логином → работа, без логина → кабинет |
| `/s/:token` | EmployeeLogin.jsx | alias `/e/:token` |
| `/me` | EmployeeCabinet.jsx | любой залогиненный; кабинет внутри системы |
| `/employees` | Employees.jsx | users.view; вкладки **Вход в систему** и **Зарплата / Face ID**; одна ссылка `/e/…`; колонка «Доступ» (вход / только кабинет); `users.edit` — Excel + CRUD; выбор ФИО из зарплаты пишет `payroll_employee_id` |
| `/roles` | Roles.jsx | admin |
| `/branches` | Branches.jsx | admin |
| `/departments` | Departments.jsx | admin; удаление отдела запрещено при документах, ненулевых остатках, привязанных сотрудниках, строках НС, долгах инвентаризации, заявках MyShop |
| `/tracking` | StaffTracking.jsx | admin: трекинг снабженцев с картой маршрута |
| `/security` | SecurityAdmin.jsx | admin: сеансы, трекинг, push (`AdminPushTab.jsx`), блокировки |
| `/audit-log` | AuditLog.jsx | admin |
| `/warehouse/orders` | ShopOrdersMobile.jsx | shop_orders (mobile); табы Приход / Перемещение при правах; баннер PWA/push; единый мобильный дизайн (`.mobile-appbar`) |
| `/warehouse/prihod` | PrihodMobile.jsx | documents.prihod / documents.view (mobile приход); у цены ▲/▼ как в десктопном приходе; баннер PWA/push; единый мобильный дизайн |
| `/warehouse/transfer` | TransferMobile.jsx | documents.transfer + `user.department_id`; входящие/исходящие; отправка с проведением; баннер PWA/push; единый мобильный дизайн |

---

## 12. Мобильное приложение (Снабжение)

- **Capacitor app id:** `com.tandoor.snab`
- **Название:** Mahalla Снабжение
- **Текущая версия APK:** `1.0.7` (build **8**) — `android/app-version.json`, `android/app/build.gradle`
- **Скачивание APK:** [GitHub Releases](https://github.com/Davron5345/Tandoor/releases/latest/download/snabzenie.apk) (основной источник; файл >100 MB не хранится в git)
- **Зеркало на сайте:** `GET /downloads/snabzenie.apk` → редирект на GitHub Releases
- **Панель скачивания:** `client/src/components/SnabAppPanel.jsx` (в MyShop / заявки)

### Remote UI (главный принцип)

- `capacitor.config.ts` + env `CAPACITOR_SERVER_URL` при сборке CI → APK грузит UI с прод-сервера
- **Обычные изменения интерфейса** деплоятся на Coolify (`https://tandoor.budavron.uz`) — **переустановка APK не нужна**. APK, собранные до 2026-11-27, указывают на выключенный Railway — нужна новая сборка
- **Новый APK нужен** только при: новых native-плагинах, Android-разрешениях, смене `versionCode`

### Native-плагины (Android)

| Плагин | Назначение |
|--------|-----------|
| `@capacitor-community/background-geolocation` | Фоновая геолокация |
| `@capacitor/push-notifications` | FCM push (стандартный запрос разрешений Android) |
| `@capacitor/local-notifications` | Локальные уведомления |
| `@capacitor/app`, `@capacitor/filesystem` | Версия APK, скачивание обновления |
| `ApkInstallerPlugin` (Java) | Установка APK из приложения |

После `npm install` обязателен `npx cap sync android` — иначе в APK не будет native-модулей («plugin is not implemented»).

### Push-уведомления

| Канал | Где | Как |
|-------|-----|-----|
| **FCM (Android APK)** | `client/src/utils/nativePush.js` | `PushNotifications.requestPermissions()` → токен → `POST /api/push/subscribe` с `{ type: 'fcm', token }` |
| **Web Push (PWA/браузер)** | `client/src/utils/pwaPush.js`, `PhoneAppSetupBanner`, `usePhoneAppSetup` | Service Worker + VAPID; баннер установки/подписки на телефонных экранах после `/e/:token` |
| **Админ-рассылка** | `AdminPushTab.jsx`, `POST /api/admin/push/send` | Всем / по филиалу / выбранным; `GET /api/admin/push/subscribers` |

При **выходе** из системы клиент снимает Web Push-подписку этого устройства (`POST /api/push/unsubscribe`), чтобы уведомления не шли вышедшему сотруднику.

Сервер (`server/push.js`): endpoint `fcm:<token>` для native; обычный Web Push endpoint для браузера. Отправка FCM — `server/fcm.js`: **HTTP v1** (`FCM_SERVICE_ACCOUNT_JSON` → JWT RS256 через `crypto` → OAuth-токен, кэш ~1 ч → `v1/projects/{id}/messages:send`); `UNREGISTERED` удаляет подписку. `FCM_SERVER_KEY` (Legacy API, отключён Google) — только запасной путь, при старте предупреждение. Динамический манифест: `server/pwaManifest.js`.

**Настройка FCM (один раз):**
1. Firebase Console → Android app `com.tandoor.snab` → `google-services.json` → `android/app/`
2. Coolify (env приложения): `FCM_SERVICE_ACCOUNT_JSON` (Project settings → Service accounts → Generate new private key; JSON целиком или base64)
3. GitHub Secret: `GOOGLE_SERVICES_JSON` (содержимое файла) для CI сборки APK

### Обновление APK в приложении

- API: `GET /api/app/snab-update` (`server/snabAppVersion.js`)
- UI: баннер «Обновить APK» только если `server.versionCode > installedBuild` (и build известен)
- Установка: `client/src/utils/nativeApkUpdate.js` + `ApkInstallerPlugin`

### Экран снабженца (`ShopOrdersMobile.jsx`)

- Маршруты: `/warehouse/orders`, `/snab` (redirect)
- Таб «Заявки | Приход | Перемещение» при правах; Перемещение → `/warehouse/transfer` (`TransferMobile.jsx`) при `documents.transfer` и назначенном отделе
- `PrihodMobile.jsx`: список/создание/проведение прихода, без оплат и Telegram
- Профиль: `SnabProfileView.jsx` — версия, push, геолокация
- Тема: `ThemeContext` + `data-theme` на `<html>`; **не дублировать цветовые CSS-переменные в `:root`** (ломает тёмную тему)
- Трекинг: `useStaffLocationPing` + `backgroundLocation.js`

### Сборка APK

- Локально: `npm run android:apk` (нужен Android SDK)
- CI: `.github/workflows/android-apk.yml` — `CAPACITOR_SERVER_URL`, TypeScript, `npx cap sync`, Gradle release
- APK публикуется в **GitHub Releases** (не коммитится в git из-за лимита 100 MB)
- Документация для людей: `docs/SNAB_ANDROID.md` (частично устарела — см. этот раздел)

---

## 13. Переменные окружения

| Переменная | Назначение |
|-----------|-----------|
| `PORT` | Порт сервера (default 3001) |
| `APP_TIMEZONE` | Часовой пояс бизнес-дат на сервере (default `Asia/Tashkent`, `server/localDate.js`) |
| `NODE_ENV` | `production` отключает demo seed |
| `DATA_DIR` | Путь к uploads и (при SQLite) `warehouse.db` (обязательно на Coolify/Docker) |
| `DATABASE_URL` | Postgres connection string → включает Postgres-режим; без неё — sql.js |
| `DB_ENGINE` | `sqlite` форсирует sql.js; `pglite` — in-process Postgres для тестов |
| `DISABLE_DEMO_SEED` | Не заполнять демо-данные (на проде с Postgres обязательно `true`) |
| `TELEGRAM_BOT_TOKEN` | Токен бота |
| `TELEGRAM_ENABLED` | `false` для отключения |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push (браузер/PWA) |
| `FCM_SERVICE_ACCOUNT_JSON` | FCM HTTP v1 для Android APK: JSON-ключ сервисного аккаунта Firebase (как есть или base64) |
| `FCM_SERVER_KEY` | Legacy FCM (отключён Google) — запасной путь, если нет `FCM_SERVICE_ACCOUNT_JSON` |
| `CAPACITOR_SERVER_URL` | URL прод-сервера при сборке APK (CI / локально) |
| `GOOGLE_SERVICES_JSON` | GitHub Actions secret → `android/app/google-services.json` при сборке |
| `SNAB_APK_URL` | Переопределить URL скачивания APK (default: GitHub Releases) |
| `APP_PUBLIC_URL` | Публичный URL сайта (для ссылок в API) |
| `CORS_ORIGIN` | Разрешённые origins (через запятую) |
| `COOKIE_SECURE` | Secure cookie flag |
| `ALLOW_DATA_RESET` | Разрешить API сброса данных |
| `VITE_API_URL` | URL API для frontend build (Vite) |

---

## 14. Тесты

| Команда | Что тестирует |
|---------|--------------|
| `npm test` | Backend на SQLite (sql.js): auth, permissions, documents, payments, dish sales, opening balance, P&L, staff location... |
| `npm run test:pg` | Те же тесты на PGlite (Postgres-совместимость адаптера/диалекта) |
| `npm run test:e2e` | Playwright: UI flows |
| `npm run lint` | ESLint server + client + e2e |

E2E: seed (`e2e/seed.mjs`, пересоздаёт `e2e/.data`) запускается в команде `webServer` **перед** сервером (`node e2e/seed-cli.mjs && node server/index.js`) — Playwright стартует `webServer` раньше `globalSetup`, поэтому `globalSetup` не используем. Товар для прихода должен иметь `product_branches` (visible) и `product_suppliers`. Локально при уже запущенном сервере на :3001 Playwright переиспользует его (`reuseExistingServer`). Браузер: `npx playwright install chromium`.

Тесты в `server/test/` используют in-memory или temp DB. При добавлении бизнес-логики — добавляй тесты в соответствующий `*.test.js`.

---

## 15. Соглашения и паттерны

### Backend
- ESM imports с `.js` расширением
- UUID v4 для ID (`uuid` пакет)
- Ошибки бизнес-логики: `throw new Error('Сообщение на русском')`
- `assert*` функции для валидации (documentAccess, productKinds)
- Пагинация: `server/pagination.js`, ответ `{ items, total, page, limit, pages }`
- **Список товаров (`getProducts`)**: фильтры/сортировка по лёгким полям → пагинация → `enrichProduct` только для страницы; `is_used` и поставщики — batch (N+1 через synckit на Postgres делал `/products` пустым из‑за таймаута)

### Frontend
- Функциональные компоненты, hooks
- **Страницы грузятся лениво:** в `App.jsx` / `main.jsx` — `lazyPage(() => import('./pages/X'))` (`utils/lazyPage.js`) внутри `<Suspense>`; статически только `Login` / `ChangePassword`. Новая страница — тоже через `lazyPage`. При ошибке загрузки чанка (после деплоя) — одна перезагрузка (не чаще раза в 30 с). Сервер: `/assets/*` — `Cache-Control: immutable` на год, `index.html` — `no-cache`, отсутствующий `/assets/*` → 404 (не index.html)
- ESLint `react-hooks/exhaustive-deps` «unnecessary dependency: branchId» — **намеренно**: `branchId` в deps перезагружает данные при смене филиала (API добавляет `branch_id` неявно). Не удалять
- Стили: `index.css` + page-specific CSS
- Черновики документов: `sessionStorage` / `localStorage`; инвентаризация — `form-draft:inventory:*` (восстанавливает окно после F5/деплоя); AppUpdateManager не перезагружает, пока открыта модалка
- Даты: `utils/date.js`, локальные ISO строки `YYYY-MM-DD`
- **Сервер: «сегодня» только через `server/localDate.js`** (`todayIso()`, `businessDateIso(date)`, `addDaysIso()`; пояс `APP_TIMEZONE`, по умолчанию Asia/Tashkent). `new Date().toISOString().slice(0, 10)` и `getDate()` сервера (UTC в Docker) не использовать — до 05:00 по Ташкенту это вчера. Используется: окно кассира 3 дня и запрет прошлых дат (`payments.js`), зарплата (`faceidPayroll.js`, `faceid.routes.js`), обнуление остатка, трекинг
- Не добавляй UI-фреймворки без явного запроса

### Git
- `data/` в `.gitignore` — БД не коммитится
- Не коммить `.env`

---

## 16. Шпаргалка: где что менять

| Задача | Файлы |
|--------|-------|
| Новый API endpoint | `server/routes/*.routes.js` + `server/services/*.js` + `client/src/api.js` |
| Бизнес-правило документа | `server/services/documents.js` (CRUD, проведение/отмена); проводка остатков `updateStock`, история, нумерация — `documentCore.js`; инвентаризация — `documentInventory.js`; разделка — `documentRazdelka.js`. `documents.js` реэкспортирует `addHistory`, `getInventoryStockSnapshot`, `getInventoryConfirmOptions`. `documentCore` ↔ `documentInventory` импортируют друг друга (взаимная рекурсия `updateStock` / `applyInventoryStock`) — на верхнем уровне этих модулей только объявления функций, без вызовов |
| UI складских документов | `client/src/pages/Documents.jsx` (окно документа); `pages/documents/docUtils.jsx` (константы, хелперы строк, `useDocsPhone`), `DocumentsList.jsx` (список: карточки на телефоне / таблица + пагинация, общие кнопки `DocRowActions`), `DocPaymentModal.jsx` |
| Пересчёт месяца | `server/services/inventoryMonth.js`, `server/routes/inventoryMonth.routes.js`, `client/src/pages/InventoryMonth.jsx` |
| Схема БД | `server/db.js` (SQLite миграции) + `server/pgSchema.js` (Postgres) |
| Новая страница UI | `client/src/pages/*.jsx` + маршрут в `App.jsx` + навигация |
| Права доступа | `server/permissions.js` + `client/src/permissions.js` |
| Отчёт | `server/services/reports.js` + `client/src/pages/reports/<Отчёт>.jsx`; `pages/Reports.jsx` — только маршруты; общие `formatQty` / `SortHeader` — `pages/reports/reportUtils.jsx` |
| Вид товара / ограничения | `server/productKinds.js` |
| Себестоимость / остатки | `server/inventoryCost.js`, `server/departments.js`, `server/documentExtraCosts.js` |
| MyShop | `server/myShop.js`, `server/publicShop.js`, `client/src/pages/MyShop*.jsx` |
| Telegram | `server/telegram.js`, `server/services/telegram.js` |
| Приходы из Telegram | `server/telegramPrihodParser.js`, `server/services/telegramPrihod.js`, `server/routes/telegramPrihod.routes.js`, `client/src/pages/TelegramPrihod.jsx` |
| ИИ / OpenRouter (фото прихода и кассы) | `server/services/openRouter.js` (`recognizePrihodPhoto`, `recognizeCashSheetPhoto`), `server/routes/ai.routes.js`, вкладка ИИ в `Telegram.jsx`; приход — `handleIncomingPhoto` в `telegramPrihod.js`; лист кассы — `cashSheetImport.js` + `node server/scripts/import-cash-sheet-day.mjs path.jpg --date=YYYY-MM-DD [--apply]` (бозор → «Прочий расход», ишчилар → «Зарплата», мелочь → хоз./прочий; `other_expense` + `ai_recognized`; без савдо/Click/Payme/Аст; дедуп `external_ref=cash_sheet:…`). Telegram-тема «Касса» — следующий этап |
| Push (FCM + Web) | `server/push.js`, `server/fcm.js`, `client/src/utils/nativePush.js`, `client/src/utils/pwaPush.js` |
| APK снабжения | `server/snabAppVersion.js`, `nativeApkUpdate.js`, `.github/workflows/android-apk.yml` |
| Тема UI | `client/src/theme.js`, `ThemeContext.jsx` — не дублировать цвета в `:root` |
| Тест | `server/test/<feature>.test.js` |

---

## 17. Деплой

- **Coolify (основной, budavron):** проект `tandoor` (`yeudig9erfaexf3qcwos0fk8`), app `tandoor-app` (`kkkfxb8t2hlzk1f9t4d2wjct`), Postgres 18 `tandoor-db`, volume `/data`, домен `https://tandoor.budavron.uz`. Сборка — `Dockerfile` (Node 20, `curl` для healthcheck). Env: `DATABASE_URL`, `DATA_DIR=/data`, `DISABLE_DEMO_SEED=true`, VAPID, `APP_PUBLIC_URL`, `COOKIE_SECURE`, `TELEGRAM_ENABLED=true` — **только runtime**. После `git push` на `main` — автодеплой. Cutover с Railway: 2026-10-21 (дамп 799 док. / 12220 строк; ИИ-касса 13 операций сохранена).
- **Railway:** выключен (Postgres Offline, app 404). Не включать обратно — бот и данные только на Coolify. В коде привязок к Railway нет (2026-11-27): `railway.toml` удалён, `RAILWAY_*` env не читаются, APK/CI/скрипты сборки смотрят на `https://tandoor.budavron.uz`, Face ID без адреса по умолчанию. ID сборки — `SOURCE_COMMIT` (Coolify) → `GITHUB_SHA` → время.
- **Бэкапы Postgres:** расписание Coolify (tandoor 01:55, хранить 14 шт./30 дней). Встроенные бэкапы приложения (`dbBackup.js`) — только для SQLite.
- Volume `/data` обязателен (uploads). Без него файлы приходов/фото теряются при редеплое.
- `npm run build && npm start` (локально / Dockerfile)
- OpenAPI docs: `/api/docs`

---

## 18. Журнал обновлений документации

| Дата | Что изменено |
|------|-------------|
| 2026-12-01 | Долги поставщикам: галочка «По фирмам» — разбивка долга поставщика по его фирмам (юрлицам) и «Без фирмы», раскрывающиеся строки, в JPEG/PDF; `by_firm=1` в `/api/reports/supplier-debts` (`attachSupplierFirmBreakdown` в `reports.js`) |
| 2026-11-30 | Калькуляции: импорт из Excel по шаблону (`calculationImport.js`), несопоставленные ингредиенты `calculation_pending_lines` с выбором товара в карточке, запрет продажи блюд/разделки до сопоставления; fix PUT калькуляции на Postgres (`active` boolean → 1/0); телефон: окно калькуляции без наложения таблиц |
| 2026-11-30 | Мобильный интерфейс без стиля 1С: белые шапки (`--ones-bar`), синий акцент `#2563eb` с белым текстом (`--ones-on-accent`), фон `#f1f5f9`, рамки `#e2e8f0`, скругления 10px вместо 2px; PWA `theme_color=#ffffff`, `background_color=#f1f5f9` (manifest, `index.html`, `theme.js`, `pwaManifest.js`) |
| 2026-11-30 | Пересчёт месяца `/inventory/month`: черновики инвентаризации по всем отделам на дату одной кнопкой, ввод факта с телефона с автосохранением (`document_items.counted`), сводка отделы × товары и выгрузка .xlsx, печатный бланк, сравнение с прошлым пересчётом, «Провести все»; `/inventory?open=`. Страница в обычном дизайне (не 1С) |
| 2026-11-30 | Расчёты между филиалами: перемещение = требование/долг по себестоимости, оплата парой кассовых операций `counter_branch_id` (вне P&L), вкладка «Задолженности → Филиалы», в чистой позиции НС. Разделка: себестоимость выхода из фактического списания при проведении, распределение по стоимости продаж, без розничной цены |
| 2026-11-30 | Старое поле «Сальдо» контрагента только читается (сервер отклоняет правку); перенос ненулевых значений в проведённый НС (`/api/opening-balance/legacy-counterparty/transfer`, баннер на `/opening-balance`) |
| 2026-11-30 | Даты «сегодня» на сервере по Asia/Tashkent (`localDate.js`, env `APP_TIMEZONE`) вместо UTC; удаление кассовой выплаты зарплаты возвращает долг и удаляет запись ведомости, сумму/тип такой выплаты менять нельзя |
| 2026-11-30 | P&L: зарплата по начислению ведомости, выплаты из ведомости не расход; ручная «Зарплата» в кассе — расход; долг по зарплате в сводке НС |
| 2026-11-30 | Обнуление остатка из «Остатков» больше не молча: создаётся проведённая инвентаризация «факт 0» (недостача в P&L, движение, журнал, закрытие периода), причина в комментарии |
| 2026-11-30 | P&L: основа выручки «по документам» / «по деньгам» (касса «Выручка» + эквайринг без Инкассо + расход в долг), блок «Выручка по источникам»; касса «Выручка» больше не прочий доход; в режиме денег розничный «Клиент» скрыт из дебиторки |
| 2026-11-30 | Корректировка долга: выбор даты сверки, галочка «Разницу в P&L» (статья «Корректировка расчётов с поставщиками»); закрытие периода `period_lock` — запрет проводить/править/удалять документы и оплаты до даты (всем ролям) |
| 2026-11-30 | Сводка НС: касса без банковских операций и от даты НС кассы, банк = НС + движения по счетам; «В кассе» у кассира без банка; дебиторка/кредиторка без переплат и авансов (показаны отдельно) |
| 2026-11-30 | Инвентаризация: выплаты «Возврат долга» не теряются при снятии проведения — обычной роли запрещено (снятие/правка/удаление), у админа переносятся на новое списание (`relinkRemainderPayments`); удаление чистит все старые списания |
| 2026-11-27 | Отвязка от Railway: APK/CI/`build-android.*`/`nativeApp.js` → `tandoor.budavron.uz`; удалён `railway.toml`; не читаются `RAILWAY_*`; Face ID без адреса по умолчанию (старый railway-адрес = пусто); E2E-заголовок прихода «Новый приход №N» |
| 2026-11-27 | npm audit: multer 2.5, express 4.22.3 (qs/body-parser/proxy-addr), @capacitor/* 7.6.11 (нужен новый APK), react-router-dom 7.18.7, vite 6.4.6 + `audit fix` транзитивных. Остались: `xlsx` (нет фикса в npm — ставить с CDN SheetJS) и цепочка `request` у `node-telegram-bot-api` 0.66 (фикс только в 2.x) |
| 2026-11-09 | НС: выбран контрагент без суммы → 0 (долга нет); пустые строки без контрагента не сохраняются |
| 2026-11-09 | НС: карандаш/глаз/`?open=` открывают то же окно, что «Создать» (поиск, долг на сегодня) |
| 2026-11-09 | НС: админ ставит долг поставщика на сегодня (`balance_mode=set`); акт сверки и движение долга учитывают дату НС |
| 2026-11-09 | `CounterpartySearchSelect`: поиск по ИНН (карточка и фирмы); в НС «Долг поставщикам» / «Клиенты нам должны» вместо `<select>` |
| 2026-11-04 | НС: названия документов — «Сальдо товаров», «Клиенты нам должны», «Долг поставщикам», «Сальдо кассы/банка» |
| 2026-11-04 | НС: в списке документов колонка «Название» (`title` из типов строк stock/cash/bank/debtor/creditor) |
| 2026-11-03 | Контрагенты: sticky без negative margin — `padding-top` на шапке, `.main-content:has(.cp-page){padding-top:0}` |
| 2026-11-03 | Контрагенты: sticky-шапка упирается в верх скролла (компенсация padding `.main-content`) |
| 2026-11-03 | Объединение контрагентов: `merge-into` / `firms/:id/move`, «Присоединить к…» / «Перенести к…», склейка ИНН |
| 2026-11-03 | Контрагенты: липкая шапка с поиском/фильтром (`.cp-page-sticky`) при прокрутке списка |
| 2026-11-03 | AccReferenceReport: колонки Дата/Счёт/Наименование/…/ИНН, ИНН из колонки и хвоста названия, шаблон `AccReferenceReport-template.xlsx` |
| 2026-11-03 | Реквизиты из выписки: «+ Создать» → модалка вставки; без лимита 1 строка / годы; Excel до 64 МБ |
| 2026-11-03 | Реквизиты из выписки: вставка текста Client Bank (`parse-text` + textarea), Excel AccReferenceReport, уникальные ИНН/р/с/договоры без сумм |
| 2026-11-03 | Реквизиты из выписки: `/statement-requisites`, parse/apply API, уникальные ИНН/р/с/договоры без сумм |
| 2026-06-24 | Создана начальная версия документации |
| 2026-06-24 | Трекинг: API `/admin/staff-locations/history`, карта маршрута в SecurityAdmin, убран бейдж в APK |
| 2026-06-24 | Fix: lazy-load Leaflet на `/security`, вкладка переименована в «Трекинг снабженцев» |
| 2026-06-24 | Fix белого экрана: guard reload loop AppUpdateManager, fallback CSS, `/tracking` страница |
| 2026-06-24 | APK auto-update: `capacitor.config.ts` + remote server, `/api/app/snab-update`, in-app APK installer |
| 2026-06-24 | Admin push: `/api/admin/push/send`, вкладка в SecurityAdmin, push в native APK |
| 2026-06-24 | Снабжение: экран «Мой профиль», проверка версии APK, build 6 |
| 2026-06-26 | CI APK: TypeScript для `capacitor.config.ts`; APK на GitHub Releases (>100 MB) |
| 2026-06-26 | Push: FCM native (`@capacitor/push-notifications`), `FCM_SERVER_KEY`, выбор получателей в админке |
| 2026-06-26 | Fix: тёмная тема (`:root` не должен перекрывать `data-theme`), push после перезагрузки WebView |
| 2026-06-26 | APK build 8 (1.0.7): push-плагин в `capacitor.build.gradle`, fix чёрного экрана (import React) |
| 2026-06-26 | `/downloads/snabzenie.apk` → редирект GitHub; `SnabAppPanel` — основная ссылка на Releases |
| 2026-07-01 | Добавлен `BUG_REPORT.md`: 25 найденных проблем (3 критических, 8 высоких, 9 средних, 5 низких) |
| 2026-07-01 | Исправлено 19 проблем из BUG_REPORT: CORS, cross-branch user, product archive, return qty cap, zero-cost restock, transfer reversal stock+cost, confirm transaction, cashier date filter, payment number, rate-limit, validation, CSRF, GPS perm, counterparty delete guard, HTTP codes, DB indexes, payments pagination |
| 2026-07-17 | Postgres: адаптер `pg`/`synckit`, схема `pgSchema.js`, импорт `db:migrate-pg`, cutover docs, healthcheck DATABASE_URL, sql.js fallback без URL |
| 2026-07-17 | Cutover prod: migrate-pg устойчивее к orphan FK; docs про `[OK~]` settings; Railway Postgres + `DATABASE_URL` на Tandoor |
| 2026-07-17 | Fix `/products` пустой на Postgres: `getProducts` пагинирует до enrich, batch `is_used`/suppliers |
| 2026-07-17 | Mobile prihod MVP: `/warehouse/prihod` (`PrihodMobile.jsx`), таб Заявки\|Приход в снабжении |
| 2026-07-20 | Документы: фильтры даты (`date_from`/`date_to`) и контрагента (`counterparty_id`) в списке Приход/Расход/журнал |
| 2026-07-20 | Начальное сальдо: модалка создания (`modal-ob-create`) увеличена до 1440px / 96vh для табличных типов |
| 2026-07-20 | Отчёт «Долги поставщикам»: `/reports/supplier-debts`, API `/api/reports/supplier-debts` (долг на начало / приход / оплата / долг на конец) |
| 2026-07-20 | Экспорт «Долги поставщикам»: кнопки JPEG и PDF (`client/src/utils/supplierDebtExport.js`) |
| 2026-07-21 | Приход: кнопки `+` открывают штатные окна «Новый контрагент» / «Новый товар» (`CounterpartyCreateModal`, `ProductCreateModal`) и сразу выбирают созданную запись |
| 2026-07-22 | Документы: в таблице позиций колонка «Ед.» показывает единицу измерения выбранного товара |
| 2026-07-22 | Приход: карандаш в выпадающем списке `ProductSelect` (`onEditProduct`) открывает карточку товара (вкладка «Варианты») |
| 2026-07-22 | Приход: поле «Нетто» в строке (`Documents.jsx`, `PrihodMobile.jsx`); склад = нетто×кол-во, себестоимость = сумма/склад |
| 2026-07-22 | Приход: компактная шапка в один ряд (Дата / Номер / Отдел / Поставщик / Договор); `+` у договора создаёт договор поставщику |
| 2026-07-22 | Приход: договор не автовыбирается при наличии созданных договоров (пустое поле); без договоров — «Основной договор» |
| 2026-07-22 | Список документов: при фильтре контрагент + дата показывается сумма (`amount_sum` в `/api/documents`) |
| 2026-07-22 | Договоры: `is_used` в API; урна только у неиспользованных (`ContractSelect` в приходе, справочник контрагентов) |
| 2026-07-22 | Документы: `document_items.sort_order` — порядок позиций как при вводе, при открытии не переставляется |
| 2026-07-22 | Акт сверки: фильтр «Договор» для поставщика (документы договора + оплаты по ним) |
| 2026-07-27 | Банк: импорт выписки Ipak Yuli AccReferenceReport; ИНН контрагента; договоры у клиента «КЛИЕНТ» (Click/Payme/Терминал); `payments.external_ref` / `contract_id` |
| 2026-07-27 | Импорт выписки: новые фирмы по ИНН/названию создаются при сохранении; крупная фиксированная модалка |
| 2026-07-27 | Фирмы поставщика: `counterparty_firms`, `firm_id` в payments/documents; CRUD в справочнике; акт сверки по фирме; миграция ИНН → фирма |
| 2026-07-27 | UI фирм: компактная карточка поставщика + вложенное окно `CounterpartyFirmsModal` |
| 2026-07-27 | Фирмы: поля bank_account/mfo; в списке только название+ИНН; полное редактирование во вложенном окне |
| 2026-07-27 | Импорт выписки: сверка ИНН+название+р/с; новый ИНН → новая фирма; тот же ИНН/название, другой р/с → новый счёт |
| 2026-07-27 | Договоры: поля title/direction/amount/end_date; «+» у договора в окне фирмы |
| 2026-07-27 | Договоры: редактирование (PUT); сумма `1 000` + прописью под полем (`amountInWords`) |
| 2026-07-27 | Карточка контрагента: компактная без скролла; договоры во вложенном окне |
| 2026-07-27 | Договоры привязаны к фирме (`firm_id`); иконка договоров между edit и delete в списке фирм |
| 2026-07-27 | В окне «Редактировать фирму» — список договоров + создать/редактировать |
| 2026-07-27 | Банк: день = документ «Выписка»; внутри операции; превью импорта по датам |
| 2026-07-27 | Банк: колонки дебет/кредит (обороты), сальдо нач./кон. от НС банка; `GET /api/payments/bank-opening` |
| 2026-07-27 | Банк: удаление выписки за дату; повторный импорт той же даты — diff и замена без дублей |
| 2026-07-27 | Банк: справочник `bank_accounts`; сальдо/выписки по р/с; НС bank с `bank_account_id`; импорт матчит р/с из файла |
| 2026-07-27 | Банк: дефолтный счёт «Основной»; кнопка «Столбцы» для скрытия колонок списка дней |
| 2026-07-27 | Банк: меню «Столбцы» через portal (не обрезается карточкой) + отступ кнопки |
| 2026-07-27 | Импорт выписки: комиссии/РКО → статья «Услуга банка»; без ложного контрагента |
| 2026-07-27 | Банк: в операциях дня под контрагентом показывается название фирмы |
| 2026-07-27 | Импорт выписки: лимит JSON 20mb + урезанный payload (месяц без «request entity too large») |
| 2026-07-27 | Банк: инкассо как канал клиента; под «Клиент» показывается Payme/Click/Терминал/Инкассо |
| 2026-07-27 | Импорт выписки: ИНН контрагента строго из названия, не из назначения платежа |
| 2026-07-27 | Справочник контрагентов: счётчик упоминаний (документы + выписки/оплаты) |
| 2026-07-27 | Клиент «Клиент»: каналы Click/Payme/Терминал/Инкассо/Humo/Uzcard/Uzum как фирмы + автосид |
| 2026-07-27 | Контрагенты: удаление только если упоминаний 0 (UI + API) |
| 2026-07-27 | Отчёт «По статьям»: `/reports/cash-articles`; платежи/P&L other_* — фильтр филиала + JOIN `ca.branch_id`; тест изоляции |
| 2026-07-27 | Изоляция филиалов: запрет чужого `branch_id`/`from_branch_id` в документах; НС bank/CP; deleteUser; assert без admin-bypass; legacy NULL→main в долгах |
| 2026-07-27 | Перемещение: mutate только отправитель; разделка — calc своего филиала; MyShop notify не пишет глобальный chat |
| 2026-07-27 | `formatMoney`: всегда два знака (`87 493 524,00 сум`) — банк, выписки, НС |
| 2026-07-27 | Ввод суммы: можно `,` / `.` (до 2 знаков), `formatPriceInput` / `parsePriceInput` |
| 2026-07-27 | НС: кнопка «Редактировать»; отмена проведения → снова черновик (не «отменён навсегда») |
| 2026-07-27 | CI: `npm test` — glob `server/test/*.test.js` (без `**`, иначе Actions не находит тесты) |
| 2026-07-27 | CI: eslint `--max-warnings 100` (старые warnings блокировали pipeline после починки test glob) |
| 2026-07-27 | НС: в списке документов текстовые кнопки заменены на иконки (`IconEdit` / `IconEye` / `IconTrash`) |
| 2026-07-27 | Сайдбар: компактный футер — филиал с иконкой без label; Telegram статусом-иконкой в строке профиля |
| 2026-07-27 | Сайдбар: блок филиала/профиля перенесён вверх (`sidebar-account`), снизу убран |
| 2026-07-27 | Сайдбар: иконки филиала/Telegram/выхода в синем mark как у логотипа |
| 2026-07-27 | Сайдбар: филиал/профиль скрыты под шапкой, открываются стрелкой вниз |
| 2026-07-28 | Банк: sticky шапка списка дней при скролле (`.bank-days-wrap` + `thead th`) |
| 2026-07-28 | Банк: при скролле фильтры уезжают; sticky «Банк» + thead под ней (`bank-page-header`) |
| 2026-07-28 | Банк: шапка колонок выписки — fixed pin (`.bank-days-head-pin`), как у остатков |
| 2026-07-28 | Банк: при закреплении шапки — мягкая зелёная вспышка (`bank-days-head-pin-flash`) |
| 2026-07-28 | Банк: pin шапки синхронно сжимается/расширяется при toggle сайдбара |
| 2026-07-28 | Банк: pin не перекрывает список при сворачивании сайдбара (DOM-sync, z-index 45) |
| 2026-07-28 | Сайдбар: collapsed flyout «Отчёты» — max-height + scroll, позиция по реальной высоте |
| 2026-07-28 | Сайдбар: flyout открывается вверх, если снизу не хватает места |
| 2026-07-29 | Отчёт «Долги поставщикам»: мультивыбор поставщиков (`supplier_ids`, `ReportSupplierMultiSelect`) |
| 2026-07-30 | Номенклатура: клик по названию → модалка приходов (`product_id` в `/api/documents`); `/prihod?open=` открывает документ |
| 2026-07-30 | Модалка приходов: строка открывает документ в новой вкладке (модалка остаётся) |
| 2026-07-30 | Модалка приходов: клик по варианту фильтрует по `variant_id` |
| 2026-07-30 | Прайсы поставщиков: документы `supplier_price` (дата+поставщик+цены); prefill в приходе; автозапись при проведении прихода; `/supplier-prices` |
| 2026-07-30 | Контрагенты: поиск по названию/ИНН/телефону; в прайсе — `CounterpartySearchSelect` |
| 2026-08-04 | Долги поставщикам: шаблоны набора поставщиков (сохранить/обновить/удалить/применить; последний шаблон восстанавливается) |
| 2026-08-20 | Перемещение: колонка «Нетто»; под кол-вом (шт) и нетто — остаток склада-источника; проведение списывает `net × qty` |
| 2026-08-20 | Перемещение: шапка в один ряд (Дата / Тип / Откуда / Куда; между отделами + Филиал) |
| 2026-08-20 | Сайдбар: звезда у подразделов (жёлтая = избранное); блок «Избранное»; `warehouse-nav-favorites_v1` |
| 2026-08-20 | Документы: сумма строки редактируется; цена = сумма/кол-во, сумма = цена×кол-во (`Documents.jsx`, `PrihodMobile.jsx`) |
| 2026-08-20 | Цена/сумма в строке: запятая и точка (`0,00`) не сбрасываются при вводе |
| 2026-08-20 | Сумма строки сохраняется (`document_items.amount`); цена = сумма/кол-во, если сумма задана |
| 2026-08-27 | Приход: доп. расходы (`document_extra_costs`); «в себестоимость» раскидывается по кг/л на склад, «в расходы» только в документе; долг поставщику без дороги |
| 2026-08-27 | Приход: доп. расходы во вкладке того же окна документа (Товары / Доп. расходы); шапка и итоги остаются снизу |
| 2026-08-27 | Сайдбар: избранное в шапке — сетка 2×2 (звезда / профиль / свернуть / тема), выпадающий список страниц |
| 2026-08-27 | Сайдбар: пункт «Избранное» убран из списка меню; список только из звезды в шапке |
| 2026-08-27 | Инвентаризация: документ `inventory` по отделу; `book_qty`; проведение двигает склад по avg_cost; P&L недостача/излишек без кассы; `/inventory` |
| 2026-08-27 | Инвентаризация: мобильная и планшетная вёрстка (карточки на телефоне, компактная таблица на планшете) |
| 2026-08-27 | Телефон: сайдбар выезжает поверх контента (меню + затемнение), не занимает половину экрана |
| 2026-08-27 | Инвентаризация на телефоне: даты столбиком, «Новый» на всю ширину, без горизонтального скролла |
| 2026-08-27 | Телефон: экран как приложение (фиксированный viewport), инвентаризация — чипы статуса + FAB |
| 2026-08-27 | Карточка инвентаризации на телефоне: шапка / скролл / кнопки снизу (без пустоты и наложения) |
| 2026-08-27 | Карточка инвентаризации: заголовок не растягивается (`flex: none`), поля сразу под шапкой, таблица без `min-height` на телефоне |
| 2026-08-28 | Телефон: `app-phone-lock` + `min-height: 0` (не `100dvh`), без `background-attachment: fixed`, `overscroll-behavior: none` — страница не плавает в Safari |
| 2026-08-28 | Операционка phone/tablet минимум: документы/банк/касса/номенклатура/контрагенты — фильтры, table-wrap, fullscreen-модалки с футером, скрытие лишних колонок |
| 2026-08-28 | Телефон: жёсткий shell — страница не скроллится вбок (`overflow-x: hidden` + block horizontal pan); таблицы только внутри `.table-wrap` |
| 2026-08-28 | Инвентаризация телефон: `inventory-phone-lock`, `--app-vvh` от visualViewport, absolute shell, один скролл + prevent rubber-band на краях списка/модалки |
| 2026-08-28 | Инвентаризация: убран vv-offset/absolute (обрезало «Дата»), симметричные отступы, дата+номер в ряд, крупные кнопки/FAB выше Safari |
| 2026-08-28 | Инвентаризация app-like: `Modal`/`FAB` через `createPortal(body)`, full-bleed список без «карточки» тулбара, sheet = поля + scroll строк + футер; FAB выше Safari toolbar |
| 2026-08-28 | Инвентаризация sheet: дата\|номер без клипа iOS; таблица не в DOM на телефоне (не съедала высоту); компактный футер в 1 ряд, список `flex:1` |
| 2026-08-28 | Инвентаризация: компактная рабочая область (поля 34px, комментарий скрыт), поиск по списку, «Заполнить\|фильтр» в ряд, компактные карточки товаров |
| 2026-08-28 | Инвентаризация: поиск строк через `textMatchesSearch` (раскладка/транслит как в ProductSelect прихода) |
| 2026-08-28 | Инвентаризация: 2 вкладки — «Документ» (дата + кубики отделов) и «Товары» (заполнить/добавить/список); кнопка «Далее» |
| 2026-08-28 | Инвентаризация: единые боковые отступы 16px, компактные кубики отделов 48px, дата/№ выровнены |
| 2026-08-28 | Инвентаризация телефон: «Инвентаризация» + филиал в одной строке с кнопкой меню (portal в `.main-topbar`) |
| 2026-08-28 | Инвентаризация: «Новый» в topbar вместо FAB; карточки списка — дата·отдел + сумма в одну строку |
| 2026-08-28 | Инвентаризация: список грузит только документы/отделы; номенклатура `limit:5000` — лениво при открытии карточки |
| 2026-08-28 | Инвентаризация sheet: отступ вкладок от заголовка; переключатель «Сумма/Только кол-во» (`inventory_show_amount_v1`) + ед. изм. |
| 2026-08-28 | Сайдбар: только родители; подразделы — вкладки `.section-tabs` под topbar; избранное на вкладках; без accordion/flyout |
| 2026-08-28 | Вкладки разделов: sticky `.section-tabs-bar` при скролле (фон + full-bleed под padding main) |
| 2026-08-28 | Вкладки разделов: вне скролла — `.main` flex-shell, скролл только `.main-content` (список не залезает на вкладки) |
| 2026-08-28 | Сайдбар: убран логотип «Склад»; в шапке ряд кнопок профиль / свернуть / тема / избранное |
| 2026-08-28 | Вкладки разделов: выровнены по высоте с шапкой сайдбара (без верхнего padding у `.main`) |
| 2026-08-29 | `users.department_id`; dept-scoped `peremeshchenie`; mobile `/warehouse/transfer` (входящие/исходящие, отправка с проведением) |
| 2026-09-01 | Инвентаризация: живой учёт при добавлении строки; проведение переснимает `book_qty` (остаток = факт); один черновик на отдел |
| 2026-09-01 | Модалка инвентаризации: скролл только списка товаров; фон `.main-content` и оверлей не едут |
| 2026-09-01 | Себест. склада vs цена справочника; отмена после более поздних движений запрещена; излишек при avg 0 — последний приход или ввод цены; `avg_cost` 4 знака |
| 2026-09-01 | Номенклатура: стрелка ▲/▼ у цен — последний приход vs предыдущий (подорожало/подешевело) |
| 2026-09-01 | Справочник: остаток до 3 знаков, цена/себест. до `0,00` |
| 2026-09-01 | Приход: стрелка ▲/▼ у цены (текущая vs последний приход; в списке товара тоже) |
| 2026-09-01 | Модалка приходов по товару: фильтр даты С/По |
| 2026-09-01 | Модалка приходов: фильтр Месяц и Год (проставляет С/По) |
| 2026-09-01 | Инвентаризация: добавление варианта не читает несуществующий `product_variants.unit` |
| 2026-09-01 | Инвентаризация: частичная vs полная; полное обнуление — remainder-документ, статья, долг сотрудник/отдел |
| 2026-09-01 | Инвентаризация: покрытие/должник/отделы — кубики с цветовой палитрой фона |
| 2026-09-01 | Инвентаризация: «+» создаёт товар (`ProductCreateModal`) и добавляет строку, как в приходе |
| 2026-09-01 | Инвентаризация: карандаш правит документ; снятие проведения → снова черновик (как НС) |
| 2026-09-01 | Инвентаризация: излишек берёт avg склада (отдел → филиал → последний приход), без блокировки в UI |
| 2026-09-01 | Инвентаризация: в списке сумма остатков (складская средняя) и общий итог под таблицей |
| 2026-09-01 | Инвентаризация: состав списания непересчитанного (`remainder_items`) в карточке |
| 2026-09-01 | Инвентаризация: в строках «товар — вариант»; черновик сохраняется как введён; «Сохранить и провести» |
| 2026-09-01 | Инвентаризация: нумерация строк в таблице и на карточках |
| 2026-09-01 | Инвентаризация: черновик окна в sessionStorage; обновление UI ждёт закрытия, не сбрасывает ввод |
| 2026-09-01 | Инвентаризация: ед. изм. и нетто как в приходе (`net × qty` на склад) |
| 2026-09-02 | Инвентаризация: после Сохранить форма берёт факт/нетто с сервера; dirty-закрытие только при несохранённых правках |
| 2026-09-02 | Инвентаризация: черновик отдела открываем и дописываем (старые строки не теряем); заполнение не затирает факт/нетто; P&L считает складской факт |
| 2026-09-02 | Инвентаризация: карточка на весь экран; Сохранить/Провести в шапке (на телефоне кнопки снизу) |
| 2026-09-02 | Инвентаризация: отделы/покрытие/должник — квадратные кубики (`aspect-ratio: 1`), не растянутые прямоугольники |
| 2026-09-02 | Инвентаризация: колонка Себест. всегда при «Сумма»; себестоимость (бирюза) и сумма (синий) выделены цветом |
| 2026-09-02 | Инвентаризация: «Покрытие» выше отделов; выбранный кубик с галочкой сверху справа |
| 2026-09-02 | Инвентаризация: покрытие — радиокнопки ○ Частичная / ○ Полная, не кубики |
| 2026-09-05 | Касса: рабочий стол (ввод слева / журнал справа), переключатель Приход/Расход, чипы на телефоне, карточки операций, поиск, повтор последней |
| 2026-09-08 | Сотрудники: уникальная ссылка входа с телефона `/e/:token` на каждого (роль любая); копирование/ротация в `/employees`; `POST /api/auth/login-link` |
| 2026-09-08 | Телефон после `/e/:token`: PWA-установка + Web Push (баннер на кассе/снабжении/приходе/перемещении); `GET /api/app/web-manifest`; subscribe для кассира и склада |
| 2026-09-08 | Баннер PWA/push: один шаг за раз, компактная карточка, на iOS push только после установки на экран; «Не сейчас» на сессию |
| 2026-09-19 | Мобильная главная: «Рабочий стол» с сеткой быстрого доступа (как в примере), Telegram CTA; desktop-дашборд без изменений |
| 2026-09-19 | Единый mobile admin: жёлтая шапка на всех экранах, заголовок страницы, нижний dock (Стол/Приход/Касса/Товары/Ещё), вкладки-чипы |
| 2026-09-19 | Mobile audit: убран лишний padding под dock (ломал скролл), FAB «Новый» в инвентаризации снова на телефоне, скролл reset при навигации |
| 2026-09-19 | Мобильный UI в стиле 1С: `--ones-*` палитра, светлый shell, dock скрыт на Главной, Telegram прижат вниз, сетка 2/3 кол., жёлтые primary |
| 2026-09-19 | Mobile: убран сайдбар/☰; «Ещё» — нижний лист; документы — карточки без side-scroll; фильтры с явными рамками 1С |
| 2026-09-19 | PWA/home screen: светлый splash (`#eceff1` / `#f5c518`), status-bar `default`, на телефоне принудительно light — убран чёрный экран |
| 2026-09-19 | Fix белый экран PWA: ThemeContext больше не импортирует Capacitor через pwaPush; высота phone-lock не схлопывается |
| 2026-09-19 | Fix React #310: `useEffect` закрытия mobile-more перенесён выше early return (hooks order) |
| 2026-09-19 | Fix React #310 до конца: удалён дубль `useEffect` после `if (loading)`; ErrorBoundary поясняет #310 |
| 2026-09-19 | Fix mobile scroll: `main-content > div` снова `overflow-y: auto` + `min-height: 0` (списки документов/стол) |
| 2026-09-19 | Телефон: окно документа (приход/перемещение…) как 1С — жёлтая шапка ←/✓, сетка полей, карточки товаров, без бокового скролла |
| 2026-09-19 | Fix шапки документа: заголовок в одну строку (не вертикально), высота 48px |
| 2026-09-19 | Телефон: дата документа `PhoneDateInput` в стиле 1С (текст «19 сент. 2026», тап → календарь) |
| 2026-09-19 | Телефон: товары документа как маркетплейс (фото/название/кол-во); поиск sheet; в перемещении без цены/суммы |
| 2026-09-19 | Перемещение: по умолчанию «Между отделами» (не между филиалами) |
| 2026-09-19 | Перемещение для сотрудника отдела: Откуда = свой отдел (без выбора), Куда = кубики складов |
| 2026-09-19 | Fix отделов в перемещении: отдельная загрузка departments, select+кубики, без обрезки шапки |
| 2026-09-19 | Fix пустого «Куда»: не дублировать `branch_id` в API (qs→массив); `attachBranch` нормализует массив; склады без фильтра active |
| 2026-09-19 | Перемещение «Куда»: выпадающий список вместо кубиков (`Documents.jsx`, `TransferMobile.jsx`) |
| 2026-09-19 | Перемещение: товары отдела с остатком (`in_stock`, без MyShop visible; inventory/stock для transfer; fallback снимок остатков) |
| 2026-09-20 | Face ID + зарплата: webhook/sync отметок, payroll_employees/ledger, кнопка «Зарплата» на кассе (начисление/частичная выплата, долг) |
| 2026-09-20 | Зарплата: нумерация строк и название филиала в списке сотрудников |
| 2026-09-20 | Зарплата: ведомость в стиле печатного листа (таблицы по отделам, OYLIK / KIRISH—CHIQISH / IMZO, SANA + филиал) |
| 2026-09-20 | Зарплата: по умолчанию только сотрудники с отметкой Face ID за дату (`present=1`) |
| 2026-09-20 | Зарплата: модалка шире (~1320px), увеличены отступы и ширины колонок ведомости |
| 2026-09-21 | Зарплата: импорт сотрудников из Excel Face ID (`POST /payroll/employees/import`, `npm run db:import-payroll`) |
| 2026-09-21 | Админка «Сотрудники»: вкладка Зарплата/Face ID + кнопка «Импорт Excel» (`POST /payroll/employees/import-xlsx`) |
| 2026-09-21 | Новый сотрудник (вход в систему): выбор ФИО из списка зарплаты филиала |
| 2026-09-21 | Редактирование сотрудника: тот же выбор ФИО из списка зарплаты |
| 2026-09-21 | Личный кабинет зарплаты `/s/:token`: долг, рейтинг явки, выплаты; копия/ротация ссылки на вкладке Зарплата |
| 2026-09-21 | Fix Railway healthcheck: unique index `view_token` только после ALTER, не в `PG_CREATE_TABLES` |
| 2026-09-21 | После `/e/:token` долг и рейтинг на `/me` (`GET /api/payroll/me`); `/s/:token` — только без логина |
| 2026-09-21 | Единая ссылка `/e/:token`: с логином — работа в системе, без логина — только рейтинг и долг |
| 2026-09-21 | Единый мобильный дизайн: снабжение/приход/перемещение, касса, кабинет и вход получили палитру `--ones-*` и общую жёлтую шапку `.mobile-appbar` (как mobile admin) |
| 2026-10-02 | Акт сверки: клик по документу → `DocumentPreviewModal` (только просмотр); `GET /api/documents/:id` отдаёт `firm_name`, права на чтение карточки выровнены со списком (`documents.view`) |
| 2026-10-02 | Акт сверки: выбор контрагента с поиском (`CounterpartySearchSelect`) вместо длинного select |
| 2026-10-02 | Просмотр документа из акта сверки: кнопка «Открыть документ ↗» — оригинал в новой вкладке (`?open={id}`) для редактирования |
| 2026-10-02 | Акт сверки: отметки сверки — таблица `reconciliation_marks`, API `/api/reports/reconciliation-marks`, «Последняя сверка» в шапке и строки «✓ Сверено на …» в таблице |
| 2026-10-02 | История документов «было → стало»: `documentSnapshot.js` + `documentHistoryDiff.js`, `GET /api/documents/:id/history` отдаёт изменения; полные снимки у прайсов и НС; `DocumentHistoryModal` во всех списках документов (приход/расход/возвраты/перемещение/журнал, разделка, продажа блюд, инвентаризация, НС, прайсы) и в просмотре из акта сверки |
| 2026-10-02 | Отчёт «Движение товаров» `/reports/movement`: `services/stockMovement.js`, `GET /api/reports/stock-movement` (+ `/details`); остаток на начало / приход и расход по видам / остаток на конец по отделам в кол-ве, CSV, детализация по документам |
| 2026-10-02 | «Движение товаров»: фикс панели фильтров — поиск обычной высоты, галочки «Свод по филиалу» / «Только с перемещениями» в строку |
| 2026-10-02 | Перемещения: отмена проверяет нетто×шт (не блокирует ложно и не создаёт остаток из воздуха); межфилиальное двигает остатки отделов по умолчанию и пишет их в документ; guard учитывает отдел по умолчанию; mobile перемещение показывает филиал |
| 2026-10-02 | Аудит связок: правка проведённого документа проходит те же проверки, что отмена (`assertConfirmedDocCanReverse`); отмена блокируется оплатами и проведёнными возвратами; откат прихода при нехватке остатка — ошибка вместо молчаливого обнуления; возврат поставщику пишет себестоимость; «Дебиторы» вычитают возврат от клиента; акт сверки на сервере `GET /api/reports/reconciliation` (сальдо на начало периода, возврат от клиента, без 403 у склада); оплата без контрагента берёт его из документа, без `article_id` не падает; удаление отдела проверяет остатки/сотрудников/НС; импорт зарплаты «все филиалы» только admin HQ; меню: «Расход», «Журнал документов»; архив/удаление товара — только admin |
| 2026-10-02 | Связки, часть 2: возврат поставщику списывает нетто×шт из прихода; отмена разделки по фактической себестоимости; НС прибавляет остаток (не SET); частичный PUT не стирает шапку; денежные возвраты (поставщик вернул / выдано клиенту) в долгах, «Долгах поставщикам», акте сверки и вне P&L; отчёт «Сотрудники» (`/api/reports/liable-debts`); банк: дебет фирме клиента → `other_expense`; понятные запреты удаления контрагента/договора/товара/филиала/сотрудника; роли для филиалов из импорта зарплаты; убраны неиспользуемые права `branches.*` и мёртвые методы `api.js`; удаление банковского счёта в UI; выход снимает push; `npm run db:repair-transfers` |
| 2026-10-12 | Приходы из Telegram: бот читает группы с темами (`telegram_topics`), сообщения зав. склада «Жалилдан: / Сон-45,8кг» разбираются (`telegramPrihodParser.js`) в `telegram_inbox`, сопоставляются с поставщиком/товаром (выученные `telegram_aliases`) и создают черновик прихода с ответом в теме; страница `/prihod-telegram` (входящие, ручной разбор, «Создать готовые», вставка истории, настройка тем); API `/api/telegram-prihod/*` |
| 2026-10-12 | Приходы из Telegram: пословное нечёткое сопоставление латиница ↔ кириллица (окончания, опечатка в 1 букву, й/ы/э/щ/ц); «Жалилдан» → «Jalil aka», «Сон» → «Mol soni»; во входящих «похоже: …» |
| 2026-10-12 | Товары: `products.keywords` (другие названия: «Сарпанжа» ← «Ковурга, Корейка»), поле в карточке, поиск по ним. Telegram-приход: дата → поставщик → сначала его товары (привязка/приходы/прайсы), потом весь справочник |
| 2026-10-12 | Telegram-приход: дата документа всегда из Telegram (дата сообщения), дата в тексте только пропускается |
| 2026-10-12 | Telegram-приход: в окне разбора «+ Новый вариант» — недостающий вариант добавляется товару (`addProductVariant`, `new_variant_name`, право `products.edit`) и запоминается |
| 2026-10-16 | OpenRouter: настройки ИИ на `/telegram` (API-ключ, модель, «Обновить» список моделей); фото в теме прихода → vision → черновик с `ai_recognized`, жёлтый фон и «Неподтв.» в списке приходов; API `/api/ai/*` |
| 2026-10-16 | Приход: вложения `document_attachments` — фото из Telegram сохраняется к документу; в карточке блок «Файл прихода» + ручная загрузка; `/uploads/documents/{id}/…` |
| 2026-10-17 | Входящие Telegram: источник Фото/Текст/Вставка + превью снимка (`media_file_name` в inbox, `/uploads/telegram-inbox/…`); при ручном создании прихода фото переносится во вложение |
| 2026-10-17 | Входящие без файла: «Прикрепить фото» (`POST /inbox/:id/media`), `media_telegram_file_id` для новых фото; если приход уже есть — копия во вложение документа |
| 2026-10-17 | Источник Telegram: иконка → `telegram_url` (`server/telegramLinks.js`, `t.me/c/{chat}/{thread?}/{msg}`); во входящих, списке/карточке прихода и превью документа |
| 2026-10-17 | Реакция 👍 на исходное сообщение Telegram, когда приход принят (`reactToSourceMessage` / `setMessageReaction`) |
| 2026-10-17 | Разбор Telegram: из окна сразу создать поставщика и товар (`CounterpartyCreateModal` / `ProductCreateModal` с префиллом имени из сообщения) |
| 2026-10-19 | Умный приход с фото: multi-supplier `groups`, price/amount, `extra_costs`; отдельный черновик на блок; улучшенный vision-промпт |
| 2026-10-19 | Приход ИИ: у «Не сопоставлено» выбор товара из всего справочника или «+» новый; сохранение не стирает оставшиеся pending |
| 2026-10-19 | Список «Не сопоставлено» в карточке прихода скроллится внутри жёлтого блока (окно документа само не растёт) |
| 2026-10-20 | Ленивая загрузка страниц (`utils/lazyPage.js`, основной JS 274→88 КБ gzip), заголовки кэша для `/assets`; FCM HTTP v1 (`server/fcm.js`, `FCM_SERVICE_ACCOUNT_JSON`); чистка неиспользуемых переменных ESLint |
| 2026-10-20 | Разбиение: `Reports.jsx` → `pages/reports/*`; из `Documents.jsx` — `pages/documents/` (docUtils, DocumentsList, DocPaymentModal); `services/documents.js` → + `documentCore.js` / `documentInventory.js` / `documentRazdelka.js`. E2E починены (seed: `product_branches`; селекторы строк документа) |
| 2026-10-20 | Миграция на Coolify (budavron): проект `tandoor`, Postgres 18 + volume `/data`, Dockerfile; дамп Railway без потерь (792 док. / 404 тов. / 435 опл.); домен `tandoor.budavron.uz` |
| 2026-10-21 | Импорт дневного листа кассы с фото (OpenRouter): `payments.ai_recognized`, `recognizeCashSheetPhoto`, `cashSheetImport.js`, скрипт `import-cash-sheet-day.mjs`; жёлтые строки ИИ в `/cashier`; тест 20.10.2026 из папки (Telegram-группа — позже) |
| 2026-10-21 | Cutover: свежий дамп Railway→Coolify (+7 приходов 482–487, inbox 38); ИИ-оплаты кассы сохранены; Railway Postgres Offline / app 404; Telegram на Coolify |
| 2026-11-02 | Админ: каскадная отмена/удаление документов — связанные возвраты + отвязка оплат; `stockMovementGuard` не обходится; подтверждения в Documents/Inventory |
| 2026-11-02 | Поиск по списку документов: `GET /api/documents?q=` (`server/searchText.js`, `search_matches`), поле «Поиск» + `CounterpartySearchSelect` в фильтрах `Documents.jsx` |
| 2026-11-02 | Админ отменяет/удаляет/правит проведённые документы и снимает проведение НС без блокировки поздними движениями (`withForcedStockReverse`; нехватка остатка → 0); тексты подтверждений в Documents/Inventory |
| 2026-11-02 | Акт сверки: автообновление сумм, срез поставщик+период в sessionStorage, кнопка «Сбросить» |
| 2026-11-03 | Откат: филиал снова `Tandoor` (`branch_restore_tandoor_v1`; ошибочное переименование в Mahalle 90 снято) |
| 2026-11-03 | Модалка складского документа (`.modal-doc`, в т.ч. приход): на весь экран на desktop/планшете; таблица товаров занимает оставшуюся высоту |
| 2026-11-03 | Приход: «Файл прихода» — кнопка в шапке модалки; пустой блок подсказок убран, превью только при наличии файла |
| 2026-11-03 | Приход: шапка в один ряд (дата/отдел/поставщик/договор), номер в заголовке модалки |
| 2026-11-03 | Приход: при скролле поля шапки уезжают вверх, вкладки Товары/Доп. расходы sticky, список под ними |
| 2026-11-03 | Документы: Закрыть/Сохранить/Провести в шапке модалки на desktop (как инвентаризация) |
| 2026-11-03 | Приход: fix sticky — overflow у table-wrap ломал прилипание вкладок/thead к верху модалки |

---

*При изменении архитектуры, API, бизнес-правил, страниц UI или структуры проекта — обнови соответствующий раздел и добавь строку в «Журнал обновлений».*
