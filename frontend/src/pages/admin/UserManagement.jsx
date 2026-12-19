import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { UserPlus, Pencil, Trash2, KeyRound, UserX, UserCheck, Search, ShieldCheck } from 'lucide-react';
import toast from 'react-hot-toast';
import AppShell from '../../components/layout/AppShell';
import Modal from '../../components/ui/Modal';
import Button from '../../components/ui/Button';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import Badge from '../../components/ui/Badge';
import { HistoryButton } from '../../components/shared/HistoryDrawer';
import PasswordCriteria from '../../components/shared/PasswordCriteria';
import {
  getUsers, createUser, updateUser, deleteUser, resetUserPassword, deactivateUser, reactivateUser,
} from '../../api/users.api';
import { listRoles } from '../../api/roles.api';
import { formatDate, formatDateTime } from '../../utils/formatters';
import { useAuth } from '../../context/AuthContext';
import { ROLES } from '../../utils/roles';
import { ADMIN_KIND, TAG_KIND, MSG } from '../../utils/permissions';
import { useSessionState } from '../../hooks/useSessionState';

// Admin/Owner only. Revamped in 111 after RAMS's Users page:
//   - roles are a flat checkbox list from GET /api/roles -- the system ones and
//     any an Admin made on Roles & permissions -- each with what it means
//   - users can be Deactivated (signed out at once, kept on every record, out
//     of every picker) as well as Deleted
//   - what each role may open is set on Admin -> Roles & permissions
const SYSTEM_COLORS = { Admin: 'red', Owner: 'purple', Employee: 'blue', Office_POC: 'orange', Warehouse_POC: 'green', Purchase_Head: 'navy' };
const CUSTOM_COLORS = ['yellow', 'blue', 'green', 'orange', 'purple'];
const EMPTY_FORM = { name: '', username: '', roles: [ROLES.EMPLOYEE], password: '' };
const STATUS_FILTERS = ['All', 'Active', 'Password not set', 'Deactivated'];
const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 focus:border-[#c1121f]';

const statusOf = (u) => (!u.is_active ? 'Deactivated' : u.is_first_login ? 'Password not set' : 'Active');
const sameRoles = (a, b) => [...a].sort().join(',') === [...b].sort().join(',');

export default function UserManagement() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState([]);
  const [roles, setRoles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useSessionState('users.filters', () => ({ q: '', role: '', status: 'All' }));
  const [modal, setModal] = useState(null); // 'add' | { id }
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(null); // { user, action: 'deactivate' | 'reactivate' | 'delete', force?, message? }
  const [resetFor, setResetFor] = useState(null);
  const [resetPwd, setResetPwd] = useState('');

  // State is set only when the requests settle, so the mount effect can call it.
  const fetchAll = useCallback(() => Promise.all([getUsers(), listRoles()])
    .then(([u, r]) => { setUsers(u.data); setRoles(r.roles); })
    .catch(() => toast.error('Failed to load users'))
    .finally(() => setLoading(false)), []);
  const load = () => { setLoading(true); fetchAll(); };
  useEffect(() => { fetchAll(); }, [fetchAll]);

  // Roles in the order the form lists them: admin, then access (system first,
  // then A-Z), then the tags.
  const ordered = useMemo(() => {
    const kindRank = { [ADMIN_KIND]: 0, access: 1, [TAG_KIND]: 2 };
    return [...roles].sort((a, b) => (kindRank[a.kind] - kindRank[b.kind])
      || (Number(b.is_system) - Number(a.is_system))
      || (a.sort_order - b.sort_order)
      || a.name.localeCompare(b.name));
  }, [roles]);
  const roleByName = useMemo(() => new Map(roles.map((r) => [r.name, r])), [roles]);
  const colorOf = (name) => {
    if (SYSTEM_COLORS[name]) return SYSTEM_COLORS[name];
    const i = ordered.filter((r) => !r.is_system).findIndex((r) => r.name === name);
    return i < 0 ? 'gray' : CUSTOM_COLORS[i % CUSTOM_COLORS.length];
  };
  const inOrder = (names) => ordered.map((r) => r.name).filter((n) => names.includes(n))
    .concat(names.filter((n) => !roleByName.has(n)));

  const shown = useMemo(() => {
    const q = filters.q.trim().toLowerCase();
    return users.filter((u) => (!q || u.name.toLowerCase().includes(q) || u.username.includes(q))
      && (!filters.role || u.roles.includes(filters.role))
      && (filters.status === 'All' || statusOf(u) === filters.status));
  }, [users, filters]);
  const active = users.filter((u) => u.is_active).length;

  const openAdd = () => { setForm(EMPTY_FORM); setModal('add'); };
  const openEdit = (u) => {
    // The person's current roles, ticked.
    setForm({ name: u.name, username: u.username, roles: [...u.roles], password: '' });
    setModal({ id: u.id });
  };
  const toggleRole = (name, on) => setForm((f) => ({
    ...f, roles: on ? [...new Set([...f.roles, name])] : f.roles.filter((r) => r !== name),
  }));
  const onlyTags = form.roles.length > 0 && form.roles.every((r) => roleByName.get(r)?.kind === TAG_KIND);

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.roles.length) { toast.error(MSG.noRoles); return; }
    setSaving(true);
    try {
      if (modal === 'add') {
        await createUser({ name: form.name, username: form.username, password: form.password, roles: form.roles });
        toast.success('User created — they set their own password at first sign-in');
      } else {
        const before = users.find((u) => u.id === modal.id);
        await updateUser(modal.id, { name: form.name, roles: form.roles });
        toast.success(before && !sameRoles(before.roles, form.roles)
          ? 'User updated — their new access applies at once'
          : 'User updated');
      }
      setModal(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Save failed');
    } finally { setSaving(false); }
  };

  const handleConfirm = async () => {
    const { user, action } = confirm;
    setSaving(true);
    try {
      if (action === 'deactivate') {
        await deactivateUser(user.id);
        toast.success(`${user.name} deactivated`);
      } else if (action === 'reactivate') {
        await reactivateUser(user.id);
        toast.success(`${user.name} reactivated`);
      } else {
        await deleteUser(user.id, { force: confirm.force });
        toast.success('User deleted');
      }
      setConfirm(null);
      load();
    } catch (err) {
      const data = err.response?.data;
      // The user is a POC on some POs -- switch the dialog to a force-unassign confirmation.
      if (action === 'delete' && data?.requiresPocUnassign) {
        setConfirm((c) => ({ ...c, force: true, message: data.message }));
      } else {
        toast.error(data?.message || 'Failed');
        setConfirm(null);
      }
    } finally { setSaving(false); }
  };

  const handleReset = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await resetUserPassword(resetFor.id, resetPwd);
      toast.success('Password reset — they are signed out and must change it at their next sign-in');
      setResetFor(null);
      setResetPwd('');
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Reset failed');
    } finally { setSaving(false); }
  };

  const confirmText = () => {
    if (!confirm) return {};
    const { user, action } = confirm;
    if (action === 'deactivate') {
      return {
        title: 'Deactivate User',
        message: `${user.name} will be signed out at once and can't sign in until reactivated. They stay on every record and in the history.`,
        label: 'Deactivate',
      };
    }
    if (action === 'reactivate') {
      return { title: 'Reactivate User', message: `${user.name} will be able to sign in again with their current password.`, label: 'Reactivate', variant: 'primary' };
    }
    return {
      title: confirm.force ? 'Unassign & Delete User' : 'Delete User',
      message: confirm.message
        || `Delete ${user.name} for good? This cannot be undone. To keep their name on past records, deactivate them instead.`,
      label: confirm.force ? 'Unassign & Delete' : 'Delete',
    };
  };
  const ct = confirmText();

  const roleGroups = [
    { title: 'Full access', kinds: [ADMIN_KIND] },
    { title: 'Page access', kinds: ['access'] },
    { title: 'Tags (assignment only)', kinds: [TAG_KIND] },
  ];
  const pagesNote = (r) => {
    if (r.kind === ADMIN_KIND) return 'every page';
    const n = Object.keys(r.pages || {}).length;
    return n ? `${n} page${n === 1 ? '' : 's'}` : 'no pages';
  };

  return (
    <AppShell>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-[#003049]">Users</h1>
          <p className="text-gray-500 text-sm">{active} active · {users.length - active} deactivated</p>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/admin/roles" className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-[#003049] border border-gray-200 rounded-lg hover:bg-gray-50">
            <ShieldCheck size={16} />Roles &amp; permissions
          </Link>
          <Button onClick={openAdd}><UserPlus size={16} />Add User</Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <div className="relative w-full sm:w-64">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={filters.q}
            onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))}
            placeholder="Search name or user ID"
            aria-label="Search users"
            className={`${inputCls} pl-9`}
          />
        </div>
        <select value={filters.role} onChange={(e) => setFilters((f) => ({ ...f, role: e.target.value }))} aria-label="Filter by role" className={`${inputCls} sm:w-48`}>
          <option value="">All roles</option>
          {ordered.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
        </select>
        <select value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))} aria-label="Filter by status" className={`${inputCls} sm:w-44`}>
          {STATUS_FILTERS.map((s) => <option key={s} value={s}>{s === 'All' ? 'All statuses' : s}</option>)}
        </select>
        {(filters.q || filters.role || filters.status !== 'All') && (
          <button type="button" onClick={() => setFilters({ q: '', role: '', status: 'All' })} className="text-sm text-gray-500 hover:text-[#003049] px-2">Clear</button>
        )}
      </div>

      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-gray-50">
              <tr className="border-b border-gray-200">
                {['Name', 'User ID', 'Roles', 'Status', 'Added', 'Last updated', 'Actions'].map((h) => (
                  <th key={h} className="px-4 py-3 text-left font-semibold text-gray-600 whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                [...Array(4)].map((_, i) => (
                  <tr key={i}><td colSpan={7} className="px-4 py-3"><div className="h-4 bg-gray-100 rounded animate-pulse" /></td></tr>
                ))
              ) : shown.map((u) => {
                const status = statusOf(u);
                return (
                  <tr key={u.id} className={`border-b border-gray-100 hover:bg-gray-50 transition-colors ${u.is_active ? '' : 'opacity-60'}`}>
                    <td className="px-4 py-3 font-medium text-gray-900">
                      {u.name}
                      {u.is_system && <Badge color="gray" className="ml-2">System</Badge>}
                    </td>
                    <td className="px-4 py-3 text-gray-600">{u.username}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {inOrder(u.roles).map((r) => <Badge key={r} color={colorOf(r)}>{r}</Badge>)}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className={`text-xs font-semibold ${status === 'Active' ? 'text-green-600' : status === 'Deactivated' ? 'text-gray-500' : 'text-amber-600'}`}>{status}</span>
                    </td>
                    <td className="px-4 py-3 text-gray-500 whitespace-nowrap">{formatDate(u.created_at)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {u.updated_at ? (
                        <>
                          <div className="text-gray-700 text-xs">{u.updated_by_name || '—'}</div>
                          <div className="text-[11px] text-gray-400">{formatDateTime(u.updated_at)}</div>
                        </>
                      ) : <span className="text-gray-400">—</span>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1">
                        {!u.is_system && (
                          <>
                            <button onClick={() => openEdit(u)} title="Edit" aria-label={`Edit ${u.name}`} className="p-1.5 rounded hover:bg-blue-50 text-blue-500 transition-colors"><Pencil size={14} /></button>
                            <button onClick={() => setResetFor({ id: u.id, name: u.name })} title="Reset password" aria-label={`Reset password for ${u.name}`} className="p-1.5 rounded hover:bg-amber-50 text-amber-500 transition-colors"><KeyRound size={14} /></button>
                          </>
                        )}
                        <HistoryButton entityType="user" entityId={u.id} title={`History — ${u.name}`} />
                        {!u.is_system && u.id !== me?.id && (
                          <>
                            {u.is_active ? (
                              <button onClick={() => setConfirm({ user: u, action: 'deactivate' })} title="Deactivate" aria-label={`Deactivate ${u.name}`} className="p-1.5 rounded hover:bg-red-50 text-red-500 transition-colors"><UserX size={14} /></button>
                            ) : (
                              <button onClick={() => setConfirm({ user: u, action: 'reactivate' })} title="Reactivate" aria-label={`Reactivate ${u.name}`} className="p-1.5 rounded hover:bg-green-50 text-green-600 transition-colors"><UserCheck size={14} /></button>
                            )}
                            <button onClick={() => setConfirm({ user: u, action: 'delete' })} title="Delete" aria-label={`Delete ${u.name}`} className="p-1.5 rounded hover:bg-red-50 text-red-400 transition-colors"><Trash2 size={14} /></button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {!loading && shown.length === 0 && (
        <p className="text-center text-gray-400 py-8">{users.length ? 'No users match the current filters' : 'No users found'}</p>
      )}

      <Modal isOpen={!!modal} onClose={() => setModal(null)} title={modal === 'add' ? 'Add User' : 'Edit User'} size="lg">
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="user-name" className="block text-sm font-medium text-gray-700 mb-1">Full Name</label>
              <input id="user-name" required value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} className={inputCls} />
            </div>
            {modal === 'add' ? (
              <div>
                <label htmlFor="user-username" className="block text-sm font-medium text-gray-700 mb-1">User ID</label>
                <input id="user-username" type="text" required autoCapitalize="none" autoCorrect="off" value={form.username} onChange={(e) => setForm((f) => ({ ...f, username: e.target.value.toLowerCase() }))} className={inputCls} placeholder="e.g. mukesh" />
                <p className="text-xs text-gray-400 mt-1">Lowercase letters, numbers, dot, underscore or hyphen (3-30 chars). What they sign in with.</p>
              </div>
            ) : (
              <div>
                <span className="block text-sm font-medium text-gray-700 mb-1">User ID</span>
                <p className="px-3 py-2 text-sm text-gray-500 bg-gray-50 border border-gray-100 rounded-lg">{form.username}</p>
              </div>
            )}
          </div>

          <fieldset>
            <legend className="flex w-full items-center justify-between text-sm font-medium text-gray-700 mb-1">
              <span>Roles</span>
              <Link to="/admin/roles" className="text-xs font-normal text-[#c1121f] hover:underline">What can each role open?</Link>
            </legend>
            <div className="p-3 border border-gray-200 rounded-lg space-y-3 max-h-80 overflow-y-auto">
              {roleGroups.map((g) => {
                const list = ordered.filter((r) => g.kinds.includes(r.kind));
                if (!list.length) return null;
                return (
                  <div key={g.title}>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400 mb-1.5">{g.title}</p>
                    <div className="space-y-1.5">
                      {list.map((r) => (
                        <label key={r.name} className="flex items-start gap-2 text-sm text-gray-700 cursor-pointer">
                          <input
                            type="checkbox"
                            name="roles"
                            value={r.name}
                            checked={form.roles.includes(r.name)}
                            onChange={(e) => toggleRole(r.name, e.target.checked)}
                            className="w-4 h-4 mt-0.5 accent-[#c1121f]"
                          />
                          <span>
                            <span className="font-medium">{r.name}</span>
                            {r.kind !== TAG_KIND && <span className="text-gray-400 text-xs"> · {pagesNote(r)}</span>}
                            {r.description && <span className="block text-xs text-gray-400">{r.description}</span>}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-gray-400 mt-1">
              Tick one or more. A person can do whatever any of their roles allows. Tags only mark who can be picked as a POC, Checked By or Approved By.
            </p>
            {!form.roles.length && <p className="text-xs text-red-500 mt-1">{MSG.noRoles}</p>}
            {onlyTags && (
              <p className="text-xs text-amber-600 mt-1">Only tags are ticked, so this person will see just the Dashboard unless a tag has been given pages.</p>
            )}
          </fieldset>

          {modal === 'add' && (
            <div>
              <label htmlFor="user-password" className="block text-sm font-medium text-gray-700 mb-1">Temporary Password</label>
              <input id="user-password" type="text" required value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} className={inputCls} placeholder="Min. 8 characters" />
              <PasswordCriteria password={form.password} />
              <p className="text-xs text-gray-400 mt-1">They must change it at their first sign-in.</p>
            </div>
          )}
          <div className="flex gap-3 justify-end pt-2">
            <Button variant="ghost" type="button" onClick={() => setModal(null)}>Cancel</Button>
            <Button type="submit" loading={saving}>{modal === 'add' ? 'Create User' : 'Save Changes'}</Button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={!!resetFor} onClose={() => { setResetFor(null); setResetPwd(''); }} title={`Reset Password — ${resetFor?.name}`} size="sm">
        <form onSubmit={handleReset} className="space-y-4">
          <div>
            <label htmlFor="reset-password" className="block text-sm font-medium text-gray-700 mb-1">New Temporary Password</label>
            <input id="reset-password" type="text" required value={resetPwd} onChange={(e) => setResetPwd(e.target.value)} className={inputCls} placeholder="Min. 8 characters" />
            <PasswordCriteria password={resetPwd} />
            <p className="text-xs text-gray-400 mt-1">They are signed out and must change it at their next sign-in. Two-factor is switched off too.</p>
          </div>
          <div className="flex gap-3 justify-end">
            <Button variant="ghost" type="button" onClick={() => { setResetFor(null); setResetPwd(''); }}>Cancel</Button>
            <Button variant="secondary" type="submit" loading={saving}>Reset Password</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={!!confirm}
        onClose={() => setConfirm(null)}
        onConfirm={handleConfirm}
        title={ct.title}
        message={ct.message}
        confirmLabel={ct.label}
        variant={ct.variant}
        loading={saving}
      />
    </AppShell>
  );
}
