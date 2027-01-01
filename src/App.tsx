import { Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes, useParams } from "react-router-dom";
import { AuthProvider, useAuth } from "./lib/auth";
import { isConfigured } from "./lib/supabase";
import Shell from "./components/Shell";
import SignIn from "./pages/SignIn";
import SetPassword from "./pages/SetPassword";
import Mfa from "./pages/Mfa";
import Setup from "./pages/Setup";
import Today from "./pages/Today";
import StaffPage from "./pages/StaffPage";
import TillsPage from "./pages/TillsPage";
const ShopsPage = lazyPage(() => import("./pages/ShopsPage"));
const StatementPage = lazyPage(() => import("./pages/StatementPage"));
const RewardsPage = lazyPage(() => import("./pages/RewardsPage"));
const SettingsPage = lazyPage(() => import("./pages/SettingsPage"));
const HqDashboard = lazyPage(() => import("./pages/HqDashboard"));
const ShopPage = lazyPage(() => import("./pages/ShopPage"));
const UsersPage = lazyPage(() => import("./pages/UsersPage"));
const StockTakePage = lazyPage(() => import("./pages/StockTakePage"));
const AuditPage = lazyPage(() => import("./pages/AuditPage"));
import MembersPage from "./pages/MembersPage";
import NewMember from "./pages/NewMember";
import MemberProfile from "./pages/MemberProfile";
import ApprovalsPage from "./pages/ApprovalsPage";
import ProductsPage from "./pages/ProductsPage";
import ProductPage from "./pages/ProductPage";
import StockPage from "./pages/StockPage";
import SuppliersPage from "./pages/SuppliersPage";
import SupplierPage from "./pages/SupplierPage";
import OrdersPage from "./pages/OrdersPage";
import OrderPage from "./pages/OrderPage";
import TabsPage from "./pages/TabsPage";
const HardwarePage = lazyPage(() => import("./pages/HardwarePage"));
const CustomerDisplay = lazyPage(() => import("./pages/CustomerDisplay"));
import CheckoutPage from "./pages/CheckoutPage";
import SalesPage from "./pages/SalesPage";
import CashUpPage from "./pages/CashUpPage";
const ReportsPage = lazyPage(() => import("./pages/ReportsPage"));
const CustomReportPage = lazyPage(() => import("./pages/CustomReportPage"));
import PinLock from "./pages/PinLock";
const ConsolePage = lazyPage(() => import("./pages/ConsolePage"));
import Launcher from "./pages/Launcher";
const SignUp = lazyPage(() => import("./pages/SignUp"));
const Welcome = lazyPage(() => import("./pages/Welcome"));
const ImportPage = lazyPage(() => import("./pages/ImportPage"));
const BillingPage = lazyPage(() => import("./pages/BillingPage"));
const InvoicePage = lazyPage(() => import("./pages/InvoicePage"));
const ConsoleBillingPage = lazyPage(() => import("./pages/ConsoleBillingPage"));
const ConsoleMarketPage = lazyPage(() => import("./pages/ConsoleMarketPage"));
const MarketPage = lazyPage(() => import("./pages/market/MarketPage"));
const MarketListingPage = lazyPage(() => import("./pages/market/MarketListingPage"));
const MarketSupplierPage = lazyPage(() => import("./pages/market/MarketSupplierPage"));
const MarketCartPage = lazyPage(() => import("./pages/market/MarketCartPage"));
import SupplierShell from "./components/SupplierShell";
const SupplierSignUp = lazyPage(() => import("./pages/supplier/SupplierSignUp"));
const SupplierClaim = lazyPage(() => import("./pages/supplier/SupplierClaim"));
const SupplierHome = lazyPage(() => import("./pages/supplier/SupplierHome"));
const SupplierListings = lazyPage(() => import("./pages/supplier/SupplierListings"));
const ListingEditor = lazyPage(() => import("./pages/supplier/ListingEditor"));
const SupplierOrders = lazyPage(() => import("./pages/supplier/SupplierOrders"));
const SupplierOrder = lazyPage(() => import("./pages/supplier/SupplierOrder"));
const SupplierProfile = lazyPage(() => import("./pages/supplier/SupplierProfile"));
const SupportPage = lazyPage(() => import("./pages/SupportPage"));
const ConsoleSupportPage = lazyPage(() => import("./pages/ConsoleSupportPage"));
const PayrollHome = lazyPage(() => import("./pages/payroll/PayrollHome"));
const PayRunPage = lazyPage(() => import("./pages/payroll/PayRunPage"));
const PeoplePayPage = lazyPage(() => import("./pages/payroll/PeoplePage"));
const PersonPayPage = lazyPage(() => import("./pages/payroll/PersonPage"));
const DeductionsPage = lazyPage(() => import("./pages/payroll/DeductionsPage"));
const SarsPage = lazyPage(() => import("./pages/payroll/SarsPage"));
const HoursPage = lazyPage(() => import("./pages/payroll/HoursPage"));
const MyTimePage = lazyPage(() => import("./pages/payroll/MyTimePage"));
const ConsolePayrollPage = lazyPage(() => import("./pages/ConsolePayrollPage"));
import { HelpRoute } from "./components/HelpCenter";
import { ConnectionProblem, Loading, NoAccess, NotConfigured } from "./pages/Simple";
import { lazyPage } from "./lib/lazyPage";

// A fresh profile for every member, so nothing from the previous member can be shown or acted on.
function KeyedMemberProfile() {
  const { id } = useParams();
  return <MemberProfile key={id} />;
}

function KeyedSupplier() {
  const { id } = useParams();
  return <SupplierPage key={id} />;
}
function KeyedOrder() {
  const { id } = useParams();
  return <OrderPage key={id} />;
}

function KeyedListing() {
  const { id } = useParams();
  return <ListingEditor key={id ?? "new"} />;
}

function Gate() {
  const { state, locked } = useAuth();
  if (state.status === "ready" && locked) return <PinLock />;
  switch (state.status) {
    case "loading":
      return <Loading />;
    case "signed-out":
      return (
        <Suspense fallback={<Loading />}><Routes>
          <Route path="/manager" element={<SignIn />} />
          <Route path="/signin" element={<SignIn />} />
          <Route path="/signup" element={<SignUp />} />
          <Route path="/supply" element={<SupplierSignUp />} />
          <Route path="*" element={<Navigate to="/signin" replace />} />
        </Routes></Suspense>
      );
    case "supplier-claim":
      return <SupplierClaim />;
    case "supplier":
      // KingFisher Market suppliers get their own portal, never the shop screens.
      return (
        <Suspense fallback={<Loading />}><Routes>
          <Route path="/set-password" element={<SetPassword />} />
          <Route element={<SupplierShell />}>
            <Route path="supplier" element={<SupplierHome />} />
            <Route path="supplier/listings" element={<SupplierListings />} />
            <Route path="supplier/listings/new" element={<KeyedListing />} />
            <Route path="supplier/listings/:id" element={<KeyedListing />} />
            <Route path="supplier/orders" element={<SupplierOrders />} />
            <Route path="supplier/orders/:id" element={<SupplierOrder />} />
            <Route path="supplier/profile" element={<SupplierProfile />} />
            <Route path="supplier/help" element={<HelpRoute />} />
            <Route path="supplier/help/:slug" element={<HelpRoute />} />
            <Route path="supplier/support" element={<SupportPage />} />
            <Route path="supplier/support/:id" element={<SupportPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/supplier" replace />} />
        </Routes></Suspense>
      );
    case "needs-setup":
      return <Setup />;
    case "no-access":
      return <NoAccess />;
    case "error":
      return <ConnectionProblem message={state.message} />;
    case "needs-mfa":
      return (
        <Suspense fallback={<Loading />}><Routes>
          {/* New invitees choose a password first; existing accounts resetting a password pass two-step first. */}
          {!state.hasFactor && <Route path="/set-password" element={<SetPassword />} />}
          <Route path="*" element={<Mfa hasFactor={state.hasFactor} />} />
        </Routes></Suspense>
      );
    case "ready": {
      const lead = state.staff.role === "owner" || state.staff.role === "manager";
      return (
        <Suspense fallback={<Loading />}><Routes>
          <Route path="/set-password" element={<SetPassword />} />
          {/* Owners and managers start on the workspace launcher; budtenders go straight to their shop. */}
          {lead && <Route path="/start" element={<Launcher />} />}
          {state.staff.role === "owner" && <Route path="/welcome" element={<Welcome />} />}
          <Route index element={lead ? <Navigate to="/start" replace /> : <Navigate to="/today" replace />} />
          <Route path="/display" element={<CustomerDisplay />} />
          <Route element={<Shell />}>
            <Route path="today" element={<Today />} />
            <Route path="help" element={<HelpRoute />} />
            <Route path="help/:slug" element={<HelpRoute />} />
            <Route path="support" element={<SupportPage />} />
            <Route path="support/:id" element={<SupportPage />} />
            <Route path="checkout" element={<CheckoutPage />} />
            <Route path="sales" element={<SalesPage />} />
            <Route path="cash-up" element={<CashUpPage />} />
            {lead && <Route path="reports" element={<ReportsPage />} />}
            {lead && <Route path="reports/custom" element={<CustomReportPage />} />}
            <Route path="members" element={<MembersPage />} />
            <Route path="members/new" element={<NewMember />} />
            <Route path="members/:id" element={<KeyedMemberProfile />} />
            <Route path="members/:id/statement" element={<StatementPage />} />
            {lead && <Route path="rewards" element={<RewardsPage />} />}
            {lead && <Route path="settings" element={<SettingsPage />} />}
            {lead && <Route path="import" element={<ImportPage />} />}
            {(state.canApproveMembers || lead) && <Route path="approvals" element={<ApprovalsPage />} />}
            <Route path="products" element={<ProductsPage />} />
            <Route path="products/new" element={lead ? <ProductPage /> : <Navigate to="/products" replace />} />
            <Route path="products/:id" element={<ProductPage />} />
            {lead && <Route path="stock" element={<StockPage />} />}
            <Route path="stock-take" element={<StockTakePage />} />
            {lead && <Route path="suppliers" element={<SuppliersPage />} />}
            {lead && <Route path="suppliers/:id" element={<KeyedSupplier />} />}
            {lead && <Route path="orders" element={<OrdersPage />} />}
            {lead && <Route path="tabs" element={<TabsPage />} />}
            {lead && <Route path="market" element={<MarketPage />} />}
            {lead && <Route path="market/l/:id" element={<MarketListingPage />} />}
            {lead && <Route path="market/s/:id" element={<MarketSupplierPage />} />}
            {lead && <Route path="market/cart" element={<MarketCartPage />} />}
            {lead && <Route path="orders/new" element={<OrderPage />} />}
            {lead && <Route path="orders/:id" element={<KeyedOrder />} />}
            {lead && <Route path="staff" element={<StaffPage />} />}
            {lead && <Route path="tills" element={<TillsPage />} />}
            {lead && <Route path="tills/:id/hardware" element={<HardwarePage />} />}
            {lead && <Route path="audit" element={<AuditPage />} />}
            {state.staff.role === "owner" && <Route path="hq" element={<HqDashboard />} />}
            {state.staff.role === "owner" && <Route path="shops" element={<ShopsPage />} />}
            {state.staff.role === "owner" && <Route path="billing" element={<BillingPage />} />}
            {state.staff.role === "owner" && <Route path="billing/invoices/:id" element={<InvoicePage />} />}
            {state.staff.role === "owner" && <Route path="shops/:id" element={<ShopPage />} />}
            <Route path="my-time" element={<MyTimePage />} />
            {lead && <Route path="hours" element={<HoursPage />} />}
            {state.staff.role === "owner" && <Route path="payroll" element={<PayrollHome />} />}
            {state.staff.role === "owner" && <Route path="payroll/run/:id" element={<PayRunPage />} />}
            {state.staff.role === "owner" && <Route path="payroll/people" element={<PeoplePayPage />} />}
            {state.staff.role === "owner" && <Route path="payroll/people/:id" element={<PersonPayPage />} />}
            {state.staff.role === "owner" && <Route path="payroll/deductions" element={<DeductionsPage />} />}
            {state.staff.role === "owner" && <Route path="payroll/sars" element={<SarsPage />} />}
            {state.staff.is_superuser && <Route path="console/payroll" element={<ConsolePayrollPage />} />}
            {state.staff.is_main_admin && <Route path="users" element={<UsersPage />} />}
            {state.staff.is_superuser && <Route path="console" element={<ConsolePage />} />}
            {state.staff.is_superuser && <Route path="console/support" element={<ConsoleSupportPage />} />}
            {state.staff.is_superuser && <Route path="console/market" element={<ConsoleMarketPage />} />}
            {state.staff.is_superuser && <Route path="console/billing" element={<ConsoleBillingPage />} />}
            {state.staff.is_superuser && <Route path="console/billing/invoices/:id" element={<InvoicePage />} />}
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes></Suspense>
      );
    }
  }
}

export default function App() {
  if (!isConfigured) return <NotConfigured />;
  return (
    <BrowserRouter>
      <AuthProvider>
        <Gate />
      </AuthProvider>
    </BrowserRouter>
  );
}
