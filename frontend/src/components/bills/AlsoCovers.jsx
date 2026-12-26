import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { listPoLots } from '../../api/billFiles.api';

const keyOf = (l) => `${l.src}:${l.id}`;

/**
 * "This bill also covers…": the other lots that may share this one's bill --
 * other receipts on the PO for a vendor's bill, other challan lines sent out
 * of the SAME LOT for a job-work bill (the server decides, with ?for=) -- to
 * tick, so one bill goes on all of them, stored once. value/onChange is the
 * ticked lots as [{ src, id }]; `preset` lots start ticked (a challan's other
 * lines). Collapsed until opened, unless something is ticked.
 */
export default function AlsoCovers({ poId, src, selfId = null, value, onChange, preset = [] }) {
  const [lots, setLots] = useState(null);
  const [open, setOpen] = useState(preset.length > 0);
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    if (!poId) return undefined;
    let live = true;
    listPoLots(poId, src, selfId ? `${src}:${selfId}` : undefined)
      .then((rows) => { if (live) setLots(rows.filter((l) => !(l.src === src && l.id === Number(selfId)))); })
      .catch(() => { if (live) setLots([]); });
    return () => { live = false; };
  }, [poId, src, selfId]);

  // The preset lots, ticked once the list is known (so a stale one is dropped).
  if (lots && !seeded) {
    setSeeded(true);
    const have = new Set(lots.map(keyOf));
    const start = preset.filter((p) => have.has(keyOf(p)));
    if (start.length) onChange(start);
  }

  if (!poId || (lots && !lots.length)) return null;
  const ticked = new Set(value.map(keyOf));
  const toggle = (l) => onChange(ticked.has(keyOf(l)) ? value.filter((v) => keyOf(v) !== keyOf(l)) : [...value, { src: l.src, id: l.id }]);
  const what = src === 'receipt' ? 'receipts on this PO' : 'challans sent out of the same lot';

  return (
    <div className="rounded-lg border border-gray-200">
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex items-center gap-1.5 px-3 py-2 pointer-coarse:py-3 text-sm text-left text-gray-700 hover:bg-gray-50">
        {open ? <ChevronDown size={15} className="shrink-0" /> : <ChevronRight size={15} className="shrink-0" />}
        This bill also covers other {what}
        {value.length > 0 && <span className="ml-auto text-xs font-semibold text-[#003049]">{value.length} ticked</span>}
      </button>
      {open && (
        <div className="max-h-48 overflow-y-auto border-t border-gray-100 px-3 py-2 space-y-1">
          {lots === null ? (
            <p className="text-xs text-gray-400">Loading…</p>
          ) : lots.map((l) => (
            <label key={keyOf(l)} className="flex items-center gap-2 pointer-coarse:py-1.5 text-sm text-gray-700">
              <input type="checkbox" checked={ticked.has(keyOf(l))} onChange={() => toggle(l)} className="rounded border-gray-300" />
              <span className="truncate" title={l.label}>{l.label}</span>
              {l.bill_file_count > 0 && <span className="ml-auto shrink-0 text-[11px] text-gray-400">{l.bill_file_count} bill{l.bill_file_count > 1 ? 's' : ''}</span>}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
