import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export function ProtectedRoute({ requireOrg = true }: { requireOrg?: boolean }) {
  const { user, loading, orgLoading, activeOrg, isDesignPreview } = useAuth();
  const location = useLocation();

  if (loading || (user && orgLoading)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-600 text-sm">
        Verifying ClearPort session...
      </div>
    );
  }

  if (isDesignPreview) {
    if (!requireOrg && location.pathname === '/onboarding') {
      return <Navigate to="/overview" replace />;
    }
    return <Outlet />;
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (requireOrg && !activeOrg && location.pathname !== '/onboarding') {
    return <Navigate to="/onboarding" replace />;
  }

  if (!requireOrg && activeOrg && location.pathname === '/onboarding') {
    return <Navigate to="/overview" replace />;
  }

  return <Outlet />;
}
