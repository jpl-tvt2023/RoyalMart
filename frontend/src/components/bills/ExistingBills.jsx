import { useEffect, useState } from 'react';
import { FileText, Image as ImageIcon, Link2 } from 'lucide-react';
import Button from '../ui/Button';
import { listPoBills } from '../../api/billFiles.api';
import { sizeText } from '../../utils/billFiles';

/**
 * "Attach an existing bill": the bills already on lots that may share with
 * this one -- receipts on this PO, or challans sent out of the same lot (the
 * server decides, with ?for=) -- that the lot doesn't have yet. One bill
 * covering several deliveries or challans is added once and then attached
 * here. onPick(bill) gets the chosen one ({ file_id, name, … }). `picked`
 * file_ids show as chosen.
 */
export default function ExistingBills({ poId, src, selfId = null, picked = [], onPick, refreshKey = 0 }) {
  const [bills, setBills] = useState(null);

  useEffect(() => {
    if (!poId) return undefined;
    let live = true;
    listPoBills(poId, src, selfId ? `${src}:${selfId}` : undefined)
      .then((rows) => {
        if (!live) return;
        setBills(rows.filter((b) => !b.on.some((o) => o.src === src && o.ref_id === Number(selfId))));
      })
      .catch(() => { if (live) setBills([]); });
    return () => { live = false; };
  }, [poId, src, selfId, refreshKey]);

  if (bills === null) return <p className="text-xs text-gray-400 py-2">Loading…</p>;
  if (!bills.length) {
    return <p className="text-xs text-gray-400 py-2">{src === 'receipt' ? 'No other receipt on this PO has a bill yet.' : 'No other challan from this lot has a bill yet.'}</p>;
  }
  return (
    <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
      {bills.map((b) => {
        const chosen = picked.includes(b.file_id);
        return (
          <li key={b.file_id} className="flex items-center gap-3 px-3 py-2 pointer-coarse:py-3">
            {b.kind === 'pdf' ? <FileText size={16} className="text-[#c1121f] shrink-0" /> : <ImageIcon size={16} className="text-[#003049] shrink-0" />}
            <div className="min-w-0 flex-1">
              <div className="text-sm text-[#003049] truncate" title={b.name}>{b.name}</div>
              <div className="text-xs text-gray-400 truncate" title={b.on.map((o) => o.label).join(', ')}>
                {sizeText(b.size)} · on {b.on.map((o) => o.label).join(', ')}
              </div>
            </div>
            <Button type="button" size="sm" variant={chosen ? 'secondary' : 'outline'} onClick={() => onPick(b)}>
              <Link2 size={14} /> {chosen ? 'Chosen' : 'Attach'}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
