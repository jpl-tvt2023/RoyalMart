import { Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { canSeeLeaf } from '../../utils/roles';
import { userCan } from '../../utils/permissions';

// Signed in, and allowed this route (111):
//   page="grn" [level="edit"]  -- holds that page (at that level)
//   adminOnly                  -- Admin or Owner
//   neither                    -- any signed-in user (Dashboard, /force-reset)
// Not signed in goes to /login; not allowed goes to /dashboard, which every
// signed-in user has. The server checks again on every call.
export default function ProtectedRoute({ children, page, level = 'view', adminOnly = false }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#c1121f]" />
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;

  const allowed = adminOnly
    ? canSeeLeaf(user, { adminOnly: true })
    : page ? userCan(user, page, level) : true;
  if (!allowed) return <Navigate to="/dashboard" replace />;

  return children;
}
