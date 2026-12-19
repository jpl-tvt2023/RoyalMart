import { useState } from 'react';
import { Camera, ReceiptText } from 'lucide-react';
import BillFilesModal from './BillFilesModal';

// The two looks of the cell, so a lot without its bill stands out at a glance
// (client, 2026-12-20: the old grey paperclip could barely be seen).
const ADD_CLS = 'inline-flex items-center gap-1 px-2 py-1 pointer-coarse:py-2 rounded-md border border-[#003049]/40 bg-white text-xs font-medium text-[#003049] hover:bg-[#003049]/5 whitespace-nowrap transition-colors';
const HAVE_CLS = 'inline-flex items-center gap-1 px-2 py-1 pointer-coarse:py-2 rounded-md bg-[#003049] text-xs font-semibold text-white hover:bg-[#00253a] whitespace-nowrap transition-colors';

/**
 * A lot's bills in a table cell. With none, an outlined "Add bill" with a
 * camera; with some, a filled "2 bills". Either opens the bills window, which
 * offers the choice -- Take photo or Upload file -- on a phone and a PC alike,
 * and lists, shares and removes the bills. Read-only with none is a dash.
 * The count is the list's bill_file_count, kept up to date here after each
 * change so the whole table needn't reload; onChanged() is told too.
 */
export default function BillFilesCell({ src, id, poId, count = 0, title, also, readOnly = false, onChanged }) {
  const [open, setOpen] = useState(false);
  const [n, setN] = useState(Number(count) || 0);
  // A reload of the table brings a new count: it wins over the one kept here.
  const [seen, setSeen] = useState(count);
  if (count !== seen) {
    setSeen(count);
    setN(Number(count) || 0);
  }

  const onCount = (next) => {
    setN(next);
    onChanged?.(next);
  };

  if (!n && readOnly) return <span className="text-gray-300">—</span>;

  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        title={n ? `${n} bill${n > 1 ? 's' : ''} — open` : 'Add the bill — take a photo or upload a file'}
        className={n ? HAVE_CLS : ADD_CLS}
      >
        {n ? <ReceiptText size={14} aria-hidden="true" /> : <Camera size={14} aria-hidden="true" />}
        {n ? `${n} bill${n > 1 ? 's' : ''}` : 'Add bill'}
      </button>
      {open && (
        <BillFilesModal
          src={src}
          id={id}
          poId={poId}
          title={title}
          also={also}
          readOnly={readOnly}
          onCount={onCount}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
