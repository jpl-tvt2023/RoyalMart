import { useState } from 'react';
import toast from 'react-hot-toast';
import { Printer } from 'lucide-react';
import Modal from '../../components/ui/Modal';
import Button from '../../components/ui/Button';
import { printLabelBatch } from '../../api/station.api';
import {
  ALREADY_PRINTED, articleLabel, isPrinted, packSizeLabel, keyCountLabel, printCountLabel,
} from '../../utils/barcodeStation';
import { loadKeyEncoder, pageOf, printedText, toPrintJob } from './stationHelpers';

// Print an entry's labels from the station -- the whole batch, ONCE (client,
// 2026-12-16) -- without a sticker or a key ever appearing on screen. The keys
// come back from the logged print call and go straight to PrintPortal. There is
// no range and no reprint: a second print gets a 409 (ALREADY_PRINTED), shown
// here, and `onStale` refreshes the list so the row shows it is printed.
export default function PrintLabelsModal({ batch, operator, printMode, label, onClose, onJob, onStale }) {
  const n = batch.label_count;
  const page = pageOf(label);
  const [error, setError] = useState(isPrinted(batch) ? printedText(batch) : '');
  const [done, setDone] = useState(isPrinted(batch));
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (done) return;
    setBusy(true);
    try {
      const [data, encode] = await Promise.all([printLabelBatch(batch.id, operator), loadKeyEncoder()]);
      onJob(toPrintJob(data, encode));
    } catch (ex) {
      const status = ex.response?.status;
      const message = ex.response?.data?.message || 'Print failed';
      if (status === 400 || status === 409) setError(message);
      else if (status !== 401) toast.error(message);
      if (status === 409 && message === ALREADY_PRINTED) {
        setDone(true);
        onStale?.();
      }
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={`Print batch #${batch.id}`} size="md">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <div className="text-sm bg-gray-50 rounded-lg p-3 space-y-0.5">
          <p className="font-medium text-[#003049]">
            {batch.vendor_name}{batch.stitching_party_name ? ` · ${batch.stitching_party_name}` : ''}
          </p>
          <p className="text-gray-600">{articleLabel(batch)}</p>
          <p className="text-gray-600">
            Pack of {packSizeLabel(batch)} · {keyCountLabel(n)} · {printCountLabel(batch.print_count)}
          </p>
        </div>

        {!done && (
          <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            All {n} label{n !== 1 ? 's' : ''} print together, and <strong>only once</strong> — there is no reprint.
            Make sure the label printer is on and loaded first.
          </p>
        )}

        {printMode === 'direct' ? (
          <p className="text-xs text-gray-500">The labels go straight to the label printer. Nothing is shown on screen.</p>
        ) : (
          <p className="text-xs text-gray-500">
            Your browser&apos;s print dialog will open. Pick the label printer, set the paper to {page.widthMm} ×{' '}
            {page.pageHeightMm} mm, scale 100% (Actual size), margins None, and turn off headers and footers.
          </p>
        )}

        {error && <p className="text-sm text-[#c1121f]">{error}</p>}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" loading={busy} disabled={done}><Printer size={15} /> Print</Button>
        </div>
      </form>
    </Modal>
  );
}
