import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { HistoryButton } from '../../components/shared/HistoryDrawer';
import { useRBAC } from '../../hooks/useRBAC';
import { useSessionState } from '../../hooks/useSessionState';
import { PAGE } from '../../utils/permissions';
import { formatDate } from '../../utils/formatters';
import { sortByText } from '../../utils/sort';
import { SECTIONS, minStockError } from '../../utils/stockStatus';
import { getStockSetup, saveStockLinks, updateStockMinimum } from '../../api/stockSetup.api';
import { fmt, qty, toastMessage } from '../StockStatus/stockStatusHelpers';

/**
 * STOCK SETUP (migration 114, client 2026-12-20) -- what Stocks -> Stock
 * Status reads, kept off that page ("not configurable there", "the linking
 * part should be on a separate page"). Purchase Config's own See / Edit.
 *
 *   Link articles  which raw product each stickered Raw Material article
 *                  counts as. The SKU recipes count raw products (WB, Ankle
 *                  Socks - Black ...), the stickers name articles; until an
 *                  article is linked its stock is not set against demand. The
 *                  server pre-fills a suggestion from the names and the SKU
 *                  descriptions, and nothing is saved until someone presses
 *                  Save. Only Raw Material articles in dozens or pieces can
 *                  link (rawLinkError on the server).
 *   Minimums       the minimum to keep after open POs, per raw product (in
 *                  pieces) and per article (in its own unit). Blank = none.
 */

const PANELS = [
  { key: 'links', label: 'Link articles' },
  { key: 'minimums', label: 'Minimums' },
];

const LINK_FILTERS = [
  { key: 'unlinked', label: 'Not linked' },
  { key: 'linked', label: 'Linked' },
  { key: 'all', label: 'All' },
];

const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30';
const thCls = 'px-4 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide';

const chipCls = (active) => `px-3 py-1.5 rounded-full border text-sm font-medium flex items-center gap-2 transition-colors ${
  active ? 'bg-[#003049] text-white border-[#003049]' : 'bg-white text-gray-600 border-gray-200 hover:border-[#003049]'
}`;

export default function StockSetupTab() {
  const canEdit = useRBAC().canEditPage(PAGE.PURCHASE_CONFIG);
  const [data, setData] = useState(null);
  // Bumped on every load, so the Link articles form starts afresh from the
  // saved links (and the new suggestions) after a save.
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [panel, setPanel] = useSessionState('purchaseConfig.stockSetup.section', 'links');

  // State is only set in the promise callbacks, so the mount effect can call
  // this directly. `load` adds the synchronous loading flag for later fetches.
  const fetchData = useCallback(() => getStockSetup()
    .then((d) => { setData(d); setVersion((v) => v + 1); })
    .catch((err) => toast.error(toastMessage(err, 'Could not load the stock setup')))
    .finally(() => setLoading(false)), []);
  const load = () => { setLoading(true); return fetchData(); };
  useEffect(() => { fetchData(); }, [fetchData]);

  const unlinkedCount = (data?.links || []).filter((a) => a.raw_product_id == null).length;
  const minimumsSet = (data?.minimums || []).filter((m) => m.min_stock != null).length;

  // A saved minimum changes only that row.
  const onMinimumSaved = (row, min) => setData((d) => ({
    ...d,
    minimums: d.minimums.map((m) => (m.kind === row.kind && m.id === row.id ? { ...m, min_stock: min } : m)),
  }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {PANELS.map((p) => (
            <button key={p.key} type="button" onClick={() => setPanel(p.key)} className={chipCls(panel === p.key)}>
              {p.label}
              {p.key === 'links' && unlinkedCount > 0 && <Badge color="orange">{unlinkedCount} not linked</Badge>}
              {p.key === 'minimums' && data && <span className={`text-xs ${panel === p.key ? 'text-white/70' : 'text-gray-400'}`}>{minimumsSet} set</span>}
            </button>
          ))}
        </div>
        <p className="text-xs text-gray-500">
          {data?.stock_date ? <>Stock shown is from the {formatDate(data.stock_date)} count.</> : data ? 'No count has finished yet.' : ' '}
          {!canEdit && data && <span className="ml-1">View only — changing these needs edit on Purchase Config.</span>}
        </p>
      </div>

      {loading && !data && (
        <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-4 bg-gray-100 rounded animate-pulse" />)}
        </div>
      )}

      {data && panel === 'links' && (
        <LinksPanel key={version} links={data.links} rawProducts={data.raw_products} canEdit={canEdit} onSaved={load} />
      )}
      {data && panel === 'minimums' && (
        <MinimumsPanel minimums={data.minimums} canEdit={canEdit} onSaved={onMinimumSaved} />
      )}
    </div>
  );
}

// ─────────────────────────────── Link articles ───────────────────────────────

const savedChoice = (a) => (a.raw_product_id == null ? '' : String(a.raw_product_id));
// What the select starts on: the saved link, else the server's suggestion.
const initialChoice = (a) => (a.raw_product_id != null
  ? String(a.raw_product_id)
  : a.suggested_raw_product_id != null ? String(a.suggested_raw_product_id) : '');

function LinksPanel({ links, rawProducts, canEdit, onSaved }) {
  const [filter, setFilter] = useSessionState('purchaseConfig.stockSetup.linkFilter', 'unlinked');
  const [search, setSearch] = useState('');
  const [choice, setChoice] = useState(() => Object.fromEntries(links.map((a) => [a.id, initialChoice(a)])));
  const [saving, setSaving] = useState(false);

  const options = useMemo(() => sortByText(rawProducts, (r) => r.name), [rawProducts]);
  const counts = {
    unlinked: links.filter((a) => a.raw_product_id == null).length,
    linked: links.filter((a) => a.raw_product_id != null).length,
    all: links.length,
  };
  const needle = search.trim().toLowerCase();
  const visible = links
    .filter((a) => filter === 'all' || (filter === 'linked' ? a.raw_product_id != null : a.raw_product_id == null))
    .filter((a) => !needle || `${a.label} ${a.raw_product_name || ''}`.toLowerCase().includes(needle));
  // Every row whose pick differs from what is saved -- a pre-filled suggestion
  // counts, so reviewing the list and pressing Save is all it takes.
  const changed = links.filter((a) => (choice[a.id] ?? '') !== savedChoice(a));

  const save = async () => {
    if (!changed.length) return;
    setSaving(true);
    try {
      const res = await saveStockLinks(changed.map((a) => ({ id: a.id, raw_product_id: choice[a.id] ? Number(choice[a.id]) : null })));
      toast.success(`${res.updated} article${res.updated !== 1 ? 's' : ''} updated`);
      onSaved();
    } catch (err) {
      toast.error(toastMessage(err, 'Could not save the links'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="bg-white rounded-xl border border-gray-200">
      <div className="flex flex-wrap items-end justify-between gap-3 p-4 border-b border-gray-100">
        <div className="space-y-2">
          <p className="text-sm text-gray-600">
            SKU recipes count raw products; the stickers name articles. Pick the raw product each article&apos;s stock counts as —
            suggestions are pre-filled from the names and SKU descriptions, so check each one.
          </p>
          <div className="flex flex-wrap gap-2">
            {LINK_FILTERS.map((f) => (
              <button key={f.key} type="button" onClick={() => setFilter(f.key)} className={chipCls(filter === f.key)}>
                {f.label}
                <span className={`text-xs ${filter === f.key ? 'text-white/70' : 'text-gray-400'}`}>{counts[f.key]}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block w-56">
            <span className="block text-xs font-medium text-gray-600 mb-1">Search</span>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Article or raw product" className={inputCls} />
          </label>
          {canEdit && (
            <>
              <Button
                variant="ghost"
                onClick={() => setChoice(Object.fromEntries(links.map((a) => [a.id, initialChoice(a)])))}
                disabled={saving || !changed.length}
              >
                Reset
              </Button>
              <Button onClick={save} loading={saving} disabled={!changed.length}>
                Save {changed.length || ''} change{changed.length !== 1 ? 's' : ''}
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className={thCls}>Article</th>
              <th className={`${thCls} text-right`}>Stock (last count)</th>
              <th className={`${thCls} w-80`}>Counts as</th>
              <th className={`${thCls} w-12`} />
            </tr>
          </thead>
          <tbody>
            {visible.map((a) => {
              const picked = choice[a.id] ?? '';
              const isSuggestion = a.raw_product_id == null && a.suggested_raw_product_id != null && picked === String(a.suggested_raw_product_id);
              const dirty = picked !== savedChoice(a);
              return (
                <tr key={a.id} className={`border-t border-gray-100 ${dirty ? 'bg-amber-50/40' : 'hover:bg-gray-50'}`}>
                  <td className="px-4 py-2">
                    <span className="block text-[#003049] font-medium">{a.label}</span>
                    <span className="block text-xs text-gray-400">{a.category}</span>
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums whitespace-nowrap">
                    {qty(a.qty, a.unit_metric)}
                    <span className="block text-xs text-gray-400">{fmt(a.packs)} pack{a.packs !== 1 ? 's' : ''}</span>
                  </td>
                  <td className="px-4 py-2">
                    {canEdit ? (
                      <div className="flex items-center gap-2">
                        <select
                          value={picked}
                          onChange={(e) => setChoice((c) => ({ ...c, [a.id]: e.target.value }))}
                          className={`w-full px-2 py-1.5 border rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 ${
                            picked ? 'border-gray-200' : 'border-dashed border-gray-300 text-gray-400'
                          }`}
                        >
                          <option value="">— Not linked —</option>
                          {options.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}
                        </select>
                        {isSuggestion && <Badge color="blue">Suggested</Badge>}
                      </div>
                    ) : (
                      a.raw_product_name || <span className="text-gray-300">Not linked</span>
                    )}
                  </td>
                  <td className="px-4 py-2">
                    <HistoryButton entityType="packaging_raw_material" entityId={a.id} title={`History — ${a.label}`} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!visible.length && (
          <p className="text-center text-sm text-gray-500 py-10">
            {needle ? 'Nothing matches the search.' : filter === 'unlinked' ? 'Every stickered Raw Material article is linked.' : 'Nothing here yet.'}
          </p>
        )}
      </div>
    </section>
  );
}

// ───────────────────────────────── Minimums ─────────────────────────────────

const minKey = (m) => `${m.kind}:${m.id}`;

function MinimumsPanel({ minimums, canEdit, onSaved }) {
  const [section, setSection] = useSessionState('purchaseConfig.stockSetup.minSection', 'raw');
  const [search, setSearch] = useState('');

  const needle = search.trim().toLowerCase();
  const visible = minimums
    .filter((m) => m.section === section)
    .filter((m) => !needle || `${m.label} ${m.category || ''}`.toLowerCase().includes(needle));

  return (
    <section className="bg-white rounded-xl border border-gray-200">
      <div className="flex flex-wrap items-end justify-between gap-3 p-4 border-b border-gray-100">
        <div className="space-y-2">
          <p className="text-sm text-gray-600">
            The stock to keep after open POs. Below it, Stock Status shows <span className="font-medium">Below minimum</span>.
            Raw products are in pieces; everything else in the article&apos;s own unit. Leave it blank for none.
          </p>
          <div className="flex flex-wrap gap-2">
            {SECTIONS.map((s) => {
              const list = minimums.filter((m) => m.section === s.key);
              return (
                <button key={s.key} type="button" onClick={() => setSection(s.key)} className={chipCls(section === s.key)}>
                  {s.label}
                  <span className={`text-xs ${section === s.key ? 'text-white/70' : 'text-gray-400'}`}>
                    {list.filter((m) => m.min_stock != null).length}/{list.length}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <label className="block w-56">
          <span className="block text-xs font-medium text-gray-600 mb-1">Search</span>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Item or category" className={inputCls} />
        </label>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className={thCls}>Item</th>
              <th className={`${thCls} text-right`}>In stock (last count)</th>
              <th className={`${thCls} w-48`}>Minimum</th>
              <th className={`${thCls} w-12`} />
            </tr>
          </thead>
          <tbody>
            {visible.map((m) => (
              <tr key={minKey(m)} className="border-t border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-2">
                  <span className="block text-[#003049] font-medium">{m.label}</span>
                  <span className="block text-xs text-gray-400">{m.kind === 'raw' ? 'Raw product' : m.category}</span>
                </td>
                <td className="px-4 py-2 text-right tabular-nums whitespace-nowrap">{qty(m.in_stock, m.unit)}</td>
                <td className="px-4 py-2">
                  <MinimumCell key={`${minKey(m)}:${m.min_stock ?? ''}`} row={m} canEdit={canEdit} onSaved={onSaved} />
                </td>
                <td className="px-4 py-2">
                  <HistoryButton
                    entityType={m.kind === 'raw' ? 'raw_product' : 'packaging_raw_material'}
                    entityId={m.id}
                    title={`History — ${m.label}`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && (
          <p className="text-center text-sm text-gray-500 py-10">{needle ? 'Nothing matches the search.' : 'Nothing in this section yet.'}</p>
        )}
      </div>
    </section>
  );
}

// The minimum, typed in place and saved on Enter or on leaving the box. Keyed
// on the saved value by its row, so a save remounts it with the new one.
function MinimumCell({ row, canEdit, onSaved }) {
  const shown = row.min_stock == null ? '' : String(row.min_stock);
  const [draft, setDraft] = useState(shown);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  if (!canEdit) return <span className="tabular-nums">{row.min_stock == null ? <span className="text-gray-300">—</span> : qty(row.min_stock, row.unit)}</span>;

  const save = async () => {
    if (draft.trim() === shown) { setError(null); return; }
    const err = minStockError(draft);
    if (err) { setError(err); return; }
    setSaving(true);
    try {
      const res = await updateStockMinimum({ kind: row.kind, id: row.id, min_stock: draft.trim() });
      setError(null);
      onSaved(row, res.min_stock);
      toast.success(res.min_stock == null ? `Minimum cleared for ${row.label}` : `Minimum for ${row.label} set to ${qty(res.min_stock, row.unit)}`);
    } catch (e) {
      setError(toastMessage(e, 'Could not save the minimum'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="flex items-center gap-1">
        <input
          value={draft}
          onChange={(e) => { setDraft(e.target.value); setError(null); }}
          onBlur={save}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(shown); setError(null); } }}
          disabled={saving}
          inputMode="decimal"
          placeholder="None"
          className={`w-28 px-2 py-1 border rounded-lg text-sm text-right tabular-nums bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 ${error ? 'border-red-300' : 'border-gray-200'}`}
        />
        <span className="text-xs text-gray-400">{row.unit}</span>
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}
