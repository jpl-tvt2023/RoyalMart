import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { FileText, Image as ImageIcon, Eye, Download, Trash2, X, Loader2, Link2 } from 'lucide-react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import BillAddButtons from './BillAddButtons';
import BillQueueList from './BillQueueList';
import AlsoCovers from './AlsoCovers';
import ExistingBills from './ExistingBills';
import { useBillQueue } from './useBillQueue';
import { listBillFiles, fetchBillFile, removeBillFile, shareBillFile } from '../../api/billFiles.api';
import { MAX_PER_ROW, reasonOf, sizeText } from '../../utils/billFiles';
import { formatDateTime } from '../../utils/formatters';

const kindWord = (src) => (src === 'receipt' ? 'receipt' : 'challan');

/**
 * The bills on one lot: a receipt (the vendor's bill) or a challan line (the
 * party's job-work bill). Lists them, opens or downloads one, removes one, and
 * adds more -- a picked file, a photo taken with the camera, or a bill already
 * on another lot of the same kind on this PO.
 *
 * One bill may cover several receipts of one PO, or several challans sent out
 * of the same lot (client, 2026-12-20). New bills go on every lot ticked under
 * "also covers"; `also` lots start ticked (the challan's other lines). Each
 * bill lists the other lots it is on. On a phone the window is a bottom sheet.
 * onCount(n) is told how many bills the lot has after each change.
 */
export default function BillFilesModal({ src, id, poId, title, also = [], readOnly = false, onCount, onClose }) {
  const [files, setFiles] = useState(null);
  const [covers, setCovers] = useState([]);
  const [existing, setExisting] = useState(false);
  const [preview, setPreview] = useState(null); // { name, url }
  const [busyId, setBusyId] = useState(null);
  const [removing, setRemoving] = useState(null); // a file with also_on
  const [refreshKey, setRefreshKey] = useState(0);
  const { queue, send, dismiss } = useBillQueue();

  const shown = useCallback((rows) => {
    setFiles(rows);
    onCount?.(rows.length);
  }, [onCount]);
  const failedToLoad = (err) => {
    toast.error(reasonOf(err));
    setFiles((f) => f || []);
  };

  // After an add, a share or a removal.
  const load = useCallback(async () => {
    try { shown(await listBillFiles(src, id)); } catch (err) { failedToLoad(err); }
    setRefreshKey((k) => k + 1);
  }, [src, id, shown]);

  useEffect(() => {
    let live = true;
    listBillFiles(src, id)
      .then((rows) => { if (live) shown(rows); })
      .catch((err) => { if (live) failedToLoad(err); });
    return () => { live = false; };
  }, [src, id, shown]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  const skippedNote = (skipped) => {
    if (skipped?.length) toast(`Not added to ${skipped.length} other lot${skipped.length > 1 ? 's' : ''}: ${skipped[0].reason}`);
  };

  const add = async (picked) => {
    const { added } = await send(picked, { src, id, also: covers });
    added.forEach((a) => skippedNote(a.also_skipped));
    await load();
  };

  const attachExisting = async (bill) => {
    try {
      const out = await shareBillFile(bill.file_id, [{ src, id }, ...covers]);
      if (out.added.some((a) => a.src === src && a.ref_id === Number(id))) toast.success(`${bill.name} attached`);
      const others = out.skipped.filter((s) => !(s.src === src && s.ref_id === Number(id)));
      const mine = out.skipped.find((s) => s.src === src && s.ref_id === Number(id));
      if (mine) toast.error(mine.reason);
      skippedNote(others);
      await load();
    } catch (err) {
      toast.error(reasonOf(err));
    }
  };

  const view = async (f) => {
    setBusyId(f.id);
    try {
      const url = URL.createObjectURL(await fetchBillFile(f.id));
      if (f.kind === 'image') {
        setPreview({ name: f.name, url });
      } else {
        // A PDF opens in the browser's own viewer, in a new tab.
        const tab = window.open(url, '_blank', 'noopener');
        if (!tab) toast('Your browser blocked the new tab — use Download instead.');
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    } catch (err) {
      toast.error(reasonOf(err));
    } finally {
      setBusyId(null);
    }
  };

  const download = async (f) => {
    setBusyId(f.id);
    try {
      const blob = await fetchBillFile(f.id);
      const url = URL.createObjectURL(new File([blob], f.name, { type: blob.type }));
      const a = document.createElement('a');
      a.href = url;
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) {
      toast.error(reasonOf(err));
    } finally {
      setBusyId(null);
    }
  };

  const doRemove = async (f, all) => {
    setBusyId(f.id);
    setRemoving(null);
    try {
      const out = await removeBillFile(f.id, { all });
      toast.success(all && out.removed.length > 1 ? `Bill removed from ${out.removed.length} ${kindWord(src)}s` : 'Bill removed');
      await load();
    } catch (err) {
      toast.error(reasonOf(err));
    } finally {
      setBusyId(null);
    }
  };

  const askRemove = (f) => {
    if (f.also_on?.length) { setRemoving(f); return; }
    if (window.confirm(`Remove ${f.name}? It comes off this ${kindWord(src)}.`)) doRemove(f, false);
  };

  const count = files?.length || 0;
  const full = count + queue.filter((q) => q.state === 'sending').length >= MAX_PER_ROW;

  return (
    <>
      <Modal isOpen onClose={onClose} title={title || 'Bills'} size="lg" sheet>
        {!readOnly && (
          <div className="mb-4 space-y-3">
            <BillAddButtons onFiles={add} disabled={full} />
            <p className="text-xs text-gray-500">
              PDFs or photos (JPG, PNG, WebP), up to {MAX_PER_ROW} on a {kindWord(src)}. Photos are shrunk before they are sent.
              {full && <span className="text-amber-700"> This {kindWord(src)} has {MAX_PER_ROW} — remove one to add another.</span>}
            </p>
            {poId && (
              <AlsoCovers
                poId={poId}
                src={src}
                selfId={id}
                value={covers}
                onChange={setCovers}
                preset={also}
              />
            )}
            {poId && (
              <div>
                <button type="button" onClick={() => setExisting((o) => !o)} className="inline-flex items-center gap-1.5 pointer-coarse:py-2 text-sm text-[#003049] hover:underline">
                  <Link2 size={14} /> {existing ? 'Hide bills' : 'Attach an existing bill'} from {src === 'receipt' ? 'this PO' : 'this lot\'s other challans'}
                </button>
                {existing && (
                  <div className="mt-2">
                    <ExistingBills poId={poId} src={src} selfId={id} onPick={attachExisting} refreshKey={refreshKey} />
                  </div>
                )}
              </div>
            )}
            <BillQueueList queue={queue} onDismiss={dismiss} />
          </div>
        )}

        {files === null ? (
          <p className="text-sm text-gray-400 py-6 text-center">Loading…</p>
        ) : files.length === 0 && !queue.length ? (
          <p className="text-sm text-gray-400 py-6 text-center">No bill on this {kindWord(src)} yet.</p>
        ) : (
          <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
            {files.map((f) => (
              <li key={f.id} className="flex items-center gap-3 px-3 py-2">
                {f.kind === 'pdf' ? <FileText size={18} className="text-[#c1121f] shrink-0" /> : <ImageIcon size={18} className="text-[#003049] shrink-0" />}
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-[#003049] truncate" title={f.name}>{f.name}</div>
                  <div className="text-xs text-gray-400">
                    {sizeText(f.size)}{f.uploaded_by_name ? ` · ${f.uploaded_by_name}` : ''}{f.uploaded_at ? ` · ${formatDateTime(f.uploaded_at)}` : ''}
                  </div>
                  {f.also_on?.length > 0 && (
                    <div className="text-xs text-gray-500 truncate" title={f.also_on.map((o) => o.label).join('\n')}>
                      Also on: {f.also_on.map((o) => o.label).join(', ')}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {busyId === f.id && <Loader2 size={16} className="animate-spin text-gray-400" />}
                  <button type="button" title="Open" onClick={() => view(f)} disabled={busyId === f.id} className="p-1.5 pointer-coarse:p-2.5 rounded-lg text-gray-500 hover:bg-gray-100 hover:text-[#003049]"><Eye size={16} /></button>
                  <button type="button" title="Download" onClick={() => download(f)} disabled={busyId === f.id} className="p-1.5 pointer-coarse:p-2.5 rounded-lg text-gray-500 hover:bg-gray-100 hover:text-[#003049]"><Download size={16} /></button>
                  {!readOnly && (
                    <button type="button" title="Remove" onClick={() => askRemove(f)} disabled={busyId === f.id} className="p-1.5 pointer-coarse:p-2.5 rounded-lg text-gray-500 hover:bg-red-50 hover:text-red-600"><Trash2 size={16} /></button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {preview && (
          <div className="mt-4 rounded-lg border border-gray-200 overflow-hidden">
            <div className="flex items-center justify-between px-3 py-1.5 bg-gray-50 text-xs text-gray-600">
              <span className="truncate">{preview.name}</span>
              <button type="button" onClick={() => setPreview(null)} className="p-1 rounded hover:bg-gray-200"><X size={14} /></button>
            </div>
            <img src={preview.url} alt={preview.name} className="w-full max-h-[60vh] object-contain bg-gray-100" />
          </div>
        )}
      </Modal>

      {/* A shared bill: off this lot only, or off every lot of the PO it is on. */}
      {removing && (
        <Modal isOpen onClose={() => setRemoving(null)} title="Remove a shared bill" size="md" sheet>
          <p className="text-sm text-gray-600 mb-2">
            <span className="font-medium text-[#003049]">{removing.name}</span> is on {removing.also_on.length + 1} {kindWord(src)}s of this PO:
          </p>
          <ul className="text-xs text-gray-500 mb-4 list-disc pl-5 space-y-0.5">
            <li>this one</li>
            {removing.also_on.map((o) => <li key={`${o.src}:${o.ref_id}`}>{o.label}</li>)}
          </ul>
          <div className="flex flex-wrap justify-end gap-2 max-sm:flex-col-reverse max-sm:[&>button]:h-11">
            <Button type="button" variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
            <Button type="button" variant="outline" onClick={() => doRemove(removing, false)}>Only this {kindWord(src)}</Button>
            <Button type="button" variant="danger" onClick={() => doRemove(removing, true)}>Every {kindWord(src)} on this PO</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
