import { useAuth } from '../context/AuthContext';
import { userCan } from '../utils/permissions';

// Access for the signed-in user (111). Pages and levels come from the server
// (login and GET /auth/me) and are enforced there; this only hides what the
// user may not use.
//   can(page, level = 'view')  -- may see (or, with 'edit', change) the page
//   canEditPage(page)          -- may change things on it
//   isAdmin                    -- Admin or Owner: every page, plus the locked ones
export function useRBAC() {
  const { user } = useAuth();
  const roles = user?.roles || [];
  const isAdmin = Boolean(user?.isAdmin) || roles.includes('Admin') || roles.includes('Owner');
  const can = (page, level = 'view') => userCan(user, page, level);
  const canEditPage = (page) => userCan(user, page, 'edit');
  const canAccess = (...allowed) => !!user && allowed.some((r) => roles.includes(r));
  return { can, canEditPage, canAccess, roles, isAdmin };
}
