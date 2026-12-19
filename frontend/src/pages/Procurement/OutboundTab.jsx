import { useEffect, useState, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { AlertTriangle, CheckCircle2, History, Undo2, Download } from 'lucide-react';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { useRBAC } from '../../hooks/useRBAC';
import { PAGE } from '../../utils/permissions';
import { useSessionState, hasSessionState } from '../../hooks/useSessionState';
import { formatDateTime } from '../../utils/formatters';
import {
  getOutboundDefaults, getOutboundRequirements, getOutboundVendorCounts,
  markPackagingOrdered, listPackagingBatches, undoPackagingBatch,
} from '../../api/procurement.api';
import { listVendors } from '../../api/vendors.api';
import { isValidDateString } from '../../utils/dateValidation';

const isoLocal = (d) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};
const todayISO = () => isoLocal(new Date());

const EMPTY = { pos: [], articles: [], po_count: 0, unmapped_line_count: 0, unmapped_samples: [] };

// Copy that differs between the two kinds this component serves. Everything
// else — the matrix, the vendor tabs, marking ordered, the history drawer — is
// identical, which is why Packaging Material and Barcode are one component
// rendered twice rather than two near-duplicate files.
const KIND_COPY = {
  packaging: {
    noun: 'packaging',
    articlesLabel: 'packaging products',
    requirementHint: 'Add the missing vendor mapping, or add Packaging Product requirements to the SKU.',
    sheetName: 'Packaging Procurement',
  },
  barcode: {
    noun: 'barcode',
    articlesLabel: 'barcodes',
    requirementHint: 'Add the missing vendor mapping, or add Barcode requirements to the SKU.',
    sheetName: 'Barcode Procurement',
  },
};

// Same vendor tabs as Inbound — the point of this tab is to check, PO by PO,
// packaging/barcode status for the same inbound POs the Raw Material tab shows.
//
// Session keys are namespaced by `kind` so the two tabs keep independent date
// filters and vendor selections instead of stomping on each other.
export default function OutboundTab({ kind = 'packaging' }) {
  const canEdit = useRBAC().canEditPage(PAGE.PROCUREMENT);
  const copy = KIND_COPY[kind];

  const [data, setData] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useSessionState(`procurement.${kind}.filters`, { po_date_from: '', po_date_to: '' });
  const seeded = useRef(hasSessionState(`procurement.${kind}.filters`));

  const ALL_TAB = { key: 'All', label: 'All' };
  const [vendorTabs, setVendorTabs] = useState([ALL_TAB]);
  const [vendorTab, setVendorTab] = useSessionState(`procurement.${kind}.vendorTab`, 'All');
  const [vendorCounts, setVendorCounts] = useState({});
  const [confirmMark, setConfirmMark] = useState(false);
  const [marking, setMarking] = useState(false);
  const [selected, setSelected] = useState(new Set()); // po_ids checked for marking

  const [historyOpen, setHistoryOpen] = useState(false);
  const [batches, setBatches] = useState([]);
  const [batchesLoading, setBatchesLoading] = useState(false);
  const [undoingId, setUndoingId] = useState(null);

  const load = useCallback((f, vendor) => {
    setLoading(true);
    const params = { kind };
    if (f.po_date_from) params.po_date_from = f.po_date_from;
    if (f.po_date_to) params.po_date_to = f.po_date_to;
    if (vendor && vendor !== 'All') params.vendor = vendor;
    return getOutboundRequirements(params)
      .then((d) => {
        setData(d);
        setSelected(new Set());
      })
      .catch(() => toast.error(`Failed to load ${copy.noun} requirements`))
      .finally(() => setLoading(false));
  }, [kind, copy.noun]);

  useEffect(() => {
    listVendors()
      .then(rows => setVendorTabs([ALL_TAB, ...rows.filter(v => v.is_active).map(v => ({ key: v.name, label: v.name }))]))
      .catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const loadCounts = useCallback((f) => {
    const params = { kind };
    if (f.po_date_from) params.po_date_from = f.po_date_from;
    if (f.po_date_to) params.po_date_to = f.po_date_to;
    return getOutboundVendorCounts(params)
      .then(res => setVendorCounts(res.counts || {}))
      .catch(() => {});
  }, [kind]);

  useEffect(() => {
    if (seeded.current) {
      loadCounts(filters);
      load(filters, vendorTab);
      return;
    }
    getOutboundDefaults(kind)
      .then(d => {
        const f = { po_date_from: d.po_date_from || '', po_date_to: todayISO() };
        setFilters(f);
        loadCounts(f);
        return load(f, 'All');
      })
      .catch(() => { const f = { po_date_from: '', po_date_to: todayISO() }; setFilters(f); loadCounts(f); load(f, 'All'); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, loadCounts]);

  const notOrderedPos = data.pos.filter(p => !p.ordered);
  const allSelected = notOrderedPos.length > 0 && notOrderedPos.every(p => selected.has(p.po_id));
  const toggleSelectAll = () =>
    setSelected(allSelected ? new Set() : new Set(notOrderedPos.map(p => p.po_id)));
  const toggleSelect = (poId) =>
    setSelected(prev => { const n = new Set(prev); n.has(poId) ? n.delete(poId) : n.add(poId); return n; });

  const applyFilters = () => { load(filters, vendorTab); loadCounts(filters); };
  const clearFilters = () => { const f = { po_date_from: '', po_date_to: '' }; setFilters(f); load(f, vendorTab); loadCounts(f); };
  const switchTab = (key) => { setVendorTab(key); load(filters, key); };

  const loadBatches = () => {
    setBatchesLoading(true);
    listPackagingBatches(kind)
      .then(setBatches)
      .catch(() => toast.error('Failed to load history'))
      .finally(() => setBatchesLoading(false));
  };
  const openHistory = () => { setHistoryOpen(true); loadBatches(); };

  const doMark = async () => {
    if (filters.po_date_from && !isValidDateString(filters.po_date_from)) {
      return toast.error('From date has an invalid year');
    }
    if (filters.po_date_to && !isValidDateString(filters.po_date_to)) {
      return toast.error('To date has an invalid year');
    }
    setMarking(true);
    try {
      const r = await markPackagingOrdered({
        kind,
        po_ids: [...selected],
        po_date_from: filters.po_date_from || undefined,
        po_date_to: filters.po_date_to || undefined,
        vendor: vendorTab !== 'All' ? vendorTab : undefined,
      });
      toast.success(`Marked ${r.po_count} PO${r.po_count !== 1 ? 's' : ''} as ${copy.noun}-ordered`);
      setConfirmMark(false);
      load(filters, vendorTab);
      loadCounts(filters);
    } catch (err) {
      toast.error(err.response?.data?.message || `Failed to mark as ${copy.noun}-ordered`);
    } finally { setMarking(false); }
  };

  const doUndo = async (batch) => {
    setUndoingId(batch.id);
    try {
      const r = await undoPackagingBatch(batch.id, kind);
      toast.success(`Returned ${r.po_count} PO${r.po_count !== 1 ? 's' : ''} to pending`);
      loadBatches();
      load(filters, vendorTab);
      loadCounts(filters);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Undo failed');
    } finally { setUndoingId(null); }
  };

  const exportXLSX = () => {
    const { pos, articles } = data;
    if (!articles.length) { toast('Nothing to export'); return; }
    const header = ['Category', 'Item Name', 'Variant', 'Total Required', ...pos.map(p => `${p.po_id} · ${p.po_date || '—'} · ${p.vendor}${p.ordered ? ` (${copy.noun}-ordered)` : ''}`)];
    const body = articles.map(a => [
      a.category,
      a.item_name,
      a.variant || '',
      a.total_required_qty,
      ...pos.map(p => a.quantities[p.po_id] || 0),
    ]);
    const ws = XLSX.utils.aoa_to_sheet([header, ...body]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, copy.sheetName);
    const from = filters.po_date_from || 'all';
    const to = filters.po_date_to || 'all';
    const scope = vendorTab === 'All' ? 'all-vendors' : vendorTab.toLowerCase();
    XLSX.writeFile(wb, `procurement-${kind}-${scope}-${from}_${to}.xlsx`);
  };

  const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 focus:border-[#c1121f]';
  const { pos, articles } = data;

  const stickyName = 'md:sticky md:left-0 z-10 bg-white w-56 min-w-[14rem] max-w-[14rem]';
  const stickyTotal = 'md:sticky md:left-56 z-10 bg-white w-36 min-w-[9rem] max-w-[9rem]';
  const stickyNameHead = 'md:sticky md:left-0 z-20 bg-gray-50 w-56 min-w-[14rem] max-w-[14rem]';
  const stickyTotalHead = 'md:sticky md:left-56 z-20 bg-gray-50 w-36 min-w-[9rem] max-w-[9rem]';

  return (
    <>
      <div className="flex items-start justify-end mb-4 flex-wrap gap-3">
        <div className="flex gap-2">
          <Button variant="outline" onClick={exportXLSX} disabled={loading || articles.length === 0}><Download size={16} />Export</Button>
          <Button variant="outline" onClick={openHistory}><History size={16} />Ordered history</Button>
        </div>
      </div>

      {/* Vendor tabs: All (master) + one per vendor — same tab set as Inbound */}
      <div className="flex gap-1 mb-4 border-b border-gray-200 overflow-x-auto">
        {vendorTabs.map(t => (
          <button
            key={t.key}
            type="button"
            onClick={() => switchTab(t.key)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors whitespace-nowrap ${
              vendorTab === t.key
                ? 'border-[#c1121f] text-[#c1121f]'
                : 'border-transparent text-gray-500 hover:text-[#003049]'
            }`}
          >
            {t.label} <span className="ml-1 text-gray-400">({vendorCounts[t.key] ?? 0})</span>
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="bg-white border border-gray-200 rounded-xl p-4 mb-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full sm:w-44">
            <label className="block text-xs font-medium text-gray-600 mb-1">PO Date From</label>
            <input type="date" value={filters.po_date_from} onChange={e => setFilters(f => ({ ...f, po_date_from: e.target.value }))} className={inputCls} />
          </div>
          <div className="w-full sm:w-44">
            <label className="block text-xs font-medium text-gray-600 mb-1">PO Date To</label>
            <input type="date" value={filters.po_date_to} onChange={e => setFilters(f => ({ ...f, po_date_to: e.target.value }))} className={inputCls} />
          </div>
          <Button variant="outline" onClick={applyFilters}>Apply</Button>
          <Button variant="ghost" onClick={clearFilters}>Clear</Button>
          <div className="ml-auto flex items-end">
            {canEdit && (
              <Button onClick={() => setConfirmMark(true)} disabled={loading || selected.size === 0}>
                <CheckCircle2 size={16} />Mark as ordered
              </Button>
            )}
          </div>
        </div>
        <div className="mt-3 pt-3 border-t border-gray-100 text-sm text-gray-600">
          <span className="font-semibold text-[#003049]">{pos.length}</span> PO{pos.length !== 1 ? 's' : ''} in range
          <span className="text-gray-400"> · </span>
          <span className="font-semibold text-[#003049]">{data.po_count}</span> still to order
          <span className="text-gray-400"> · </span>
          <span className="font-semibold text-[#003049]">{selected.size}</span> selected
        </div>
      </div>

      {/* Unmapped warning */}
      {data.unmapped_line_count > 0 && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <div>
            <span className="font-medium">{data.unmapped_line_count} PO line{data.unmapped_line_count !== 1 ? 's' : ''}</span> couldn&apos;t be matched to a SKU with {copy.noun} requirements and {data.unmapped_line_count !== 1 ? 'are' : 'is'} not counted below. {copy.requirementHint}
            {data.unmapped_samples?.length > 0 && (
              <details className="mt-2">
                <summary className="cursor-pointer text-xs font-medium text-amber-800 hover:underline">Show details</summary>
                <div className="mt-2 overflow-x-auto rounded-lg border border-amber-200 bg-white">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-amber-100/60 text-amber-900">
                        <th className="px-2 py-1.5 text-left font-semibold">Vendor</th>
                        <th className="px-2 py-1.5 text-left font-semibold">Item Code/EAN</th>
                        <th className="px-2 py-1.5 text-left font-semibold">PO ID</th>
                        <th className="px-2 py-1.5 text-left font-semibold">Vendor PO No</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.unmapped_samples.map((s, i) => (
                        <tr key={i} className="border-t border-amber-100">
                          <td className="px-2 py-1.5 text-gray-700">{s.vendor}</td>
                          <td className="px-2 py-1.5 font-mono text-gray-800">{s.item_code}</td>
                          <td className="px-2 py-1.5">
                            <Link to={`/purchase-orders/${s.po_id}`} className="font-mono font-semibold text-[#c1121f] hover:underline">{s.po_id}</Link>
                          </td>
                          <td className="px-2 py-1.5 font-mono text-gray-600">{s.vendor_po_id || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {data.unmapped_samples.length >= 50 && (
                  <p className="mt-1 text-xs text-amber-700">Showing the first 50 unmatched lines — narrow the date range to see the rest.</p>
                )}
              </details>
            )}
          </div>
        </div>
      )}

      {/* Matrix */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="overflow-auto max-h-[70vh]">
          <table className="text-sm border-separate border-spacing-0">
            <thead>
              {canEdit && (
                <tr className="bg-gray-50">
                  <th className={`${stickyNameHead} px-4 py-2 text-left font-medium text-gray-600 border-b border-r border-gray-200 w-56`}>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={toggleSelectAll}
                        disabled={notOrderedPos.length === 0}
                        className="accent-[#c1121f]"
                      />
                      <span className="text-xs">Select all</span>
                    </label>
                  </th>
                  <th className={`${stickyTotalHead} px-4 py-2 border-b border-r border-gray-200 w-36`} />
                  {pos.map(p => (
                    <th
                      key={p.po_id}
                      className={`px-3 py-2 text-center border-b border-gray-200 ${p.ordered ? 'bg-green-100' : ''}`}
                    >
                      {!p.ordered && (
                        <input
                          type="checkbox"
                          checked={selected.has(p.po_id)}
                          onChange={() => toggleSelect(p.po_id)}
                          title={`Select ${p.po_id}`}
                          className="accent-[#c1121f]"
                        />
                      )}
                    </th>
                  ))}
                </tr>
              )}
              <tr className="bg-gray-50">
                <th className={`${stickyNameHead} px-4 py-3 text-left font-semibold text-gray-600 border-b border-r border-gray-200 w-56`}>Article</th>
                <th className={`${stickyTotalHead} px-4 py-3 text-left font-semibold text-gray-600 border-b border-r border-gray-200 w-36`}>Total Required</th>
                {pos.map(p => (
                  <th
                    key={p.po_id}
                    className={`px-3 py-2 text-left font-semibold border-b border-gray-200 whitespace-nowrap ${p.ordered ? 'bg-green-100 text-green-800' : 'text-gray-600'}`}
                  >
                    <div className="font-mono">{p.po_id}</div>
                    <div className="text-[11px] font-normal opacity-70">{p.po_date || '—'} · {p.vendor}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                [...Array(5)].map((_, i) => (
                  <tr key={i}><td colSpan={2 + pos.length} className="px-4 py-3"><div className="h-4 bg-gray-100 rounded animate-pulse" /></td></tr>
                ))
              ) : articles.map(a => (
                <tr key={a.packaging_raw_material_id} className="hover:bg-gray-50">
                  <td className={`${stickyName} px-4 py-2.5 font-medium text-gray-900 border-b border-r border-gray-100`}>
                    <div>{a.item_name}{a.variant ? ` · ${a.variant}` : ''}</div>
                    <div className="text-[11px] font-normal text-gray-400">{a.category}</div>
                  </td>
                  <td className={`${stickyTotal} px-4 py-2.5 font-semibold text-gray-800 border-b border-r border-gray-100`}>{Number(a.total_required_qty).toLocaleString('en-IN')}</td>
                  {pos.map(p => {
                    const q = a.quantities[p.po_id] || 0;
                    return (
                      <td key={p.po_id} className={`px-3 py-2.5 border-b border-gray-100 ${p.ordered ? 'bg-green-50/60' : ''} ${q ? 'text-gray-800' : 'text-gray-300'}`}>
                        {Number(q).toLocaleString('en-IN')}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && articles.length === 0 && (
            <p className="text-center text-gray-400 py-8">No {copy.articlesLabel} yet — add them under Configurations → Packaging Items.</p>
          )}
          {!loading && articles.length > 0 && pos.length === 0 && (
            <p className="text-center text-gray-400 py-8">No POs in the selected date range.</p>
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmMark}
        onClose={() => setConfirmMark(false)}
        onConfirm={doMark}
        title={`Mark POs as ${copy.noun}-ordered`}
        message={`Mark ${selected.size} selected PO${selected.size !== 1 ? 's' : ''} as ${copy.noun}-ordered? They'll drop out of the Total (and the default view next time). This is tracked separately from raw-material and ${kind === 'packaging' ? 'barcode' : 'packaging'} ordering. You can undo this from Ordered history.`}
        confirmLabel="Mark as ordered"
        loading={marking}
      />

      <Modal isOpen={historyOpen} onClose={() => setHistoryOpen(false)} title="Ordered history" size="lg">
        {batchesLoading ? (
          <div className="space-y-2">{[...Array(3)].map((_, i) => <div key={i} className="h-10 bg-gray-100 rounded animate-pulse" />)}</div>
        ) : batches.length === 0 ? (
          <p className="text-center text-gray-400 py-6">No batches marked as ordered yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200">
                  <th className="px-3 py-2 text-left font-semibold text-gray-600">When</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-600">PO Date Range</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-600">POs</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-600">By</th>
                  {canEdit && <th className="px-3 py-2" />}
                </tr>
              </thead>
              <tbody>
                {batches.map(b => (
                  <tr key={b.id} className="border-b border-gray-100">
                    <td className="px-3 py-2 whitespace-nowrap text-gray-700">{formatDateTime(b.created_at)}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-gray-600">{b.po_date_from || '…'} – {b.po_date_to || '…'}</td>
                    <td className="px-3 py-2 font-semibold text-gray-800">{b.po_count}</td>
                    <td className="px-3 py-2 text-gray-600">{b.created_by_name || '—'}</td>
                    {canEdit && (
                      <td className="px-3 py-2 text-right">
                        <button
                          onClick={() => doUndo(b)}
                          disabled={undoingId === b.id}
                          className="inline-flex items-center gap-1 text-sm text-[#c1121f] hover:underline disabled:opacity-40"
                        >
                          <Undo2 size={14} />Undo
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>
    </>
  );
}
