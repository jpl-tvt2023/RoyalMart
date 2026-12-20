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
import { getStockSetup, saveStockSetup } from '../../api/stockSetup.api';
import { fmt, qty, toastMessage } from '../StockStatus/stockStatusHelpers';

/**
 * STOCK SETUP (migration 114, client 2026-12-20 / 21) -- what Stocks -> Stock
 * Status reads, kept off that page ("not configurable there"). One table of
 * articles, in sections by category ("minimums should not be a separate tab,
 * it can just be an additional column"), with one Save. Purchase Config's own
 * See / Edit.
 *
 *   Counts as  Raw Material only: the raw product an article's stock counts
 *              as. The SKU recipes count raw products (WB, Ankle Socks -
 *              Black ...), the stickers name articles; until an article is
 *              linked its stock is not set against demand. The server
 *              pre-fills a suggestion from the names and the SKU descriptions,
 *              and nothing is saved until someone presses Save. Only articles
 *              in dozens or pieces can link (rawLinkError on the server).
 *   Minimum    the stock to keep after open POs, in the article's own unit --
 *              no unit to pick (client 2026-12-21). A raw product's minimum on
 *              Stock Status is its linked articles', in pieces, added up.
 *              Blank = none.
 */

const LINK_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'unlinked', label: 'Not linked' },
  { key: 'linked', label: 'Linked' },
];

const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30';
const thCls = 'px-4 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide';

const chipCls = (active) => `px-3 py-1.5 rounded-full border text-sm font-medium flex items-center gap-2 transition-colors ${
  active ? 'bg-[#003049] text-white border-[#003049]' : 'bg-white text-gray-600 border-gray-200 hover:border-[#003049]'
}`;
const subChipCls = (active) => `px-2.5 py-1 rounded-full border text-xs font-medium flex items-center gap-1.5 transition-colors ${
  active ? 'bg-gray-100 text-[#003049] border-[#003049]' : 'bg-white text-gray-500 border-gray-200 hover:border-gray-400'
}`;

export default function StockSetupTab() {
  const canEdit = useRBAC().canEditPage(PAGE.PURCHASE_CONFIG);
  const [data, setData] = useState(null);
  // Bumped on every load, so the form starts afresh from what is saved (and
  // the new suggestions) after a save.
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);

  // State is only set in the promise callbacks, so the mount effect can call
  // this directly. `load` adds the synchronous loading flag for later fetches.
  const fetchData = useCallback(() => getStockSetup()
    .then((d) => { setData(d); setVersion((v) => v + 1); })
    .catch((err) => toast.error(toastMessage(err, 'Could not load the stock setup')))
    .finally(() => setLoading(false)), []);
  const load = () => { setLoading(true); return fetchData(); };
  useEffect(() => { fetchData(); }, [fetchData]);

  if (loading && !data) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
        {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-4 bg-gray-100 rounded animate-pulse" />)}
      </div>
    );
  }
  return data ? <SetupTable key={version} data={data} canEdit={canEdit} onSaved={load} /> : null;
}

// What a row's form starts on: the saved link -- else the server's
// suggestion -- and the saved minimum.
const savedLink = (r) => (r.raw_product_id == null ? '' : String(r.raw_product_id));
const initialDraft = (r) => ({
  link: r.raw_product_id != null
    ? String(r.raw_product_id)
    : r.linkable && r.suggested_raw_product_id != null ? String(r.suggested_raw_product_id) : '',
  min: r.min_stock == null ? '' : String(r.min_stock),
});
// A minimum as the server stores it -- null for blank, else the number -- so
// "24" against a saved 24.0 is no change. Not a number: NaN, always a change.
const minValue = (s) => (String(s ?? '').trim() === '' ? null : Number(String(s).trim()));
// A pre-filled suggestion counts as a change, so reviewing the list and
// pressing Save is all it takes.
const linkChanged = (r, v) => r.linkable && v.link !== savedLink(r);
const minChanged = (r, v) => minValue(v.min) !== (r.min_stock ?? null);

function SetupTable({ data, canEdit, onSaved }) {
  const { rows, raw_products: rawProducts, stock_date: stockDate } = data;
  const [section, setSection] = useSessionState('purchaseConfig.stockSetup.section.v2', 'raw');
  const [linkFilter, setLinkFilter] = useSessionState('purchaseConfig.stockSetup.linkFilter.v2', 'all');
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState(() => Object.fromEntries(rows.map((r) => [r.id, initialDraft(r)])));
  const [saving, setSaving] = useState(false);

  const options = useMemo(() => sortByText(rawProducts, (r) => r.name), [rawProducts]);
  const isUnlinked = (r) => r.linkable && r.raw_product_id == null;

  const changed = rows.filter((r) => linkChanged(r, draft[r.id]) || minChanged(r, draft[r.id]));
  const errorCount = changed.filter((r) => minStockError(draft[r.id].min)).length;

  const inSection = rows.filter((r) => r.section === section);
  const linkCounts = {
    all: inSection.length,
    unlinked: inSection.filter(isUnlinked).length,
    linked: inSection.filter((r) => r.raw_product_id != null).length,
  };
  // Filtered on what is saved, so a row does not jump away while it is edited.
  const needle = search.trim().toLowerCase();
  const visible = inSection
    .filter((r) => section !== 'raw' || linkFilter === 'all' || (linkFilter === 'linked' ? r.raw_product_id != null : isUnlinked(r)))
    .filter((r) => !needle || `${r.label} ${r.category || ''} ${r.raw_product_name || ''}`.toLowerCase().includes(needle));

  const setField = (id, field, value) => setDraft((prev) => ({ ...prev, [id]: { ...prev[id], [field]: value } }));
  const reset = () => setDraft(Object.fromEntries(rows.map((r) => [r.id, initialDraft(r)])));

  const save = async () => {
    if (!changed.length || errorCount) return;
    setSaving(true);
    try {
      const res = await saveStockSetup(changed.map((r) => {
        const v = draft[r.id];
        const row = { id: r.id };
        if (linkChanged(r, v)) row.raw_product_id = v.link ? Number(v.link) : null;
        if (minChanged(r, v)) row.min_stock = v.min.trim();
        return row;
      }));
      toast.success(`${res.updated} article${res.updated !== 1 ? 's' : ''} updated`);
      onSaved();
    } catch (err) {
      toast.error(toastMessage(err, 'Could not save the stock setup'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="bg-white rounded-xl border border-gray-200">
      <div className="p-4 border-b border-gray-100 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="text-sm text-gray-600 max-w-3xl">
            <span className="font-medium text-[#003049]">Counts as</span> — the raw product a Raw Material article&apos;s stock counts toward in
            the SKU recipes. Suggestions are pre-filled from the names and SKU descriptions, so check each one.{' '}
            <span className="font-medium text-[#003049]">Minimum</span> — the stock to keep after open POs, in the article&apos;s own unit;
            below it Stock Status shows Below minimum. A raw product&apos;s minimum is its linked articles&apos; added up.
          </p>
          <p className="text-xs text-gray-500">
            {stockDate ? <>Stock shown is from the {formatDate(stockDate)} count.</> : 'No count has finished yet.'}
            {!canEdit && <span className="ml-1">View only — changing these needs edit on Purchase Config.</span>}
          </p>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              {SECTIONS.map((s) => {
                const list = rows.filter((r) => r.section === s.key);
                const notLinked = s.key === 'raw' ? list.filter(isUnlinked).length : 0;
                const active = section === s.key;
                return (
                  <button key={s.key} type="button" onClick={() => setSection(s.key)} className={chipCls(active)}>
                    {s.label}
                    <span className={`text-xs ${active ? 'text-white/70' : 'text-gray-400'}`}>{list.length}</span>
                    {notLinked > 0 && <Badge color="orange">{notLinked} not linked</Badge>}
                  </button>
                );
              })}
            </div>
            {section === 'raw' && (
              <div className="flex flex-wrap gap-2">
                {LINK_FILTERS.map((f) => (
                  <button key={f.key} type="button" onClick={() => setLinkFilter(f.key)} className={subChipCls(linkFilter === f.key)}>
                    {f.label}
                    <span className="text-gray-400">{linkCounts[f.key]}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="block w-56">
              <span className="block text-xs font-medium text-gray-600 mb-1">Search</span>
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Article or raw product" className={inputCls} />
            </label>
            {canEdit && (
              <>
                {errorCount > 0 && (
                  <span className="self-center text-xs text-red-600">{errorCount} minimum{errorCount !== 1 ? 's' : ''} to fix</span>
                )}
                <Button variant="ghost" onClick={reset} disabled={saving || !changed.length}>Reset</Button>
                <Button onClick={save} loading={saving} disabled={!changed.length || errorCount > 0}>
                  Save {changed.length || ''} change{changed.length !== 1 ? 's' : ''}
                </Button>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className={thCls}>Article</th>
              <th className={`${thCls} text-right`}>Stock (last count)</th>
              {section === 'raw' && <th className={`${thCls} w-80`}>Counts as</th>}
              <th className={`${thCls} w-48`}>Minimum</th>
              <th className={`${thCls} w-12`} />
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <SetupRow
                key={r.id}
                row={r}
                value={draft[r.id]}
                options={options}
                canEdit={canEdit}
                showLink={section === 'raw'}
                onChange={(field, value) => setField(r.id, field, value)}
              />
            ))}
          </tbody>
        </table>
        {!visible.length && (
          <p className="text-center text-sm text-gray-500 py-10">
            {needle
              ? 'Nothing matches the search.'
              : section === 'raw' && linkFilter === 'unlinked' ? 'Every Raw Material article is linked.' : 'Nothing in this section yet.'}
          </p>
        )}
      </div>
    </section>
  );
}

function SetupRow({ row: r, value, options, canEdit, showLink, onChange }) {
  const isSuggestion = r.raw_product_id == null && r.suggested_raw_product_id != null && value.link === String(r.suggested_raw_product_id);
  const minError = minStockError(value.min);
  const dirty = linkChanged(r, value) || minChanged(r, value);

  return (
    <tr className={`border-t border-gray-100 ${dirty ? 'bg-amber-50/40' : 'hover:bg-gray-50'}`}>
      <td className="px-4 py-2">
        <span className="block text-[#003049] font-medium">{r.label}</span>
        <span className="block text-xs text-gray-400">{r.category}</span>
      </td>
      <td className="px-4 py-2 text-right tabular-nums whitespace-nowrap">
        {qty(r.qty, r.unit_metric)}
        <span className="block text-xs text-gray-400">{fmt(r.packs)} pack{r.packs !== 1 ? 's' : ''}</span>
      </td>
      {showLink && (
        <td className="px-4 py-2">
          {!r.linkable ? (
            <span className="text-gray-300" title={`Counted in ${r.unit_metric} — only articles counted in dozens or pieces can count as a raw product`}>—</span>
          ) : canEdit ? (
            <div className="flex items-center gap-2">
              <select
                value={value.link}
                onChange={(e) => onChange('link', e.target.value)}
                className={`w-full px-2 py-1.5 border rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 ${
                  value.link ? 'border-gray-200' : 'border-dashed border-gray-300 text-gray-400'
                }`}
              >
                <option value="">— Not linked —</option>
                {options.map((o) => <option key={o.id} value={String(o.id)}>{o.name}</option>)}
              </select>
              {isSuggestion && <Badge color="blue">Suggested</Badge>}
            </div>
          ) : (
            r.raw_product_name || <span className="text-gray-300">Not linked</span>
          )}
        </td>
      )}
      <td className="px-4 py-2">
        {canEdit ? (
          <div>
            <div className="flex items-center gap-1">
              <input
                value={value.min}
                onChange={(e) => onChange('min', e.target.value)}
                inputMode="decimal"
                placeholder="None"
                aria-label={`Minimum for ${r.label}`}
                className={`w-28 px-2 py-1 border rounded-lg text-sm text-right tabular-nums bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 ${
                  minError ? 'border-red-300' : 'border-gray-200'
                }`}
              />
              <span className="text-xs text-gray-400">{r.unit_metric}</span>
            </div>
            {minError && <p className="mt-1 text-xs text-red-600">{minError}</p>}
          </div>
        ) : (
          <span className="tabular-nums">{r.min_stock == null ? <span className="text-gray-300">—</span> : qty(r.min_stock, r.unit_metric)}</span>
        )}
      </td>
      <td className="px-4 py-2">
        <HistoryButton entityType="packaging_raw_material" entityId={r.id} title={`History — ${r.label}`} />
      </td>
    </tr>
  );
}
