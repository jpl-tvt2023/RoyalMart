import { useState } from 'react';
import { FileText, Image as ImageIcon, Link2, ReceiptText, X } from 'lucide-react';
import BillAddButtons from './BillAddButtons';
import AlsoCovers from './AlsoCovers';
import ExistingBills from './ExistingBills';
import { MAX_PER_ROW, kindOf, refusal, sizeText } from '../../utils/billFiles';

/**
 * The bill, chosen inside a form and sent once the form is saved: files
 * picked or photos taken, bills already on this PO's other receipts, and the
 * other receipts the new bills also cover. `value` is { files: [File],
 * picked: [bill], covers: [{src,id}] }; onChange gets the next one.
 * `current` is how many bills the lot has already (an edit).
 */
export default function PendingBills({ poId, src = 'receipt', selfId = null, current = 0, value, onChange, disabled = false }) {
  const [existing, setExisting] = useState(false);
  const [refused, setRefused] = useState([]);
  const word = src === 'receipt' ? 'receipt' : 'challan';
  const total = current + value.files.length + value.picked.length;
  const full = total >= MAX_PER_ROW;

  const addFiles = (picked) => {
    const room = MAX_PER_ROW - total;
    const ok = [];
    const bad = [];
    for (const f of picked) {
      const why = refusal(f);
      if (why) bad.push(why);
      else if (ok.length >= room) bad.push(`${f.name}: a ${word} takes at most ${MAX_PER_ROW} bills`);
      else ok.push(f);
    }
    setRefused(bad);
    if (ok.length) onChange({ ...value, files: [...value.files, ...ok] });
  };

  const pick = (bill) => {
    const chosen = value.picked.some((b) => b.file_id === bill.file_id);
    if (!chosen && full) return;
    onChange({
      ...value,
      picked: chosen ? value.picked.filter((b) => b.file_id !== bill.file_id) : [...value.picked, bill],
    });
  };

  const row = (key, kind, name, meta, onRemove) => (
    <li key={key} className="flex items-center gap-2 px-3 py-1.5">
      {kind === 'pdf' ? <FileText size={15} className="text-[#c1121f] shrink-0" /> : <ImageIcon size={15} className="text-[#003049] shrink-0" />}
      <span className="text-sm text-[#003049] truncate flex-1" title={name}>{name}</span>
      <span className="text-xs text-gray-400 shrink-0">{meta}</span>
      <button type="button" onClick={onRemove} disabled={disabled} title="Don't add this one" className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-red-50">
        <X size={14} />
      </button>
    </li>
  );

  return (
    <div className="rounded-lg border border-gray-200 p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-[#003049] flex items-center gap-1.5"><ReceiptText size={15} /> Bill</span>
        <span className="text-xs text-gray-400">Optional — sent when the {word} is saved</span>
      </div>

      {current > 0 && (
        <p className="text-xs text-gray-500">
          This {word} has {current} bill{current > 1 ? 's' : ''} already — open, share or remove them from “{current} bill{current > 1 ? 's' : ''}” in the receipts table.
        </p>
      )}

      <BillAddButtons onFiles={addFiles} disabled={disabled || full} size="sm" />
      {full && <p className="text-xs text-amber-700">That makes {MAX_PER_ROW}, the most a {word} takes.</p>}
      {refused.length > 0 && (
        <ul className="text-xs text-red-600 space-y-0.5">{refused.map((r) => <li key={r}>{r}</li>)}</ul>
      )}

      {(value.files.length > 0 || value.picked.length > 0) && (
        <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
          {value.files.map((f, i) => row(
            `f${i}-${f.name}`, kindOf(f.name, f.type), f.name, sizeText(f.size),
            () => onChange({ ...value, files: value.files.filter((_, j) => j !== i) }),
          ))}
          {value.picked.map((b) => row(
            `b${b.file_id}`, b.kind, b.name, 'already on this PO',
            () => pick(b),
          ))}
        </ul>
      )}

      {poId && (
        <div>
          <button type="button" onClick={() => setExisting((o) => !o)} className="inline-flex items-center gap-1.5 text-sm text-[#003049] hover:underline">
            <Link2 size={14} /> {existing ? 'Hide the bills on this PO' : 'Use a bill already on this PO'}
          </button>
          {existing && (
            <div className="mt-2">
              <ExistingBills poId={poId} src={src} selfId={selfId} picked={value.picked.map((b) => b.file_id)} onPick={pick} />
            </div>
          )}
        </div>
      )}

      {poId && value.files.length > 0 && (
        <AlsoCovers
          poId={poId}
          src={src}
          selfId={selfId}
          value={value.covers}
          onChange={(covers) => onChange({ ...value, covers })}
        />
      )}
    </div>
  );
}
