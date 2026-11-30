import { Routes, Route, NavLink, useLocation, useNavigate, Navigate } from 'react-router-dom';
import { useEffect, useState, useCallback, useRef, Suspense } from 'react';
import { createPortal } from 'react-dom';
import ErrorBoundary from './components/ErrorBoundary';
import Login from './pages/Login';
import ChangePassword from './pages/ChangePassword';
import { lazyPage } from './utils/lazyPage';

const Dashboard = lazyPage(() => import('./pages/Dashboard'));
const Products = lazyPage(() => import('./pages/Products'));
const ProductCategories = lazyPage(() => import('./pages/ProductCategories'));
const Units = lazyPage(() => import('./pages/Units'));
const Counterparties = lazyPage(() => import('./pages/Counterparties'));
const Documents = lazyPage(() => import('./pages/Documents'));
const TelegramPage = lazyPage(() => import('./pages/Telegram'));
const Payments = lazyPage(() => import('./pages/Payments'));
const Cashier = lazyPage(() => import('./pages/Cashier'));
const CashArticles = lazyPage(() => import('./pages/CashArticles'));
const Employees = lazyPage(() => import('./pages/Employees'));
const Roles = lazyPage(() => import('./pages/Roles'));
const Branches = lazyPage(() => import('./pages/Branches'));
const Departments = lazyPage(() => import('./pages/Departments'));
const AuditLog = lazyPage(() => import('./pages/AuditLog'));
const SecurityAdmin = lazyPage(() => import('./pages/SecurityAdmin'));
const StaffTracking = lazyPage(() => import('./pages/StaffTracking'));
const Razdelka = lazyPage(() => import('./pages/Razdelka'));
const DishSales = lazyPage(() => import('./pages/DishSales'));
const Inventory = lazyPage(() => import('./pages/Inventory'));
const InventoryMonth = lazyPage(() => import('./pages/InventoryMonth'));
const Calculations = lazyPage(() => import('./pages/Calculations'));
const Reports = lazyPage(() => import('./pages/Reports'));
const OpeningBalance = lazyPage(() => import('./pages/OpeningBalance'));
const SupplierPrices = lazyPage(() => import('./pages/SupplierPrices'));
const StatementRequisites = lazyPage(() => import('./pages/StatementRequisites'));
const TelegramPrihod = lazyPage(() => import('./pages/TelegramPrihod'));
const MyShop = lazyPage(() => import('./pages/MyShop'));
const MyShopConstructor = lazyPage(() => import('./pages/MyShopConstructor'));
const ShopOrders = lazyPage(() => import('./pages/ShopOrders'));
const EmployeeCabinet = lazyPage(() => import('./pages/EmployeeCabinet'));
import { api } from './api';
import { useTheme } from './ThemeContext';
import { useAuth } from './AuthContext';
import { useBranch } from './BranchContext';
import { hasPermission, hasAnyPermission, isCashierOnlyLayout } from './permissions';
import {
  IconNavHome,
  IconNavCatalog,
  IconNavShop,
  IconNavPurchases,
  IconNavMoney,
  IconNavProduction,
  IconNavReports,
  IconNavTelegram,
  IconNavAdmin,
  IconNavCashier,
  IconNavSun,
  IconNavMoon,
  IconNavChevronLeft,
  IconNavChevronRight,
  IconNavChevronDown,
  IconNavMenu,
  IconNavLogout,
  IconNavBranch,
  IconNavStar,
} from './components/NavIcons';

const SIDEBAR_COLLAPSED_KEY = 'warehouse-sidebar-collapsed';
const SIDEBAR_ACCOUNT_OPEN_KEY = 'warehouse-sidebar-account-open';
const NAV_FAVORITES_KEY = 'warehouse-nav-favorites_v1';
const MOBILE_NAV_MQ = '(max-width: 768px)';

function isMobileNavViewport() {
  return typeof window !== 'undefined' && window.matchMedia(MOBILE_NAV_MQ).matches;
}

function filterNavItems(user, items) {
  return items.filter((item) => !item.perm || hasPermission(user, item.perm));
}

function buildAppNav(user) {
  const isAdmin = user.role === 'admin';
  const canViewProducts = hasPermission(user, 'products.view');
  const canViewCounterparties = hasPermission(user, 'counterparties.view');
  const canViewCashArticles = hasPermission(user, 'cash_articles.view');
  const canViewCashier = hasAnyPermission(user, ['cashier.view', 'cashier.edit', 'payments.view', 'payments.edit']);
  const canViewUsers = hasPermission(user, 'users.view');

  const purchasesNav = filterNavItems(user, [
    { to: '/prihod', label: 'Приход', perm: 'documents.prihod' },
    { to: '/prihod-telegram', label: 'Из Telegram', perm: 'documents.prihod' },
    { to: '/return-supplier', label: 'Возврат поставщику', perm: 'documents.rashod' },
  ]);

  const salesNav = filterNavItems(user, [
    { to: '/rashod', label: 'Расход', perm: 'documents.rashod' },
    { to: '/dish-sales', label: 'Продажа блюд', perm: 'documents.dish_sale' },
    { to: '/return-customer', label: 'Возврат от клиента', perm: 'documents.rashod' },
    { to: '/myshop', label: 'MyShop', perm: 'myshop.view', end: true },
    { to: '/myshop/constructor', label: 'Конструктор', perm: 'myshop.edit' },
    { to: '/shop-orders', label: 'Заявки', perm: 'shop_orders.view' },
  ]);

  const catalogNav = [
    ...(canViewProducts ? [
      { to: '/products', label: 'Номенклатура' },
      { to: '/supplier-prices', label: 'Прайсы поставщиков' },
      { to: '/product-categories', label: 'Категории' },
      { to: '/units', label: 'Ед. измерения' },
    ] : []),
    ...(canViewCounterparties ? [
      { to: '/counterparties', label: 'Контрагенты' },
      { to: '/statement-requisites', label: 'Реквизиты из выписки' },
    ] : []),
    ...(canViewCashArticles ? [{ to: '/cash-articles', label: 'Статьи кассы' }] : []),
  ];

  const moneyNav = [
    ...(hasPermission(user, 'payments.view') ? [{ to: '/payments', label: 'Банк' }] : []),
    ...(canViewCashier ? [{ to: '/cashier', label: 'Окно кассира' }] : []),
  ];

  const reportsNav = filterNavItems(user, [
    { to: '/reports/stock', label: 'Остатки на складе', perm: 'reports.view' },
    { to: '/reports/movement', label: 'Движение товаров', perm: 'reports.view' },
    { to: '/reports/documents', label: 'Документы за период', perm: 'reports.view' },
    { to: '/documents', label: 'Журнал документов', perm: 'documents.view' },
    { to: '/reports/debts/debtors', label: 'Задолженности', perm: 'reports.view' },
    { to: '/reports/supplier-debts', label: 'Долги поставщикам', perm: 'reports.view' },
    { to: '/reports/reconciliation', label: 'Акт сверки', perm: 'reports.view' },
    { to: '/reports/pnl', label: 'P&L', perm: 'reports.view' },
    { to: '/reports/cash-articles', label: 'По статьям', perm: 'reports.view' },
    { to: '/opening-balance', label: 'Начальное сальдо', perm: 'opening_balance.view' },
  ]);

  const productionNav = filterNavItems(user, [
    { to: '/razdelka', label: 'Разделка', perm: 'documents.razdelka' },
    { to: '/inventory', label: 'Инвентаризация', perm: 'documents.inventory', end: true },
    { to: '/inventory/month', label: 'Пересчёт месяца', perm: 'documents.inventory' },
    { to: '/calculations', label: 'Калькуляции', perm: 'calculations.view' },
    { to: '/transfer', label: 'Перемещение', perm: 'documents.transfer' },
  ]);

  const adminNav = [
    ...(canViewUsers ? [{ to: '/employees', label: 'Сотрудники' }] : []),
    ...(isAdmin ? [
      { to: '/tracking', label: 'Трекинг снабженцев' },
      { to: '/roles', label: 'Роли' },
      { to: '/branches', label: 'Филиалы' },
      { to: '/departments', label: 'Отделы' },
      { to: '/security', label: 'Сеансы и безопасность' },
      { to: '/audit-log', label: 'Журнал аудита' },
    ] : []),
  ];

  const sections = [
    { id: 'purchases', label: 'Закупки', icon: IconNavPurchases, items: purchasesNav },
    { id: 'sales', label: 'Продажи', icon: IconNavShop, items: salesNav },
    { id: 'catalog', label: 'Справочники', icon: IconNavCatalog, items: catalogNav },
    { id: 'money', label: 'Деньги', icon: IconNavMoney, items: moneyNav },
    { id: 'production', label: 'Производство', icon: IconNavProduction, items: productionNav },
    { id: 'reports', label: 'Отчёты', icon: IconNavReports, items: reportsNav },
    { id: 'admin', label: 'Администрирование', icon: IconNavAdmin, items: adminNav },
  ].map((section) => {
    const paths = section.items.map((item) => item.to);
    if (section.id === 'reports' && paths.some((p) => p.startsWith('/reports/debts'))) {
      paths.push('/reports/debts');
    }
    return { ...section, paths: [...new Set(paths)] };
  });

  return {
    sections,
    byId: Object.fromEntries(sections.map((section) => [section.id, section])),
  };
}

function readSidebarCollapsed() {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function readSidebarAccountOpen() {
  try {
    return localStorage.getItem(SIDEBAR_ACCOUNT_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function readNavFavorites() {
  try {
    const raw = JSON.parse(localStorage.getItem(NAV_FAVORITES_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((path) => typeof path === 'string') : [];
  } catch {
    return [];
  }
}

function writeNavFavorites(paths) {
  try {
    localStorage.setItem(NAV_FAVORITES_KEY, JSON.stringify(paths));
  } catch { /* ignore */ }
}

function pathInGroup(pathname, paths) {
  return paths.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function findActiveSection(pathname, sections) {
  return sections.find((section) => section.paths.length && pathInGroup(pathname, section.paths)) ?? null;
}

function findNavItemForPath(items, pathname) {
  const matches = items.filter((item) => pathname === item.to || pathname.startsWith(`${item.to}/`));
  if (!matches.length) return null;
  return matches.sort((a, b) => b.to.length - a.to.length)[0];
}

function resolveMobilePageTitle(pathname, sections, allItems) {
  if (pathname === '/' || pathname === '') return 'Рабочий стол';
  if (pathname === '/me') return 'Мой кабинет';
  if (pathname.startsWith('/telegram')) return 'Telegram';
  if (pathname.startsWith('/reports')) {
    const reportItem = findNavItemForPath(allItems, pathname);
    return reportItem?.label || 'Отчёты';
  }
  const item = findNavItemForPath(allItems, pathname);
  if (item) return item.label;
  const section = findActiveSection(pathname, sections);
  return section?.label || 'Mahalla';
}

function buildMobileDockItems(user) {
  const items = [
    { to: '/', label: 'Стол', Icon: IconNavHome, end: true },
  ];
  if (hasPermission(user, 'documents.prihod')) {
    items.push({ to: '/prihod', label: 'Приход', Icon: IconNavPurchases });
  }
  if (hasAnyPermission(user, ['cashier.view', 'cashier.edit'])) {
    items.push({ to: '/cashier', label: 'Касса', Icon: IconNavCashier });
  } else if (hasPermission(user, 'payments.view')) {
    items.push({ to: '/payments', label: 'Банк', Icon: IconNavMoney });
  }
  if (hasPermission(user, 'products.view')) {
    items.push({ to: '/products', label: 'Товары', Icon: IconNavCatalog });
  } else if (hasPermission(user, 'counterparties.view')) {
    items.push({ to: '/counterparties', label: 'Контрагенты', Icon: IconNavShop });
  } else if (hasPermission(user, 'shop_orders.view')) {
    items.push({ to: '/shop-orders', label: 'Заявки', Icon: IconNavShop });
  }
  return items.slice(0, 4);
}

function MobileDock({ items, onOpenMenu }) {
  const cols = items.length + 1;
  return (
    <nav
      className="mobile-dock"
      aria-label="Быстрое меню"
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
    >
      {items.map((item) => {
        const Icon = item.Icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) => `mobile-dock-item${isActive ? ' is-active' : ''}`}
          >
            <span className="mobile-dock-icon" aria-hidden><Icon /></span>
            <span className="mobile-dock-label">{item.label}</span>
          </NavLink>
        );
      })}
      <button
        type="button"
        className="mobile-dock-item mobile-dock-more"
        onClick={onOpenMenu}
        aria-label="Ещё"
      >
        <span className="mobile-dock-icon" aria-hidden><IconNavMenu /></span>
        <span className="mobile-dock-label">Ещё</span>
      </button>
    </nav>
  );
}

/** Нижний лист «Ещё» вместо бокового сайдбара на телефоне */
function MobileMoreSheet({
  open,
  onClose,
  sections,
  canViewDashboard,
  canViewTelegram,
  telegramOnline,
  user,
  branches,
  branchId,
  branchName,
  isBranchAdmin,
  setActiveBranchId,
  onLogout,
}) {
  if (!open) return null;
  const sheet = (
    <div className="mobile-more-root">
      <button type="button" className="mobile-more-backdrop" aria-label="Закрыть" onClick={onClose} />
      <div className="mobile-more-sheet" role="dialog" aria-modal="true" aria-label="Разделы">
        <div className="mobile-more-handle" aria-hidden />
        <div className="mobile-more-account">
          {isBranchAdmin && branches.length > 0 ? (
            <label className="mobile-more-branch">
              <span>Филиал</span>
              <select
                value={branchId || ''}
                onChange={(e) => setActiveBranchId(e.target.value)}
              >
                {branches.filter((b) => b.active).map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </label>
          ) : (
            <div className="mobile-more-branch-name">{branchName || '—'}</div>
          )}
          <div className="mobile-more-user">
            <strong>{user?.name}</strong>
            {user?.roleLabel && user.roleLabel !== user.name && (
              <span>{user.roleLabel}</span>
            )}
          </div>
          <NavLink to="/me" className="mobile-more-cabinet" onClick={onClose}>
            Мой кабинет — долг и рейтинг
          </NavLink>
        </div>
        <nav className="mobile-more-nav">
          {canViewDashboard && (
            <NavLink
              to="/"
              end
              className={({ isActive }) => `mobile-more-link${isActive ? ' active' : ''}`}
              onClick={onClose}
            >
              Главная
            </NavLink>
          )}
          {sections.map((section) => (
            section.items.length > 0 ? (
              <div key={section.id} className="mobile-more-group">
                <div className="mobile-more-group-title">{section.label}</div>
                {section.items.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    className={({ isActive }) => `mobile-more-link${isActive ? ' active' : ''}`}
                    onClick={onClose}
                  >
                    {item.label}
                  </NavLink>
                ))}
              </div>
            ) : null
          ))}
          {canViewTelegram && (
            <NavLink
              to="/telegram"
              className={({ isActive }) => `mobile-more-link${isActive ? ' active' : ''}`}
              onClick={onClose}
            >
              Telegram{telegramOnline ? '' : ' · выкл'}
            </NavLink>
          )}
        </nav>
        <button type="button" className="mobile-more-logout" onClick={() => { onClose(); onLogout(); }}>
          Выйти
        </button>
      </div>
    </div>
  );
  return createPortal(sheet, document.body);
}

function SidebarFavorites({
  currentItem,
  favoriteItems,
  isFavorite,
  onToggleFavorite,
}) {
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const btnRef = useRef(null);
  const panelRef = useRef(null);
  const [pos, setPos] = useState({
    top: 0, left: 0, maxHeight: 360, caretTop: 16, opensUp: false,
  });
  const currentIsFav = currentItem ? isFavorite(currentItem.to) : false;

  const syncPos = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    const viewportH = window.innerHeight;
    const panel = panelRef.current;
    const spaceBelow = Math.max(0, viewportH - rect.top - margin);
    const spaceAbove = Math.max(0, rect.bottom - margin);
    const measured = panel?.scrollHeight || panel?.offsetHeight || 0;
    const naturalH = measured > 40 ? measured : 280;
    const opensUp = naturalH > spaceBelow && spaceAbove > spaceBelow;
    const available = Math.max(160, opensUp ? spaceAbove : spaceBelow);
    const maxPanelH = Math.min(available, viewportH - margin * 2);
    const panelH = Math.min(naturalH, maxPanelH);
    let top = opensUp ? rect.bottom - panelH : rect.top;
    top = Math.min(Math.max(margin, top), viewportH - panelH - margin);
    const caretTop = Math.min(
      Math.max(12, rect.top + rect.height / 2 - top - 5),
      Math.max(12, panelH - 20),
    );
    setPos({
      top,
      left: rect.right + 8,
      maxHeight: maxPanelH,
      caretTop,
      opensUp,
    });
  }, []);

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return undefined;
    syncPos();
    const raf = window.requestAnimationFrame(() => syncPos());
    const onLayout = () => syncPos();
    window.addEventListener('resize', onLayout);
    window.addEventListener('scroll', onLayout, true);

    const closeMenu = (event) => {
      const target = event.target;
      if (btnRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const timer = window.setTimeout(() => {
      document.addEventListener('click', closeMenu);
    }, 0);
    document.addEventListener('keydown', onKey);

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      document.removeEventListener('click', closeMenu);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onLayout);
      window.removeEventListener('scroll', onLayout, true);
    };
  }, [open, syncPos, favoriteItems.length]);

  return (
    <div className="sidebar-favorites">
      <button
        ref={btnRef}
        type="button"
        className={`sidebar-favorites-btn${open ? ' is-open' : ''}${currentIsFav ? ' is-on' : ''}`}
        onClick={() => setOpen((value) => !value)}
        title="Избранное"
        aria-label="Избранное"
        aria-expanded={open}
        aria-haspopup="true"
      >
        <IconNavStar filled={currentIsFav || favoriteItems.length > 0} />
        {favoriteItems.length > 0 && (
          <span className="sidebar-favorites-count">{favoriteItems.length}</span>
        )}
      </button>
      {open && (
        <div
          ref={panelRef}
          className={`sidebar-favorites-panel${pos.opensUp ? ' is-up' : ''}`}
          style={{
            top: pos.top,
            left: pos.left,
            maxHeight: pos.maxHeight,
            '--nav-flyout-caret-top': `${pos.caretTop}px`,
          }}
          role="menu"
          aria-label="Избранное"
          onClick={(event) => {
            if (event.target.closest('a')) setOpen(false);
          }}
        >
          <div className="nav-flyout-title">Избранное</div>
          {currentItem && !currentIsFav && (
            <button
              type="button"
              className="sidebar-favorites-add"
              onClick={() => onToggleFavorite(currentItem.to)}
            >
              <IconNavStar />
              <span>Добавить «{currentItem.label}»</span>
            </button>
          )}
          {favoriteItems.length === 0 && !currentItem && (
            <p className="sidebar-favorites-empty">
              Звезда у вкладки раздела — страница появится здесь
            </p>
          )}
          {favoriteItems.map((item) => (
            <SubNavLink
              key={item.to}
              item={item}
              favorite={isFavorite(item.to)}
              onToggleFavorite={onToggleFavorite}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function NavItemContent({ icon: Icon, label }) {
  return (
    <>
      <span className="nav-icon">{Icon ? <Icon /> : null}</span>
      <span className="nav-label">{label}</span>
    </>
  );
}

function SubNavLink({ item, favorite, onToggleFavorite }) {
  return (
    <NavLink
      to={item.to}
      end={item.end}
      className={({ isActive }) => `nav-link nav-link-sub${isActive ? ' active' : ''}`}
    >
      <span className="nav-link-sub-label">{item.label}</span>
      <button
        type="button"
        className={`nav-star${favorite ? ' is-on' : ''}`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onToggleFavorite(item.to);
        }}
        title={favorite ? 'Убрать из избранного' : 'В избранное'}
        aria-label={favorite ? `Убрать «${item.label}» из избранного` : `Добавить «${item.label}» в избранное`}
        aria-pressed={favorite}
      >
        <IconNavStar filled={favorite} />
      </button>
    </NavLink>
  );
}

function SectionTabs({ section, isFavorite, onToggleFavorite }) {
  if (!section || section.items.length < 2) return null;

  return (
    <div className="section-tabs-bar">
      <nav className="section-tabs" aria-label={section.label} data-allow-h-scroll>
        {section.items.map((item) => {
          const favorite = isFavorite(item.to);
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => `section-tab${isActive ? ' is-active' : ''}`}
            >
              <span className="section-tab-label">{item.label}</span>
              <button
                type="button"
                className={`nav-star${favorite ? ' is-on' : ''}`}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onToggleFavorite(item.to);
                }}
                title={favorite ? 'Убрать из избранного' : 'В избранное'}
                aria-label={favorite ? `Убрать «${item.label}» из избранного` : `Добавить «${item.label}» в избранное`}
                aria-pressed={favorite}
              >
                <IconNavStar filled={favorite} />
              </button>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}

function NavGroup({
  icon: Icon,
  label,
  items,
  paths,
  sidebarCollapsed,
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const isActive = pathInGroup(location.pathname, paths);
  const firstTo = items[0]?.to;
  if (!firstTo) return null;

  return (
    <div className={`nav-group${isActive ? ' nav-group-active' : ''}`}>
      <button
        type="button"
        className={`nav-group-toggle${isActive ? ' is-active' : ''}`}
        onClick={() => navigate(firstTo)}
        title={sidebarCollapsed ? label : undefined}
      >
        <span className="nav-group-toggle-main">
          <span className="nav-icon">{Icon ? <Icon /> : null}</span>
          <span className="nav-label">{label}</span>
        </span>
      </button>
    </div>
  );
}

function AppContent() {
  const [telegramOnline, setTelegramOnline] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => (
    isMobileNavViewport() ? true : readSidebarCollapsed()
  ));
  const [accountOpen, setAccountOpen] = useState(readSidebarAccountOpen);
  const [navFavorites, setNavFavorites] = useState(readNavFavorites);
  const [isMobileNav, setIsMobileNav] = useState(isMobileNavViewport);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const { theme, toggleTheme } = useTheme();
  const { user, loading, logout } = useAuth();
  const { branches, branchId, branchName, setActiveBranchId, isAdmin: isBranchAdmin } = useBranch();
  const location = useLocation();

  const refreshTelegramStatus = useCallback(() => {
    if (!hasPermission(user, 'telegram.view')) return;
    api.getTelegramStatus().then((s) => setTelegramOnline(s.enabled)).catch(() => {});
  }, [user]);

  useEffect(() => { refreshTelegramStatus(); }, [location.pathname, refreshTelegramStatus]);

  useEffect(() => {
    const mq = window.matchMedia(MOBILE_NAV_MQ);
    const apply = () => {
      setIsMobileNav(mq.matches);
      if (mq.matches) setSidebarCollapsed(true);
      else setSidebarCollapsed(readSidebarCollapsed());
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  useEffect(() => {
    if (isMobileNavViewport()) setSidebarCollapsed(true);
  }, [location.pathname]);

  useEffect(() => {
    if (!isMobileNav) return;
    const scroller = document.querySelector('.app-mobile-admin .main-content > div');
    if (scroller) scroller.scrollTop = 0;
  }, [location.pathname, isMobileNav]);

  const isCashierLayoutPreview = Boolean(user && isCashierOnlyLayout(user));
  const isMyShopStorePreview = location.pathname === '/myshop';
  const isMyShopConstructorPreview = location.pathname === '/myshop/constructor';
  const phoneViewportLock = Boolean(
    user
    && !user.must_change_password
    && !isMyShopStorePreview
    && !isMyShopConstructorPreview,
  );

  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const root = document.getElementById('root');
    const viewport = document.querySelector('meta[name="viewport"]');
    const prevViewport = viewport?.getAttribute('content') || '';
    const mq = window.matchMedia(MOBILE_NAV_MQ);

    const sync = () => {
      const on = phoneViewportLock && mq.matches;
      html.classList.toggle('app-phone-lock', on);
      body.classList.toggle('app-phone-lock', on);
      root?.classList.toggle('app-phone-lock', on);
      if (on) {
        viewport?.setAttribute(
          'content',
          'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover',
        );
      } else if (viewport && prevViewport) {
        viewport.setAttribute('content', prevViewport);
      }
    };

    sync();
    mq.addEventListener('change', sync);
    return () => {
      mq.removeEventListener('change', sync);
      html.classList.remove('app-phone-lock');
      body.classList.remove('app-phone-lock');
      root?.classList.remove('app-phone-lock');
      if (viewport && prevViewport) viewport.setAttribute('content', prevViewport);
    };
  }, [phoneViewportLock]);

  /* Block sideways page pan on phone; allow only inside table scrollers */
  useEffect(() => {
    if (!phoneViewportLock) return undefined;
    const mq = window.matchMedia(MOBILE_NAV_MQ);
    if (!mq.matches) return undefined;

    let startX = 0;
    let startY = 0;
    const allowSel = [
      '.table-wrap',
      '.doc-modal-items-scroll',
      '.bank-days-wrap',
      '.cashier-table-wrap',
      '.products-table-scroll',
      '.inventory-status-chips',
      '.section-tabs',
      '[data-allow-h-scroll]',
    ].join(',');

    const onStart = (event) => {
      if (!event.touches?.[0]) return;
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
    };

    const onMove = (event) => {
      if (!mq.matches || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dx = Math.abs(touch.clientX - startX);
      const dy = Math.abs(touch.clientY - startY);
      if (dx < 8 || dx <= dy) return;
      const target = event.target;
      if (target instanceof Element && target.closest(allowSel)) return;
      event.preventDefault();
    };

    document.addEventListener('touchstart', onStart, { passive: true, capture: true });
    document.addEventListener('touchmove', onMove, { passive: false, capture: true });
    return () => {
      document.removeEventListener('touchstart', onStart, { capture: true });
      document.removeEventListener('touchmove', onMove, { capture: true });
    };
  }, [phoneViewportLock]);

  useEffect(() => {
    // Всегда до early return: иначе после входа появляется лишний hook → React #310
    setMobileMoreOpen(false);
  }, [location.pathname]);

  if (loading) {
    return (
      <div className="login-page app-boot-screen">
        <div className="empty">Загрузка...</div>
      </div>
    );
  }

  if (!user) {
    return <Login />;
  }

  if (user.must_change_password) {
    return <ChangePassword />;
  }

  const isAdmin = user.role === 'admin';
  const isCashierLayout = isCashierLayoutPreview;
  const canViewUsers = hasPermission(user, 'users.view');
  const showStaffGroup = canViewUsers || isAdmin;
  const canViewProducts = hasPermission(user, 'products.view');
  const canViewPayments = hasPermission(user, 'payments.view');
  const canViewCashier = hasAnyPermission(user, ['cashier.view', 'cashier.edit', 'payments.view', 'payments.edit']);
  const canViewCashArticles = hasPermission(user, 'cash_articles.view');
  const canViewOpeningBalance = hasPermission(user, 'opening_balance.view');
  const canViewTelegram = hasPermission(user, 'telegram.view');
  const canViewDashboard = hasPermission(user, 'dashboard.view');
  const canViewMyShop = hasPermission(user, 'myshop.view');
  const canEditMyShop = hasPermission(user, 'myshop.edit');
  const canViewShopOrders = hasPermission(user, 'shop_orders.view');
  const isMyShopStore = isMyShopStorePreview;
  const isMyShopConstructor = isMyShopConstructorPreview;

  const appNav = buildAppNav(user);
  const mainNavSections = appNav.sections.filter((section) => section.id !== 'admin');
  const adminSection = appNav.byId.admin;
  const allSubNavItems = appNav.sections.flatMap((section) => section.items);
  const favoriteNavItems = navFavorites
    .map((path) => allSubNavItems.find((item) => item.to === path))
    .filter(Boolean);

  const firstNavPath = ((isCashierLayout && canViewCashier) ? '/cashier'
    : canViewDashboard ? '/'
    : (canViewCashier ? '/cashier' : null)
    || mainNavSections.find((section) => section.paths.length)?.paths[0]
    || adminSection.paths[0]
    || '/');

  const toggleNavFavorite = (path) => {
    setNavFavorites((current) => {
      const next = current.includes(path)
        ? current.filter((item) => item !== path)
        : [...current, path];
      writeNavFavorites(next);
      return next;
    });
  };

  const isNavFavorite = (path) => navFavorites.includes(path);

  const activeSection = findActiveSection(location.pathname, appNav.sections);

  const toggleSidebar = () => {
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      if (!isMobileNavViewport()) {
        try {
          localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
        } catch { /* ignore */ }
      }
      return next;
    });
  };

  const toggleAccount = () => {
    setAccountOpen((open) => {
      const next = !open;
      try {
        localStorage.setItem(SIDEBAR_ACCOUNT_OPEN_KEY, next ? '1' : '0');
      } catch { /* ignore */ }
      return next;
    });
  };

  const isWorkspaceHome = isMobileNav && location.pathname === '/' && canViewDashboard;
  const useMobileChrome = isMobileNav
    && !isCashierLayout
    && !isMyShopStore
    && !isMyShopConstructor;
  const mobilePageTitle = resolveMobilePageTitle(
    location.pathname,
    appNav.sections,
    allSubNavItems,
  );
  const mobileDockItems = useMobileChrome ? buildMobileDockItems(user) : [];

  const openWorkspaceMenu = () => {
    setMobileMoreOpen(true);
  };

  const openAllSectionsMenu = () => {
    setMobileMoreOpen(true);
  };

  return (
    <div className={`app${sidebarCollapsed ? ' sidebar-collapsed' : ''}${accountOpen ? ' sidebar-account-open' : ''}${isCashierLayout ? ' app-cashier-mode' : ''}${isMyShopStore ? ' app-myshop-mode' : ''}${isMyShopConstructor ? ' app-myshop-constructor-mode' : ''}${useMobileChrome ? ' app-mobile-admin' : ''}${isWorkspaceHome ? ' app-workspace-home' : ''}`}>
      {!isCashierLayout && !useMobileChrome && !sidebarCollapsed && (
        <button
          type="button"
          className="mobile-nav-backdrop"
          aria-label="Закрыть меню"
          onClick={() => setSidebarCollapsed(true)}
        />
      )}
      {!isCashierLayout && !useMobileChrome && (
      <aside className="sidebar">
        <div className="sidebar-panel">
        <div className="sidebar-header">
          <div className="sidebar-header-actions">
            <button
              type="button"
              className={`sidebar-account-toggle${accountOpen ? ' is-open' : ''}`}
              onClick={toggleAccount}
              title={accountOpen ? 'Скрыть профиль и филиал' : 'Показать профиль и филиал'}
              aria-label={accountOpen ? 'Скрыть профиль и филиал' : 'Показать профиль и филиал'}
              aria-expanded={accountOpen}
            >
              <IconNavChevronDown />
            </button>
            <button
              type="button"
              className="sidebar-toggle"
              onClick={toggleSidebar}
              title={sidebarCollapsed ? 'Развернуть меню' : 'Свернуть меню'}
              aria-label={sidebarCollapsed ? 'Развернуть меню' : 'Свернуть меню'}
            >
              {sidebarCollapsed ? <IconNavChevronRight /> : <IconNavChevronLeft />}
            </button>
            <button
              type="button"
              className="theme-toggle"
              onClick={toggleTheme}
              title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
            >
              {theme === 'dark' ? <IconNavSun /> : <IconNavMoon />}
            </button>
            <SidebarFavorites
              currentItem={findNavItemForPath(allSubNavItems, location.pathname)}
              favoriteItems={favoriteNavItems}
              isFavorite={isNavFavorite}
              onToggleFavorite={toggleNavFavorite}
            />
          </div>
        </div>
        {accountOpen && (
        <div className="sidebar-account">
          {isBranchAdmin && branches.length > 0 && (
            <div className="branch-select-wrap">
              <span className="branch-select-icon" aria-hidden>
                <IconNavBranch />
              </span>
              <select
                className="branch-select"
                value={branchId || ''}
                onChange={(e) => setActiveBranchId(e.target.value)}
                title="Филиал"
                aria-label="Филиал"
              >
                {branches.filter((b) => b.active).map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </div>
          )}
          {!isBranchAdmin && user.branch_id && (
            <div className="sidebar-branch-name" title={branchName}>
              <span className="branch-select-icon" aria-hidden>
                <IconNavBranch />
              </span>
              <span>{branchName}</span>
            </div>
          )}
          <div className="sidebar-profile">
            <div className="sidebar-profile-avatar" aria-hidden>
              {(user.name || '?').charAt(0).toUpperCase()}
            </div>
            <div className="sidebar-profile-meta">
              <span className="sidebar-user-name">{user.name}</span>
              {user.roleLabel !== user.name && (
                <span className="sidebar-user-role">{user.roleLabel}</span>
              )}
              <NavLink to="/me" className="sidebar-cabinet-link">Мой кабинет</NavLink>
            </div>
            {hasPermission(user, 'telegram.view') && (
              <NavLink
                to="/telegram"
                className={`sidebar-telegram-btn ${telegramOnline ? 'online' : 'offline'}`}
                title={telegramOnline ? 'Telegram бот активен' : 'Telegram не настроен'}
                aria-label={telegramOnline ? 'Telegram бот активен' : 'Telegram не настроен'}
              >
                <IconNavTelegram />
              </NavLink>
            )}
            <button
              type="button"
              className="sidebar-logout-btn"
              onClick={logout}
              title="Выйти"
              aria-label="Выйти"
            >
              <IconNavLogout />
            </button>
          </div>
        </div>
        )}
        <div className="sidebar-body">
          <nav className="nav">
            {canViewDashboard && (
              <NavLink
                to="/"
                end
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
                title={sidebarCollapsed ? 'Главная' : undefined}
              >
                <NavItemContent icon={IconNavHome} label="Главная" />
              </NavLink>
            )}

            {mainNavSections.map((section) => (
              section.items.length > 0 && (
                <NavGroup
                  key={section.id}
                  icon={section.icon}
                  label={section.label}
                  items={section.items}
                  paths={section.paths}
                  sidebarCollapsed={sidebarCollapsed}
                />
              )
            ))}

            {(canViewTelegram || showStaffGroup) && (
              <div className="nav-divider" aria-hidden="true" />
            )}

            {canViewTelegram && (
              <NavLink
                to="/telegram"
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
                title={sidebarCollapsed ? 'Telegram' : undefined}
              >
                <NavItemContent icon={IconNavTelegram} label="Telegram" />
              </NavLink>
            )}

            {adminSection.items.length > 0 && (
              <NavGroup
                icon={IconNavAdmin}
                label="Администрирование"
                items={adminSection.items}
                paths={adminSection.paths}
                sidebarCollapsed={sidebarCollapsed}
              />
            )}
          </nav>
        </div>
        </div>
      </aside>
      )}

      <main className="main">
        {!isCashierLayout && (
        <div className={`main-topbar${useMobileChrome ? ' main-topbar-mobile' : ''}`}>
          {useMobileChrome ? (
            <span className="main-topbar-spacer" aria-hidden />
          ) : (
            <button
              type="button"
              className="sidebar-menu-btn"
              onClick={toggleSidebar}
              title={sidebarCollapsed ? 'Показать меню' : 'Скрыть меню'}
              aria-label={sidebarCollapsed ? 'Показать меню' : 'Скрыть меню'}
              aria-expanded={!sidebarCollapsed}
            >
              <IconNavMenu />
              <span className="sidebar-menu-btn-label">{sidebarCollapsed ? 'Меню' : 'Свернуть'}</span>
            </button>
          )}
          {useMobileChrome && (
            <h1 className="main-topbar-title">{mobilePageTitle}</h1>
          )}
          {useMobileChrome && (
            <div className="main-topbar-end" data-mobile-topbar-end>
              <span className="main-topbar-end-default">
                {isWorkspaceHome ? (
                  <button
                    type="button"
                    className="main-topbar-more"
                    onClick={openWorkspaceMenu}
                    aria-label="Профиль и разделы"
                    title="Профиль и разделы"
                  >
                    <span aria-hidden>⋮</span>
                  </button>
                ) : (
                  <NavLink
                    to="/"
                    className="main-topbar-home"
                    aria-label="Рабочий стол"
                    title="Рабочий стол"
                  >
                    <IconNavHome />
                  </NavLink>
                )}
              </span>
            </div>
          )}
        </div>
        )}
        {!isCashierLayout && (
          <SectionTabs
            section={activeSection}
            isFavorite={isNavFavorite}
            onToggleFavorite={toggleNavFavorite}
          />
        )}
        <div className="main-content">
        {isCashierLayout && location.pathname !== '/cashier' && location.pathname !== '/me' ? (
          <Navigate to="/cashier" replace />
        ) : (
        <Suspense fallback={<div className="empty">Загрузка…</div>}>
        <Routes key={branchId || 'default'}>
          <Route path="/" element={canViewDashboard ? <Dashboard /> : <Navigate to={firstNavPath} />} />
          <Route path="/me" element={<EmployeeCabinet embedded backTo={isCashierLayout ? '/cashier' : '/'} showBack={isCashierLayout} />} />
          <Route path="/prihod" element={hasPermission(user, 'documents.prihod') ? <Documents key="prihod" defaultType="prihod" /> : <Navigate to="/" />} />
          <Route path="/prihod-telegram" element={hasPermission(user, 'documents.prihod') ? <TelegramPrihod /> : <Navigate to="/" />} />
          <Route path="/rashod" element={hasPermission(user, 'documents.rashod') ? <Documents key="rashod" defaultType="rashod" /> : <Navigate to="/" />} />
          <Route path="/return-supplier" element={hasPermission(user, 'documents.rashod') ? <Documents key="return-supplier" defaultType="return_supplier" /> : <Navigate to="/" />} />
          <Route path="/return-customer" element={hasPermission(user, 'documents.rashod') ? <Documents key="return-customer" defaultType="return_customer" /> : <Navigate to="/" />} />
          <Route path="/transfer" element={hasPermission(user, 'documents.transfer') ? <Documents key="transfer" defaultType="peremeshchenie" /> : <Navigate to="/" />} />
          <Route path="/dish-sales" element={hasPermission(user, 'documents.dish_sale') ? <DishSales /> : <Navigate to="/" />} />
          <Route path="/razdelka" element={hasPermission(user, 'documents.razdelka') ? <Razdelka /> : <Navigate to="/" />} />
          <Route path="/inventory" element={hasPermission(user, 'documents.inventory') ? <Inventory /> : <Navigate to="/" />} />
          <Route path="/inventory/month" element={hasPermission(user, 'documents.inventory') ? <InventoryMonth /> : <Navigate to="/" />} />
          <Route path="/calculations" element={hasPermission(user, 'calculations.view') ? <Calculations /> : <Navigate to="/" />} />
          <Route path="/reports/*" element={hasPermission(user, 'reports.view') ? <Reports /> : <Navigate to="/" />} />
          <Route path="/opening-balance" element={canViewOpeningBalance ? <OpeningBalance /> : <Navigate to="/" />} />
          <Route path="/documents" element={hasPermission(user, 'documents.view') ? <Documents /> : <Navigate to="/" />} />
          <Route path="/cashier" element={canViewCashier ? <Cashier /> : <Navigate to={firstNavPath} />} />
          <Route path="/payments" element={canViewPayments ? <Payments /> : <Navigate to="/" />} />
          <Route path="/cash-articles" element={canViewCashArticles ? <CashArticles /> : <Navigate to={firstNavPath} />} />
          <Route path="/myshop/constructor" element={canEditMyShop ? <MyShopConstructor /> : <Navigate to="/myshop" />} />
          <Route path="/myshop" element={canViewMyShop ? <MyShop /> : <Navigate to="/" />} />
          <Route path="/shop-orders" element={canViewShopOrders ? <ShopOrders /> : <Navigate to="/" />} />
          <Route path="/products" element={canViewProducts ? <Products /> : <Navigate to="/" />} />
          <Route path="/supplier-prices" element={canViewProducts ? <SupplierPrices /> : <Navigate to="/" />} />
          <Route path="/product-categories" element={canViewProducts ? <ProductCategories /> : <Navigate to="/" />} />
          <Route path="/units" element={canViewProducts ? <Units /> : <Navigate to="/" />} />
          <Route path="/counterparties" element={hasPermission(user, 'counterparties.view') ? <Counterparties /> : <Navigate to="/" />} />
          <Route path="/statement-requisites" element={hasPermission(user, 'counterparties.view') ? <StatementRequisites /> : <Navigate to="/" />} />
          <Route path="/telegram" element={hasPermission(user, 'telegram.view') ? <TelegramPage onStatusChange={refreshTelegramStatus} /> : <Navigate to="/" />} />
          <Route path="/employees" element={canViewUsers ? <Employees /> : <Navigate to={firstNavPath} />} />
          <Route path="/roles" element={isAdmin ? <Roles /> : <Navigate to={firstNavPath} />} />
          <Route path="/branches" element={isAdmin ? <Branches /> : <Navigate to={firstNavPath} />} />
          <Route path="/departments" element={isAdmin ? <Departments /> : <Navigate to={firstNavPath} />} />
          <Route path="/tracking" element={isAdmin ? <ErrorBoundary><StaffTracking /></ErrorBoundary> : <Navigate to={firstNavPath} />} />
          <Route path="/security" element={isAdmin ? <ErrorBoundary><SecurityAdmin /></ErrorBoundary> : <Navigate to={firstNavPath} />} />
          <Route path="/audit-log" element={isAdmin ? <AuditLog /> : <Navigate to={firstNavPath} />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
        </Suspense>
        )}
        </div>
        {useMobileChrome && !isWorkspaceHome && (
          <MobileDock items={mobileDockItems} onOpenMenu={openAllSectionsMenu} />
        )}
        {useMobileChrome && (
          <MobileMoreSheet
            open={mobileMoreOpen}
            onClose={() => setMobileMoreOpen(false)}
            sections={appNav.sections}
            canViewDashboard={canViewDashboard}
            canViewTelegram={canViewTelegram}
            telegramOnline={telegramOnline}
            user={user}
            branches={branches}
            branchId={branchId}
            branchName={branchName}
            isBranchAdmin={isBranchAdmin}
            setActiveBranchId={setActiveBranchId}
            onLogout={logout}
          />
        )}
      </main>
    </div>
  );
}

function App() {
  return <AppContent />;
}

export default App;
