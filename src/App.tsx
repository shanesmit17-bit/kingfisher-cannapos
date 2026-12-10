import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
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
import AuditPage from "./pages/AuditPage";
import MembersPage from "./pages/MembersPage";
import NewMember from "./pages/NewMember";
import MemberProfile from "./pages/MemberProfile";
import ApprovalsPage from "./pages/ApprovalsPage";
import { Loading, NoAccess, NotConfigured } from "./pages/Simple";

function Gate() {
  const { state } = useAuth();
  switch (state.status) {
    case "loading":
      return <Loading />;
    case "signed-out":
      return (
        <Routes>
          <Route path="/manager" element={<ManagerSignIn />} />
          <Route path="/signin" element={<TillSignIn />} />
          <Route path="*" element={<Navigate to="/signin" replace />} />
        </Routes>
      );
    case "needs-setup":
      return <Setup />;
    case "no-access":
      return <NoAccess />;
    case "needs-mfa":
      return (
        <Routes>
          <Route path="/set-password" element={<SetPassword />} />
          <Route path="*" element={<Mfa hasFactor={state.hasFactor} />} />
        </Routes>
      );
    case "ready": {
      const lead = state.staff.role === "owner" || state.staff.role === "manager";
      return (
        <Routes>
          <Route path="/set-password" element={<SetPassword />} />
          <Route element={<Shell />}>
            <Route index element={<Today />} />
            <Route path="members" element={<MembersPage />} />
            <Route path="members/new" element={<NewMember />} />
            <Route path="members/:id" element={<MemberProfile />} />
            {state.canApproveMembers && <Route path="approvals" element={<ApprovalsPage />} />}
            {lead && <Route path="staff" element={<StaffPage />} />}
            {lead && <Route path="tills" element={<TillsPage />} />}
            {lead && <Route path="audit" element={<AuditPage />} />}
            {state.staff.role === "owner" && <Route path="shops" element={<ShopsPage />} />}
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
