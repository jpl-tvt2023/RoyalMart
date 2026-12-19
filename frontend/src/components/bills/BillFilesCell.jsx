import { useState } from 'react';
import { Paperclip } from 'lucide-react';
import BillFilesModal from './BillFilesModal';

/**
 * A lot's bills in a table cell: a paperclip and how many there are. A click
 * opens the bills, to see them or add one (a file, a photo, or a bill already
 * on this PO). The count is the list's bill_file_count, kept up to date here
 * after each change so the whole table needn't reload; onChanged() is told too.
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

  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        title={n ? `${n} bill${n > 1 ? 's' : ''} — open` : readOnly ? 'No bill' : 'Add the bill — a file or a photo'}
        className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-xs transition-colors ${
          n ? 'text-[#003049] bg-[#003049]/5 hover:bg-[#003049]/10 font-semibold' : 'text-gray-400 hover:text-[#003049] hover:bg-gray-100'
        }`}
      >
        <Paperclip size={14} />
        {n > 0 && <span>{n}</span>}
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
