import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lock, Plus, Pencil, Trash2, Users, Check, Minus } from 'lucide-react';
import toast from 'react-hot-toast';
import AppShell from '../../components/layout/AppShell';
import Modal from '../../components/ui/Modal';
import Button from '../../components/ui/Button';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import Badge from '../../components/ui/Badge';
import { HistoryButton } from '../../components/shared/HistoryDrawer';
import { listRoles, createRole, updateRole, setRolePermissions, deleteRole } from '../../api/roles.api';
import { formatDateTime } from '../../utils/formatters';
import {
  ADMIN_KIND, TAG_KIND, LEVEL_LABEL, roleNameError, descriptionError, ROLE_NAME_MAX, DESCRIPTION_MAX,
} from '../../utils/permissions';
import { PAUSED_PERMISSIONS } from '../../utils/features';
import { useSessionState } from '../../hooks/useSessionState';

// Admin/Owner only (111). Pick a role on the left, tick what it may See and
// Edit on each page, Save. Admin and Owner always have everything (shown
// locked). The locked rows -- Users, this page, Stock Rates, the Admin tabs
// on Stock, the Barcode Station PIN -- stay with Admin and Owner, so no role
// can be given the power to promote itself. A change applies at once:
// the server reads access live on every request.
//
// PAUSED_PERMISSIONS (the Barcode Station's stock pages, utils/features.js) are
// not shown. A save replaces the role's whole set, so what the role holds on
// them is still sent, and the quick sets leave them as they are.
const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 focus:border-[#c1121f]';
const GROUP_ORDER = ['Inbound', 'Outbound', 'Stocks', 'Configurations', 'Admin'];
const KIND_GROUPS = [
  { title: 'Full access', kind: ADMIN_KIND },
  { title: 'Roles', kind: 'access' },
  { title: 'Tags', kind: TAG_KIND, note: 'Assignment qualifiers — no pages unless you give them some' },
];
const shown = (row) => !PAUSED_PERMISSIONS.includes(row.key);
const sameMatrix = (a, b) => {
  const ka = Object.keys(a || {}).filter((k) => a[k]);
  const kb = Object.keys(b || {}).filter((k) => b[k]);
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
};

export default function RolesPermissions() {
  const [data, setData] = useState(null); // { roles, catalog, locked }
  const [selectedId, setSelectedId] = useSessionState('roles.selected', null);
  const [view, setView] = useSessionState('roles.view', 'role'); // 'role' | 'overview'
  // The unsaved ticks, tied to the role (and its last save) they were made on,
  // so picking another role or a reload shows that role's saved pages.
  const [draftState, setDraftState] = useState({ key: '', pages: {} });
  const [saving, setSaving] = useState(false);
  const [roleModal, setRoleModal] = useState(null); // 'add' | role
  const [roleForm, setRoleForm] = useState({ name: '', description: '' });
  const [confirmDelete, setConfirmDelete] = useState(null);

  const fetchRoles = useCallback(() => listRoles()
    .then((d) => setData(d))
    .catch(() => toast.error('Failed to load roles')), []);
  useEffect(() => { fetchRoles(); }, [fetchRoles]);

  const roles = useMemo(() => data?.roles || [], [data]);
  const selected = roles.find((r) => r.id === selectedId)
    || roles.find((r) => r.name === 'Employee') || roles[0] || null;
  const locked = selected?.kind === ADMIN_KIND;

  const draftKey = selected ? `${selected.id}:${selected.updated_at || ''}` : '';
  const draft = draftState.key === draftKey ? draftState.pages : (selected?.pages || {});
  const setDraft = (update) => setDraftState({ key: draftKey, pages: typeof update === 'function' ? update(draft) : update });

  const dirty = selected && !locked && !sameMatrix(draft, selected.pages);
  const groups = useMemo(() => {
    const catalog = data?.catalog || [];
    const lockedRows = data?.locked || [];
    return GROUP_ORDER.map((g) => ({
      group: g,
      pages: catalog.filter((p) => p.group === g && shown(p)),
      locked: lockedRows.filter((p) => p.group === g && shown(p)),
    })).filter((g) => g.pages.length || g.locked.length);
  }, [data]);

  const pick = (role) => {
    if (dirty && !window.confirm(`Discard your unsaved changes to ${selected.name}?`)) return;
    setSelectedId(role.id);
  };

  const setLevel = (page, level) => setDraft((d) => {
    const next = { ...d };
    if (level) next[page.key] = level; else delete next[page.key];
    return next;
  });
  // See off clears Edit; Edit on implies See.
  const toggleSee = (page) => setLevel(page, draft[page.key] ? null : 'view');
  const toggleEdit = (page) => setLevel(page, draft[page.key] === 'edit' ? 'view' : 'edit');
  const setAll = (mode) => {
    const levelFor = (p) => {
      if (mode === 'clear') return null;
      return mode === 'edit' ? p.levels[p.levels.length - 1] : 'view';
    };
    setDraft((d) => Object.fromEntries((data?.catalog || [])
      .map((p) => [p.key, shown(p) ? levelFor(p) : d[p.key]])
      .filter(([, level]) => level)));
  };

  const save = async () => {
    setSaving(true);
    try {
      const pages = Object.fromEntries((data?.catalog || []).map((p) => [p.key, draft[p.key] || null]));
      await setRolePermissions(selected.id, pages);
      toast.success(`${selected.name} saved — it applies at once`);
      await fetchRoles();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Save failed');
    } finally { setSaving(false); }
  };

  const openAddRole = () => { setRoleForm({ name: '', description: '' }); setRoleModal('add'); };
  const openEditRole = () => { setRoleForm({ name: selected.name, description: selected.description || '' }); setRoleModal(selected); };
  const roleFormError = (roleModal === 'add' || !roleModal?.is_system ? roleNameError(roleForm.name) : null)
    || descriptionError(roleForm.description);

  const saveRole = async (e) => {
    e.preventDefault();
    if (roleFormError) { toast.error(roleFormError); return; }
    setSaving(true);
    try {
      if (roleModal === 'add') {
        const made = await createRole({ name: roleForm.name.trim(), description: roleForm.description.trim() });
        toast.success(`${made.name} created — now tick the pages it may open`);
        await fetchRoles();
        setSelectedId(made.id);
        setView('role');
      } else {
        const body = { description: roleForm.description.trim() };
        if (!roleModal.is_system) body.name = roleForm.name.trim();
        await updateRole(roleModal.id, body);
        toast.success('Role updated');
        await fetchRoles();
      }
      setRoleModal(null);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Save failed');
    } finally { setSaving(false); }
  };

  const doDelete = async () => {
    setSaving(true);
    try {
      await deleteRole(confirmDelete.id);
      toast.success(`${confirmDelete.name} deleted`);
      setConfirmDelete(null);
      setSelectedId(null);
      await fetchRoles();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Delete failed');
      setConfirmDelete(null);
    } finally { setSaving(false); }
  };

  const levelCell = (role, page) => {
    const level = role.pages?.[page.key];
    if (!level) return <Minus size={14} className="mx-auto text-gray-300" aria-label="None" />;
    return (
      <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-semibold ${level === 'edit' ? 'bg-[#003049] text-white' : 'bg-blue-50 text-blue-700'}`}>
        {LEVEL_LABEL[level]}
      </span>
    );
  };

  return (
    <AppShell>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
        <div className="max-w-3xl">
          <h1 className="text-2xl font-bold text-[#003049]">Roles &amp; permissions</h1>
          <p className="text-gray-500 text-sm mt-1">
            Choose what each role may <strong>See</strong> and <strong>Edit</strong>, page by page. A person can do whatever any of
            their roles allows. Admin and Owner always have everything, and the locked rows stay with them. Changes apply at once,
            with no need to sign in again. Give people roles on <Link to="/admin/users" className="text-[#c1121f] hover:underline">Users</Link>.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden text-sm">
            {[['role', 'By role'], ['overview', 'Overview']].map(([k, label]) => (
              <button key={k} type="button" onClick={() => setView(k)}
                className={`px-3 py-2 font-medium ${view === k ? 'bg-[#003049] text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}>
                {label}
              </button>
            ))}
          </div>
          <Button onClick={openAddRole}><Plus size={16} />Add role</Button>
        </div>
      </div>

      {!data ? (
        <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
          {[...Array(4)].map((_, i) => <div key={i} className="h-4 bg-gray-100 rounded animate-pulse" />)}
        </div>
      ) : view === 'overview' ? (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-gray-50">
                <tr className="border-b border-gray-200">
                  <th className="px-4 py-3 text-left font-semibold text-gray-600">Page</th>
                  {roles.map((r) => (
                    <th key={r.id} className="px-3 py-3 text-center font-semibold text-gray-600 whitespace-nowrap">
                      <button type="button" onClick={() => { setSelectedId(r.id); setView('role'); }} className="hover:text-[#c1121f]">{r.name}</button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => [
                  <tr key={g.group} className="bg-gray-50/60 border-b border-gray-100">
                    <td colSpan={roles.length + 1} className="px-4 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500">{g.group}</td>
                  </tr>,
                  ...g.pages.map((p) => (
                    <tr key={p.key} className="border-b border-gray-100 hover:bg-gray-50">
                      <td className="px-4 py-2.5 font-medium text-gray-800 whitespace-nowrap">{p.label}</td>
                      {roles.map((r) => <td key={r.id} className="px-3 py-2.5 text-center">{levelCell(r, p)}</td>)}
                    </tr>
                  )),
                  ...g.locked.map((p) => (
                    <tr key={p.key} className="border-b border-gray-100 text-gray-400">
                      <td className="px-4 py-2.5 whitespace-nowrap"><Lock size={12} className="inline mr-1.5 -mt-0.5" />{p.label}</td>
                      {roles.map((r) => (
                        <td key={r.id} className="px-3 py-2.5 text-center">
                          {r.kind === ADMIN_KIND ? <Check size={14} className="mx-auto text-gray-400" aria-label="Always" /> : <Minus size={14} className="mx-auto text-gray-200" aria-label="Never" />}
                        </td>
                      ))}
                    </tr>
                  )),
                ])}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-4 items-start">
          {/* Role list */}
          <nav className="bg-white rounded-xl border border-gray-200 p-2" aria-label="Roles">
            {KIND_GROUPS.map((g) => {
              const list = roles.filter((r) => r.kind === g.kind);
              if (!list.length) return null;
              return (
                <div key={g.kind} className="mb-2 last:mb-0">
                  <p className="px-2 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-gray-400">{g.title}</p>
                  {g.note && <p className="px-2 pb-1 text-[11px] text-gray-400 leading-snug">{g.note}</p>}
                  {list.map((r) => {
                    const on = selected?.id === r.id;
                    const pageCount = Object.keys(r.pages || {}).filter((key) => shown({ key })).length;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => pick(r)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-sm transition-colors ${on ? 'bg-[#fdf0d5] text-[#003049] font-semibold' : 'text-gray-700 hover:bg-gray-50'}`}
                      >
                        <span className="flex items-center gap-1.5 min-w-0">
                          {r.kind === ADMIN_KIND && <Lock size={12} className="shrink-0 text-gray-400" />}
                          <span className="truncate">{r.name}</span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0 text-[11px] text-gray-400 font-normal">
                          {r.kind !== ADMIN_KIND && <span>{pageCount} pg</span>}
                          <span className="inline-flex items-center gap-0.5" title={`${r.user_count} active user${r.user_count === 1 ? '' : 's'}`}>
                            <Users size={11} />{r.user_count}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </nav>

          {/* Selected role */}
          {selected && (
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden min-w-0">
              <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-4 border-b border-gray-200">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-bold text-[#003049]">{selected.name}</h2>
                    {selected.is_system ? <Badge color="gray">System</Badge> : <Badge color="yellow">Custom</Badge>}
                    {selected.kind === TAG_KIND && <Badge color="orange">Tag</Badge>}
                  </div>
                  <p className="text-sm text-gray-500 mt-0.5">{selected.description || 'No description'}</p>
                  <p className="text-xs text-gray-400 mt-1">
                    Held by {selected.user_count} active user{selected.user_count === 1 ? '' : 's'}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  {!locked && (
                    <button type="button" onClick={openEditRole} title={selected.is_system ? 'Edit description' : 'Rename / edit description'} className="p-2 rounded hover:bg-blue-50 text-blue-500"><Pencil size={15} /></button>
                  )}
                  <HistoryButton entityType="role" entityId={selected.id} title={`History — ${selected.name}`} />
                  {!selected.is_system && (
                    <button type="button" onClick={() => setConfirmDelete(selected)} title="Delete role" className="p-2 rounded hover:bg-red-50 text-red-500"><Trash2 size={15} /></button>
                  )}
                </div>
              </div>

              {locked ? (
                <p className="px-4 py-3 text-sm text-gray-500 bg-gray-50 border-b border-gray-200 flex items-center gap-2">
                  <Lock size={14} /> {selected.name} always has every page, including the locked ones. It cannot be changed.
                </p>
              ) : (
                <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 bg-gray-50 border-b border-gray-200 text-sm">
                  <span className="text-gray-500 mr-1">Quick set:</span>
                  <button type="button" onClick={() => setAll('view')} className="px-2.5 py-1 rounded-md border border-gray-200 bg-white hover:bg-gray-100">See all</button>
                  <button type="button" onClick={() => setAll('edit')} className="px-2.5 py-1 rounded-md border border-gray-200 bg-white hover:bg-gray-100">Edit all</button>
                  <button type="button" onClick={() => setAll('clear')} className="px-2.5 py-1 rounded-md border border-gray-200 bg-white hover:bg-gray-100">Clear</button>
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-white">
                    <tr className="border-b border-gray-200">
                      <th className="px-4 py-2.5 text-left font-semibold text-gray-600">Page</th>
                      <th className="px-4 py-2.5 text-center font-semibold text-gray-600 w-20">See</th>
                      <th className="px-4 py-2.5 text-center font-semibold text-gray-600 w-20">Edit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groups.map((g) => [
                      <tr key={g.group} className="bg-gray-50/60 border-b border-gray-100">
                        <td colSpan={3} className="px-4 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500">{g.group}</td>
                      </tr>,
                      ...g.pages.map((p) => {
                        const level = locked ? p.levels[p.levels.length - 1] : draft[p.key];
                        const hasEdit = p.levels.includes('edit');
                        return (
                          <tr key={p.key} className="border-b border-gray-100 hover:bg-gray-50">
                            <td className="px-4 py-2.5">
                              <p className="font-medium text-gray-900">{p.label}</p>
                              <p className="text-xs text-gray-500">{p.description}</p>
                            </td>
                            <td className="px-4 py-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={!!level}
                                disabled={locked}
                                onChange={() => toggleSee(p)}
                                aria-label={`${selected.name}: see ${p.label}`}
                                className="w-4 h-4 accent-[#c1121f] cursor-pointer disabled:cursor-not-allowed"
                              />
                            </td>
                            <td className="px-4 py-2.5 text-center">
                              {hasEdit ? (
                                <input
                                  type="checkbox"
                                  checked={level === 'edit'}
                                  disabled={locked}
                                  onChange={() => toggleEdit(p)}
                                  aria-label={`${selected.name}: edit ${p.label}`}
                                  className="w-4 h-4 accent-[#003049] cursor-pointer disabled:cursor-not-allowed"
                                />
                              ) : <span className="text-[11px] text-gray-400">read-only page</span>}
                            </td>
                          </tr>
                        );
                      }),
                      ...g.locked.map((p) => (
                        <tr key={p.key} className="border-b border-gray-100 text-gray-400" title="Admin and Owner only">
                          <td className="px-4 py-2.5">
                            <p className="font-medium flex items-center gap-1.5"><Lock size={12} />{p.label}</p>
                            <p className="text-xs">Admin &amp; Owner only</p>
                          </td>
                          <td className="px-4 py-2.5 text-center"><input type="checkbox" checked={locked} disabled readOnly aria-label={`${p.label} (Admin and Owner only)`} className="w-4 h-4" /></td>
                          <td className="px-4 py-2.5 text-center"><input type="checkbox" checked={locked} disabled readOnly aria-label={`${p.label} (Admin and Owner only)`} className="w-4 h-4" /></td>
                        </tr>
                      )),
                    ])}
                    <tr className="border-b border-gray-100 text-gray-500">
                      <td className="px-4 py-2.5">
                        <p className="font-medium">Dashboard</p>
                        <p className="text-xs text-gray-400">Everyone — each section shows only if the person can see the page it links to</p>
                      </td>
                      <td className="px-4 py-2.5 text-center"><input type="checkbox" checked disabled readOnly aria-label="Dashboard (everyone)" className="w-4 h-4" /></td>
                      <td className="px-4 py-2.5" />
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-gray-200">
                <p className="text-xs text-gray-400">
                  {selected.updated_at ? `Last updated by ${selected.updated_by_name || '—'}, ${formatDateTime(selected.updated_at)}` : 'Not changed since it was set up'}
                </p>
                {!locked && (
                  <div className="flex items-center gap-2">
                    {dirty && <span className="text-xs text-amber-600">Unsaved changes</span>}
                    <Button variant="ghost" disabled={!dirty || saving} onClick={() => setDraftState({ key: '', pages: {} })}>Discard</Button>
                    <Button disabled={!dirty} loading={saving} onClick={save}>Save changes</Button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <Modal isOpen={!!roleModal} onClose={() => setRoleModal(null)} title={roleModal === 'add' ? 'Add role' : `Edit ${roleModal?.name || ''}`} size="sm">
        <form onSubmit={saveRole} className="space-y-4">
          <div>
            <label htmlFor="role-name" className="block text-sm font-medium text-gray-700 mb-1">Name</label>
            <input
              id="role-name"
              value={roleForm.name}
              maxLength={ROLE_NAME_MAX}
              disabled={roleModal !== 'add' && roleModal?.is_system}
              onChange={(e) => setRoleForm((f) => ({ ...f, name: e.target.value }))}
              className={`${inputCls} disabled:bg-gray-50 disabled:text-gray-500`}
              placeholder="e.g. Warehouse Staff"
            />
            {roleModal !== 'add' && roleModal?.is_system && <p className="text-xs text-gray-400 mt-1">A system role keeps its name.</p>}
          </div>
          <div>
            <label htmlFor="role-description" className="block text-sm font-medium text-gray-700 mb-1">Description <span className="text-gray-400 font-normal">(optional)</span></label>
            <textarea
              id="role-description"
              rows={2}
              maxLength={DESCRIPTION_MAX}
              value={roleForm.description}
              onChange={(e) => setRoleForm((f) => ({ ...f, description: e.target.value }))}
              className={inputCls}
              placeholder="Who this role is for — shown on the Users form"
            />
          </div>
          {roleForm.name && roleFormError && <p className="text-xs text-red-500">{roleFormError}</p>}
          {roleModal === 'add' && <p className="text-xs text-gray-400">A new role starts with no pages. Tick them after it is created.</p>}
          <div className="flex gap-3 justify-end">
            <Button variant="ghost" type="button" onClick={() => setRoleModal(null)}>Cancel</Button>
            <Button type="submit" loading={saving} disabled={!!roleFormError}>{roleModal === 'add' ? 'Create role' : 'Save'}</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        onConfirm={doDelete}
        title="Delete role"
        message={confirmDelete?.user_count
          ? `${confirmDelete.name} is held by ${confirmDelete.user_count} active user${confirmDelete.user_count === 1 ? '' : 's'}. Take it off them on Users first.`
          : `Delete ${confirmDelete?.name}? Its page settings go with it.`}
        confirmLabel="Delete"
        loading={saving}
      />
    </AppShell>
  );
}
