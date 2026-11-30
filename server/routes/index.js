import { registerAuthRoutes } from './auth.routes.js';
import { registerAdminRoutes } from './admin.routes.js';
import { registerOrgRoutes } from './org.routes.js';
import { registerCatalogRoutes } from './catalog.routes.js';
import { registerCounterpartyRoutes } from './counterparties.routes.js';
import { registerDocumentRoutes } from './documents.routes.js';
import { registerInventoryMonthRoutes } from './inventoryMonth.routes.js';
import { registerFinanceRoutes } from './finance.routes.js';
import { registerTelegramRoutes } from './telegram.routes.js';
import { registerTelegramPrihodRoutes } from './telegramPrihod.routes.js';
import { registerAiRoutes } from './ai.routes.js';
import { registerPublicShopRoutes } from './publicShop.routes.js';
import { registerShopOrdersRoutes } from './shopOrders.routes.js';
import { registerOpeningBalanceRoutes } from './openingBalance.routes.js';
import { registerSupplierPriceRoutes } from './supplierPrices.routes.js';
import { registerPublicPushRoutes, registerPushRoutes } from './push.routes.js';
import { registerStaffRoutes } from './staff.routes.js';
import { registerAppRoutes } from './app.routes.js';
import { registerPublicFaceIdRoutes, registerFaceIdPayrollRoutes } from './faceid.routes.js';

export function registerApiRoutes(app, deps = {}) {
  registerPublicShopRoutes(app);
  registerPublicPushRoutes(app);
  registerPublicFaceIdRoutes(app);
  registerAuthRoutes(app, deps);
  registerAdminRoutes(app);
  registerOrgRoutes(app);
  registerCatalogRoutes(app, deps);
  registerCounterpartyRoutes(app);
  registerInventoryMonthRoutes(app);
  registerDocumentRoutes(app);
  registerFinanceRoutes(app);
  registerShopOrdersRoutes(app);
  registerPushRoutes(app);
  registerStaffRoutes(app);
  registerAppRoutes(app);
  registerOpeningBalanceRoutes(app);
  registerSupplierPriceRoutes(app);
  registerTelegramRoutes(app);
  registerTelegramPrihodRoutes(app);
  registerAiRoutes(app);
  registerFaceIdPayrollRoutes(app);
}

export {
  registerAuthRoutes,
  registerAdminRoutes,
  registerOrgRoutes,
  registerCatalogRoutes,
  registerCounterpartyRoutes,
  registerDocumentRoutes,
  registerFinanceRoutes,
  registerTelegramRoutes,
};
