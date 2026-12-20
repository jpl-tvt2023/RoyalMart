import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import Modal from '../../components/ui/Modal';
import Button from '../../components/ui/Button';
import { saveRawLinks } from '../../api/packagingRawMaterials.api';
import { sortByText } from '../../utils/sort';
import { fmt, qty, toastMessage } from './stockStatusHelpers';

// LINK ARTICLES (migration 114): which raw product each stickered Raw Material
// article counts as, so its stock is set against the SKU recipes. The server
// pre-fills a suggestion from the names and the SKU descriptions (WB = White
// Border, ...); a person checks every one before anything is saved. An
// article left on "Not linked" stays unlinked. Packaging Items edit; links are
// changed later on Packaging Items -> Counts as.

const NOT_LINKED = '';

const suggestions = (unlinked) => Object.fromEntries(
  unlinked.map((a) => [a.id, a.suggested_raw_product_id == null ? NOT_LINKED : String(a.suggested_raw_product_id)]),
);

export default function LinkArticlesModal({ isOpen, onClose, unlinked, rawProducts, onSaved }) {
  // Modal renders nothing while closed, so the form mounts afresh -- with the
  // server's suggestions -- every time it opens.
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Link articles to raw products" size="xl">
      <LinkArticlesForm onClose={onClose} unlinked={unlinked} rawProducts={rawProducts} onSaved={onSaved} />
    </Modal>
  );
}

function LinkArticlesForm({ onClose, unlinked, rawProducts, onSaved }) {
  const [choice, setChoice] = useState(() => suggestions(unlinked));
  const [saving, setSaving] = useState(false);

  const options = useMemo(() => sortByText(rawProducts, (r) => r.name), [rawProducts]);
  const chosen = unlinked.filter((a) => choice[a.id] && choice[a.id] !== NOT_LINKED);
  const suggested = unlinked.filter((a) => a.suggested_raw_product_id != null).length;

  const save = async () => {
    if (!chosen.length) { toast('Pick a raw product for at least one article'); return; }
    setSaving(true);
    try {
      const res = await saveRawLinks(chosen.map((a) => ({ id: a.id, raw_product_id: Number(choice[a.id]) })));
      toast.success(`${res.updated} article${res.updated !== 1 ? 's' : ''} linked`);
      onSaved();
    } catch (err) {
      toast.error(toastMessage(err, 'Could not save the links'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <p className="text-sm text-gray-600 mb-3">
        The SKU recipes count raw products (WB, Ankle Socks - Black …); the stickers name articles. Pick the raw product
        each article&apos;s stock counts as. {suggested > 0 && <>{suggested} of {unlinked.length} are pre-filled from the names and SKU descriptions — check each one.</>}
      </p>
      <div className="max-h-[60vh] overflow-auto rounded-lg border border-gray-200">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-gray-50 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide">
            <tr>
              <th className="px-3 py-2">Article</th>
              <th className="px-3 py-2 text-right">Stock</th>
              <th className="px-3 py-2 w-72">Counts as</th>
            </tr>
          </thead>
          <tbody>
            {unlinked.map((a) => (
              <tr key={a.id} className="border-t border-gray-100">
                <td className="px-3 py-2">
                  <span className="block text-[#003049] font-medium">{a.label}</span>
                  <span className="block text-xs text-gray-400">{a.category}</span>
                </td>
                <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                  {qty(a.qty, a.unit_metric)}
                  <span className="block text-xs text-gray-400">{fmt(a.packs)} pack{a.packs !== 1 ? 's' : ''}</span>
                </td>
                <td className="px-3 py-2">
                  <select
                    value={choice[a.id] ?? NOT_LINKED}
                    onChange={(e) => setChoice((c) => ({ ...c, [a.id]: e.target.value }))}
                    className={`w-full px-2 py-1.5 border rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 ${
                      choice[a.id] ? 'border-gray-200' : 'border-dashed border-gray-300 text-gray-400'
                    }`}
                  >
                    <option value={NOT_LINKED}>— Not linked —</option>
                    {options.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 mt-4">
        <Button variant="ghost" onClick={() => setChoice(Object.fromEntries(unlinked.map((a) => [a.id, NOT_LINKED])))} disabled={saving}>
          Clear all
        </Button>
        <div className="flex gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} loading={saving} disabled={!chosen.length}>
            Save {chosen.length} link{chosen.length !== 1 ? 's' : ''}
          </Button>
        </div>
      </div>
    </>
  );
}
