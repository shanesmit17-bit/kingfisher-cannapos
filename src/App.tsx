import { BrowserRouter, Navigate, Route, Routes, useParams } from "react-router-dom";
import { AuthProvider, useAuth } from "./lib/auth";
import { isConfigured } from "./lib/supabase";
import Shell from "./components/Shell";
import TillSignIn from "./pages/TillSignIn";
import ManagerSignIn from "./pages/ManagerSignIn";
import SetPassword from "./pages/SetPassword";
import Mfa from "./pages/Mfa";
import Setup from "./pages/Setup";
import Today from "./pages/Today";
import StaffPage from "./pages/StaffPage";
import TillsPage from "./pages/TillsPage";
import ShopsPage from "./pages/ShopsPage";
import StatementPage from "./pages/StatementPage";
import RewardsPage from "./pages/RewardsPage";
import SettingsPage from "./pages/SettingsPage";
import HqDashboard from "./pages/HqDashboard";
import ShopPage from "./pages/ShopPage";
import UsersPage from "./pages/UsersPage";
import StockTakePage from "./pages/StockTakePage";
import AuditPage from "./pages/AuditPage";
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
import HardwarePage from "./pages/HardwarePage";
import CustomerDisplay from "./pages/CustomerDisplay";
import CheckoutPage from "./pages/CheckoutPage";
import SalesPage from "./pages/SalesPage";
import CashUpPage from "./pages/CashUpPage";
import ReportsPage from "./pages/ReportsPage";
import PinLock from "./pages/PinLock";
import ConsolePage from "./pages/ConsolePage";
import Launcher from "./pages/Launcher";
import SignUp from "./pages/SignUp";
import Welcome from "./pages/Welcome";
import ImportPage from "./pages/ImportPage";
import BillingPage from "./pages/BillingPage";
import InvoicePage from "./pages/InvoicePage";
import ConsoleBillingPage from "./pages/ConsoleBillingPage";
import { ConnectionProblem, Loading, NoAccess, NotConfigured } from "./pages/Simple";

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

function Gate() {
  const { state, locked } = useAuth();
  if (state.status === "ready" && locked) return <PinLock />;
  switch (state.status) {
    case "loading":
      return <Loading />;
    case "signed-out":
      return (
        <Routes>
          <Route path="/manager" element={<ManagerSignIn />} />
          <Route path="/signin" element={<TillSignIn />} />
          <Route path="/signup" element={<SignUp />} />
          <Route path="*" element={<Navigate to="/signin" replace />} />
        </Routes>
      );
    case "needs-setup":
      return <Setup />;
    case "no-access":
      return <NoAccess />;
    case "error":
      return <ConnectionProblem message={state.message} />;
    case "needs-mfa":
      return (
        <Routes>
          {/* New invitees choose a password first; existing accounts resetting a password pass two-step first. */}
          {!state.hasFactor && <Route path="/set-password" element={<SetPassword />} />}
          <Route path="*" element={<Mfa hasFactor={state.hasFactor} />} />
        </Routes>
      );
    case "ready": {
      const lead = state.staff.role === "owner" || state.staff.role === "manager";
      return (
        <Routes>
          <Route path="/set-password" element={<SetPassword />} />
          {/* Owners and managers start on the workspace launcher; budtenders go straight to their shop. */}
          {lead && <Route path="/start" element={<Launcher />} />}
          {state.staff.role === "owner" && <Route path="/welcome" element={<Welcome />} />}
          <Route index element={lead ? <Navigate to="/start" replace /> : <Navigate to="/today" replace />} />
          <Route path="/display" element={<CustomerDisplay />} />
          <Route element={<Shell />}>
            <Route path="today" element={<Today />} />
            <Route path="checkout" element={<CheckoutPage />} />
            <Route path="sales" element={<SalesPage />} />
            <Route path="cash-up" element={<CashUpPage />} />
            {lead && <Route path="reports" element={<ReportsPage />} />}
            <Route path="members" element={<MembersPage />} />
            <Route path="members/new" element={<NewMember />} />
            <Route path="members/:id" element={<KeyedMemberProfile />} />
            <Route path="members/:id/statement" element={<StatementPage />} />
            {lead && <Route path="rewards" element={<RewardsPage />} />}
            {lead && <Route path="settings" element={<SettingsPage />} />}
            {lead && <Route path="import" element={<ImportPage />} />}
            {state.canApproveMembers && <Route path="approvals" element={<ApprovalsPage />} />}
            <Route path="products" element={<ProductsPage />} />
            <Route path="products/new" element={lead ? <ProductPage /> : <Navigate to="/products" replace />} />
            <Route path="products/:id" element={<ProductPage />} />
            {lead && <Route path="stock" element={<StockPage />} />}
            <Route path="stock-take" element={<StockTakePage />} />
            {lead && <Route path="suppliers" element={<SuppliersPage />} />}
            {lead && <Route path="suppliers/:id" element={<KeyedSupplier />} />}
            {lead && <Route path="orders" element={<OrdersPage />} />}
            {lead && <Route path="tabs" element={<TabsPage />} />}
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
            {state.staff.is_superuser && <Route path="users" element={<UsersPage />} />}
            {state.staff.is_superuser && <Route path="console" element={<ConsolePage />} />}
            {state.staff.is_superuser && <Route path="console/billing" element={<ConsoleBillingPage />} />}
            {state.staff.is_superuser && <Route path="console/billing/invoices/:id" element={<InvoicePage />} />}
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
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
