import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Plus, Pencil, Power } from 'lucide-react';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { HistoryButton } from '../../components/shared/HistoryDrawer';
import { useRBAC } from '../../hooks/useRBAC';
import { PAGE } from '../../utils/permissions';
import { formatDateTime } from '../../utils/formatters';
import { sortByText } from '../../utils/sort';
import { listFloors, createFloor, updateFloor, deleteFloor } from '../../api/floors.api';
import { listWarehouses } from '../../api/warehouses.api';

const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 focus:border-[#c1121f]';
const thCls = 'px-4 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide';

const EMPTY_FORM = { name: '', warehouse_id: '' };
const WAREHOUSE_REQUIRED = 'Warehouse is required';

/**
 * The floors master (migrations 098, 109) -- where Barcode Station stock is:
 * the floor a scanner picks on the Stock count tab, and so the floor each pack
 * was last scanned on.
 *
 * Every floor is in a warehouse (109, client 2026-12-16): a pack's warehouse is
 * its floor's, which is how the Stock value tab totals rupees per warehouse.
 * The server requires one on a new floor and on any edit that leaves a floor
 * active. A floor 109 could not place shows "No warehouse" until it is set.
 * Deactivating keeps past scans pointing at the floor; it only drops out of
 * the station's picker.
 */
export default function FloorsTab() {
  // Add / edit / deactivate: edit on Purchase Config (111).
  const canEdit = useRBAC().canEditPage(PAGE.PURCHASE_CONFIG);
  const [rows, setRows] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null); // 'add' | { type: 'edit', row }
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDeactivate, setConfirmDeactivate] = useState(null);
  const [toggling, setToggling] = useState(false);

  // State is only set in the promise callbacks, so the mount effect can call
  // this directly. `load` adds the synchronous loading flag for later fetches.
  const fetchData = useCallback(() => Promise.all([listFloors(), listWarehouses()])
    .then(([floors, whs]) => { setRows(floors); setWarehouses(whs); })
    .catch((err) => toast.error(err.response?.data?.message || 'Could not load floors'))
    .finally(() => setLoading(false)), []);
  const load = () => { setLoading(true); return fetchData(); };

  useEffect(() => { fetchData(); }, [fetchData]);

  // Active warehouses, plus the one an edited floor already has (even if it
  // has since been retired), so the select never silently blanks it.
  const warehouseOptions = (current) => sortByText(
    warehouses.filter((w) => w.is_active || Number(w.id) === Number(current)),
    (w) => w.name,
  );

  const openAdd = () => { setForm(EMPTY_FORM); setFormError(''); setModal('add'); };
  const openEdit = (row) => {
    setForm({ name: row.name, warehouse_id: row.warehouse_id == null ? '' : String(row.warehouse_id) });
    setFormError('');
    setModal({ type: 'edit', row });
  };

  const handleSave = async (e) => {
    e.preventDefault();
    const name = form.name.trim();
    if (!name) { setFormError('Floor name is required'); return; }
    if (!form.warehouse_id) { setFormError(WAREHOUSE_REQUIRED); return; }
    const payload = { name, warehouse_id: Number(form.warehouse_id) };
    setSaving(true);
    setFormError('');
    try {
      if (modal === 'add') {
        await createFloor(payload);
        toast.success(`${name} added`);
      } else {
        await updateFloor(modal.row.id, payload);
        toast.success('Floor updated');
      }
      setModal(null);
      load();
    } catch (err) {
      const message = err.response?.data?.message || 'Save failed';
      if (err.response?.status === 409 || err.response?.status === 400) setFormError(message);
      else toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const setActive = async (row, active) => {
    if (active && row.warehouse_id == null) {
      // Reactivating needs a warehouse -- ask for it in the edit form.
      openEdit(row);
      setFormError('Pick its warehouse to reactivate this floor');
      return;
    }
    setToggling(true);
    try {
      if (active) await updateFloor(row.id, { is_active: true });
      else await deleteFloor(row.id);
      toast.success(active ? `${row.name} reactivated` : `${row.name} deactivated`);
      setConfirmDeactivate(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Update failed');
    } finally {
      setToggling(false);
    }
  };

  return (
    <>
      <div className="flex justify-between items-center gap-3 mb-3">
        <p className="text-sm text-gray-500">
          Where Barcode Station stock is — the floor each pack was last scanned on. Each floor is in a warehouse, which is
          how the Stock page totals stock value per warehouse.
        </p>
        {canEdit && <Button size="sm" onClick={openAdd}><Plus size={15} />Add Floor</Button>}
      </div>

      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className={thCls}>Name</th>
                <th className={thCls}>Warehouse</th>
                <th className={thCls}>Status</th>
                <th className={thCls}>Last Updated</th>
                <th className={thCls}>Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading && [...Array(3)].map((_, i) => (
                <tr key={`sk-${i}`}>
                  {[...Array(5)].map((__, j) => (
                    <td key={j} className="px-4 py-3"><div className="h-4 bg-gray-100 rounded animate-pulse" /></td>
                  ))}
                </tr>
              ))}

              {!loading && rows.map((row) => (
                <tr key={row.id} className={row.is_active ? '' : 'opacity-50'}>
                  <td className="px-4 py-2 font-medium text-[#003049]">{row.name}</td>
                  <td className="px-4 py-2">
                    {row.warehouse_name
                      ? <span className="text-gray-700">{row.warehouse_name}</span>
                      : <Badge color="orange">No warehouse</Badge>}
                  </td>
                  <td className="px-4 py-2">
                    <Badge color={row.is_active ? 'green' : 'gray'}>{row.is_active ? 'Active' : 'Inactive'}</Badge>
                  </td>
                  <td className="px-4 py-2">
                    <div className="text-gray-600">{row.updated_by_name || '—'}</div>
                    <div className="text-[11px] text-gray-400">{formatDateTime(row.updated_at)}</div>
                  </td>
                  <td className="px-4 py-2">
                    <div className="flex items-center gap-1">
                      {canEdit && (
                        <>
                        <button type="button" onClick={() => openEdit(row)} title="Edit" className="p-1.5 rounded hover:bg-gray-100 text-gray-500">
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => (row.is_active ? setConfirmDeactivate(row) : setActive(row, true))}
                          disabled={toggling}
                          title={row.is_active ? 'Deactivate' : 'Reactivate'}
                          className={`p-1.5 rounded disabled:opacity-40 ${row.is_active ? 'hover:bg-red-50 text-red-500' : 'hover:bg-green-50 text-green-600'}`}
                        >
                          <Power size={14} />
                        </button>
                        </>
                      )}
                      <HistoryButton entityType="floor" entityId={row.id} title={`${row.name} history`} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!loading && rows.length === 0 && <p className="text-center text-gray-400 py-8">No floors yet.</p>}
      </div>

      <Modal isOpen={!!modal} onClose={() => setModal(null)} title={modal === 'add' ? 'Add Floor' : 'Edit Floor'}>
        <form onSubmit={handleSave} className="space-y-4" noValidate>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">
              Name <span className="text-red-500">*</span>
            </label>
            <input
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              className={inputCls}
              maxLength={60}
              autoFocus
            />
            <p className="mt-1 text-[11px] text-gray-400">What the scanner picks on the station, e.g. Panchal Ground Floor.</p>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">
              Warehouse <span className="text-red-500">*</span>
            </label>
            <select
              value={form.warehouse_id}
              onChange={(e) => setForm((f) => ({ ...f, warehouse_id: e.target.value }))}
              className={inputCls}
            >
              <option value="">Select a warehouse</option>
              {warehouseOptions(form.warehouse_id).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
            <p className="mt-1 text-[11px] text-gray-400">Packs scanned on this floor count towards this warehouse&apos;s stock value.</p>
          </div>

          {formError && <p className="text-xs text-red-600">{formError}</p>}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setModal(null)}>Cancel</Button>
            <Button type="submit" loading={saving}>Save</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={!!confirmDeactivate}
        onClose={() => setConfirmDeactivate(null)}
        onConfirm={() => setActive(confirmDeactivate, false)}
        title="Deactivate floor"
        message={`Deactivate "${confirmDeactivate?.name}"? It leaves the station's floor picker. Packs last scanned there keep it as their location.`}
        confirmLabel="Deactivate"
        loading={toggling}
      />
    </>
  );
}
