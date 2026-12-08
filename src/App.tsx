import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { ProtectedRoute } from './components/ProtectedRoute';
import { AuthProvider } from './context/AuthContext';
import {
  LoginPage,
  RegisterPage,
  ResetPasswordPage,
  UpdatePasswordPage,
} from './pages/auth/AuthPages';
import { AuditsPage } from './pages/AuditsPage';
import { ContainersPage } from './pages/ContainersPage';
import { DisputesPage } from './pages/DisputesPage';
import { InvoicesPage } from './pages/InvoicesPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { OverviewPage } from './pages/OverviewPage';
import { RecoveriesPage } from './pages/RecoveriesPage';
import { ReportsPage } from './pages/ReportsPage';
import { SettingsPage } from './pages/SettingsPage';
import { ShipmentsPage } from './pages/ShipmentsPage';

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/update-password" element={<UpdatePasswordPage />} />

          <Route element={<ProtectedRoute requireOrg={false} />}>
            <Route path="/onboarding" element={<OnboardingPage />} />
          </Route>

          <Route element={<ProtectedRoute requireOrg={true} />}>
            <Route element={<AppShell />}>
              <Route path="/overview" element={<OverviewPage />} />
              <Route path="/invoices" element={<InvoicesPage />} />
              <Route path="/shipments" element={<ShipmentsPage />} />
              <Route path="/containers" element={<ContainersPage />} />
              <Route path="/audits" element={<AuditsPage />} />
              <Route path="/disputes" element={<DisputesPage />} />
              <Route path="/recoveries" element={<RecoveriesPage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
          </Route>

          <Route path="*" element={<Navigate to="/overview" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
