import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ReceiptText } from 'lucide-react';
import BillFilesCell from '../../components/bills/BillFilesCell';
import { listPoLots } from '../../api/billFiles.api';

// The receipts first, then one group per stage a challan sent the goods to
// (Stitching, Packing, a warehouse by its name, Third Party ...), in the
// order the server gives: the chain's order.
function groupLots(lots) {
  const groups = [];
  const byKey = new Map();
  for (const lot of lots) {
    const key = lot.src === 'receipt' ? 'receipt' : `entry:${lot.stage_label || lot.stage || '?'}`;
    let g = byKey.get(key);
    if (!g) {
      g = {
        key,
        src: lot.src,
        name: lot.src === 'receipt' ? 'Receipts' : `${lot.stage_label || lot.stage || 'Other'} challans`,
        short: lot.src === 'receipt' ? 'receipts' : `${lot.stage_label || lot.stage} challans`,
        lots: [],
      };
      byKey.set(key, g);
      groups.push(g);
    }
    g.lots.push(lot);
  }
  return groups;
}

const lotTitle = (lot) => `Bills · ${lot.label}`;

// A lot's row: a receipt by its Incoming No and bill no, a challan line by
// its challan no, line and party.
function LotRow({ lot, poId, readOnly, onChanged }) {
  const receipt = lot.src === 'receipt';
  return (
    <tr className="border-t border-gray-100">
      <td className="px-3 py-1.5 text-sm text-[#003049] whitespace-nowrap">
        {receipt
          ? (lot.incoming || `#${lot.id}`)
          : <>{lot.challan_no || `#${lot.id}`}{lot.challan_line_no ? <span className="text-gray-400"> · line {lot.challan_line_no}</span> : null}</>}
      </td>
      <td className="px-3 py-1.5 text-sm text-gray-600">
        {receipt ? (lot.bill_no ? `bill #${lot.bill_no}` : '—') : (lot.party_name || '—')}
      </td>
      <td className="px-3 py-1.5 text-sm text-gray-500 truncate max-w-[20rem]" title={lot.article || ''}>{lot.article || ''}</td>
      <td className="px-3 py-1.5 text-right">
        <BillFilesCell
          src={lot.src}
          id={lot.id}
          poId={poId}
          count={lot.bill_file_count}
          title={lotTitle(lot)}
          readOnly={readOnly}
          onChanged={onChanged}
        />
      </td>
    </tr>
  );
}

/**
 * Every bill of one PO in one place: the vendor's bills on its receipts, and
 * the job-work bills on challans at each stage after (Stitching, Packing, a
 * warehouse, Third Party). Each lot opens the same bills dialog as on the
 * Stitching page. refreshKey re-reads the lots (a receipt added or edited).
 * onLots(lots) hears each read, so the page can freshen its own counts.
 */
export default function PoBillsPanel({ poId, readOnly = false, refreshKey = 0, onLots }) {
  const [lots, setLots] = useState(null);
  const [failed, setFailed] = useState(false);
  const [onlyWithBills, setOnlyWithBills] = useState(true);
  const [open, setOpen] = useState({}); // group key -> bool, when toggled
  const [bump, setBump] = useState(0);
  // Lots worked on since the toggle last changed stay listed, so a dialog
  // open on one isn't torn down when its last bill is removed.
  const [kept, setKept] = useState(() => new Set());

  useEffect(() => {
    if (!poId) return undefined;
    let live = true;
    listPoLots(poId)
      .then((rows) => {
        if (!live) return;
        setLots(rows);
        setFailed(false);
        onLots?.(rows);
      })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [poId, refreshKey, bump, onLots]);

  const groups = useMemo(() => groupLots(lots || []), [lots]);
  const totals = groups
    .map((g) => ({ ...g, bills: g.lots.reduce((s, l) => s + (l.bill_file_count || 0), 0) }))
    .filter((g) => g.bills > 0);

  // A count changed in a dialog: re-read, since a shared bill may have been
  // added to or taken off other lots too.
  const changed = (lot, n) => {
    if (n === lot.bill_file_count) return;
    setKept((k) => new Set(k).add(`${lot.src}:${lot.id}`));
    setBump((b) => b + 1);
  };
  const listed = (l) => l.bill_file_count > 0 || kept.has(`${l.src}:${l.id}`);

  return (
    <div className="bg-white border border-gray-200 rounded-xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h3 className="text-sm font-semibold text-[#003049] flex items-center gap-1.5">
          <ReceiptText size={15} /> Bills
        </h3>
        <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={onlyWithBills}
            onChange={(e) => { setOnlyWithBills(e.target.checked); setKept(new Set()); }}
            className="accent-[#003049]"
          />
          Show only lots with bills
        </label>
      </div>

      {failed && lots === null ? (
        <p className="text-sm text-red-600">Couldn't load the bills of this PO.</p>
      ) : lots === null ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : !lots.length ? (
        <p className="text-sm text-gray-400">Nothing has been received on this PO yet, so there is nothing to attach a bill to.</p>
      ) : (
        <>
          <p className="text-xs text-gray-500 mb-3">
            {totals.length
              ? <>Bills: {totals.map((g) => `${g.bills} on ${g.short}`).join(' · ')}</>
              : 'No bill attached yet. Untick "Show only lots with bills" to add one to any receipt or challan.'}
          </p>
          <div className="space-y-2">
            {groups.map((g) => {
              const shown = onlyWithBills ? g.lots.filter(listed) : g.lots;
              const withBills = g.lots.filter((l) => l.bill_file_count > 0).length;
              const isOpen = open[g.key] ?? shown.length > 0;
              return (
                <div key={g.key} className="border border-gray-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setOpen((o) => ({ ...o, [g.key]: !isOpen }))}
                    className="w-full flex items-center gap-1.5 px-3 py-2 text-sm text-left hover:bg-gray-50 rounded-lg"
                  >
                    {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                    <span className="font-medium text-[#003049]">{g.name}</span>
                    <span className="text-xs text-gray-400">
                      {withBills} of {g.lots.length} with a bill
                    </span>
                  </button>
                  {isOpen && (
                    shown.length ? (
                      <table className="w-full">
                        <tbody>
                          {shown.map((lot) => (
                            <LotRow key={`${lot.src}:${lot.id}`} lot={lot} poId={poId} readOnly={readOnly} onChanged={(n) => changed(lot, n)} />
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      <p className="px-3 pb-2 text-xs text-gray-400">
                        No bill on these yet{onlyWithBills ? ' — untick "Show only lots with bills" to add one.' : '.'}
                      </p>
                    )
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
