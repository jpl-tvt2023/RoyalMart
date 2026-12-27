import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import Modal from '../../components/ui/Modal';
import Button from '../../components/ui/Button';
import { addOutboundPOLineReceipt, updateOutboundPOLineReceipt } from '../../api/outboundPOs.api';
import { listUsersLite } from '../../api/users.api';
import { listWarehouses } from '../../api/warehouses.api';
import { listStitchingParties } from '../../api/stitchingParties.api';
import { shareBillFile } from '../../api/billFiles.api';
import PendingBills from '../../components/bills/PendingBills';
import BillQueueList from '../../components/bills/BillQueueList';
import { useBillQueue } from '../../components/bills/useBillQueue';
import { NO_PENDING_BILLS, reasonOf } from '../../utils/billFiles';
import { ROLES } from '../../utils/roles';
import { sortByText } from '../../utils/sort';
import { checkerOptionsFor } from '../../utils/checkers';
import {
  fmtNum, STOCK_STAGE, umKind, receiptStageBlockReason, isCheckerStage, incomingLabel, noIncCodeMessage,
} from '../../utils/stitching';
import {
  EMPTY_RECEIPT, INCOMING_NO_MAX, NOTE_MAX,
  receiptFieldError, stageOptionsFor, defaultReceiptStage, receiptChoiceKey, fromReceiptChoiceKey,
  isStitchingLine, receiptUmKind, receiptTakesMetres,
  receiptUnitOptions, defaultReceiptUnit, receiptTypesLineQty, lineQtyOf,
  receiptDozensDerivable, receiptSettledDozens, receiptIsSale, receiptTakesChecker,
  outstandingOf, qtyDifference, offeredQtyDiffAction,
  receiptCountsDozens, metresPerDozen,
  receiptIsGraded, receiptGradeTotal, GRADE_FIELDS,
  receiptTakesParty, stagePartyOptions, lineForReceipt,
} from './receiptFields';

const inputBase = 'px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 focus:border-[#c1121f]';
const inputCls = `w-full ${inputBase}`;
const labelCls = 'block text-xs font-medium text-gray-600 mb-1';

function Field({ label, required, children, hint, className = '' }) {
  return (
    <div className={className}>
      <label className={labelCls}>
        {label}{required && <span className="text-red-500"> *</span>}
      </label>
      {children}
      {hint && <p className="mt-1 text-[11px] text-gray-400">{hint}</p>}
    </div>
  );
}

/**
 * What this delivery is over or under by, and what is being done about it.
 *
 * Measured against what was still OUTSTANDING when the delivery was entered, not
 * against the whole order — a part delivery is not a shortfall.
 *
 * Exactly one box is ever offered: you cannot write off a surplus or roll over a
 * shortfall, and a delivery that matches has nothing to explain. Ticking one
 * demands a reason, which is the whole point of recording it.
 *
 * DECIDED ONCE, on the delivery that raised it. An edit shows what was recorded
 * and does not re-open it — unwinding a write-off the line's Short has already
 * absorbed is what the Short cell on the line is for.
 */
function QtyDifference({ form, setField, line, isAdd }) {
  const outstanding = outstandingOf(line);
  // In the line's unit: a delivery counted in pcs against a line in doz is
  // measured by the dozens it makes (migration 112).
  const difference = qtyDifference(lineQtyOf(form, line), line);
  const offered = offeredQtyDiffAction(difference);
  const unit = line.unit_metric ? ` ${line.unit_metric}` : '';

  if (!isAdd) {
    if (!form.qty_diff_action) return null;
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-4 py-3 text-sm">
        <span className="font-medium text-amber-800">
          {form.qty_diff_action === 'write_off' ? 'Written off' : 'Rolled over'}
        </span>
        <span className="text-gray-600"> when this receipt was entered — {form.qty_diff_reason}</span>
        <p className="mt-1 text-[11px] text-gray-500">
          Change the line&apos;s Short to correct it.
        </p>
      </div>
    );
  }

  const toggle = (action) => setField(
    'qty_diff_action', form.qty_diff_action === action ? '' : action,
  );

  return (
    <div className="rounded-lg border border-gray-200 px-4 py-3">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <span className={labelCls}>Qty difference</span>
        <span className={`text-sm font-semibold ${
          difference == null || Math.abs(difference) < 0.005 ? 'text-gray-400'
            : difference < 0 ? 'text-amber-700' : 'text-[#003049]'
        }`}
        >
          {difference == null ? '—' : `${difference > 0 ? '+' : ''}${fmtNum(difference)}${unit}`}
        </span>
      </div>
      <p className="mt-0.5 text-[11px] text-gray-400">
        Against {fmtNum(outstanding)}{unit} still outstanding on this line
      </p>

      <div className="mt-3 flex flex-wrap gap-4">
        {[
          ['write_off', 'Write off', 'The shortfall is never coming — closes the line'],
          ['rollover', 'Rollover', 'Accept the excess'],
        ].map(([action, label, hint]) => (
          <label
            key={action}
            className={`flex items-start gap-2 text-sm ${
              offered === action ? 'text-[#003049]' : 'text-gray-300 cursor-not-allowed'
            }`}
          >
            <input
              type="checkbox"
              disabled={offered !== action}
              checked={form.qty_diff_action === action}
              onChange={() => toggle(action)}
              className="mt-0.5 accent-[#c1121f]"
            />
            <span>
              {label}
              {offered === action && <span className="block text-[11px] text-gray-400">{hint}</span>}
            </span>
          </label>
        ))}
      </div>

      {form.qty_diff_action && (
        <div className="mt-3">
          <label className={labelCls}>
            Reason<span className="text-red-500"> *</span>
          </label>
          <textarea
            rows={2}
            value={form.qty_diff_reason}
            onChange={e => setField('qty_diff_reason', e.target.value)}
            className={inputCls}
            maxLength={300}
            placeholder={form.qty_diff_action === 'write_off'
              ? 'e.g. mill cannot supply the balance'
              : 'e.g. mill sent a full taga'}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Add or edit one receipt against a PO line.
 *
 * Replaces the old inline row: eleven inputs across a table row was what pushed
 * the PO detail grid past the width it had, and a form gives each field a label
 * and room to breathe. `receipt` null means add mode.
 */
export default function ReceiptModal({ poId, line: lineProp, receipt, onClose, onSaved }) {
  const isAdd = !receipt;
  // An existing receipt booked with a stage keeps the Stitching rules after its
  // article is unticked; an add follows the tick (lineForReceipt, 2026-12-27).
  const line = lineForReceipt(lineProp, receipt);
  const [form, setForm] = useState(EMPTY_RECEIPT);
  const [saving, setSaving] = useState(false);
  // Bills to put on the receipt once it is saved.
  const [bills, setBills] = useState(NO_PENDING_BILLS);
  const { queue, send, dismiss } = useBillQueue();
  // Warehouse POCs, for the two stages that ask who checked the goods over.
  const [checkers, setCheckers] = useState([]);
  // Our warehouses: the Warehouse stage is one option per warehouse.
  const [warehouses, setWarehouses] = useState([]);
  // The stitching party master, for the Stage Party (115). null until loaded,
  // so validation judges only "required" in the meantime.
  const [parties, setParties] = useState(null);

  // Only articles that go through Stitching have a stage. Everything else on an
  // outbound PO is received and done with.
  const stitching = isStitchingLine(line);
  // What the delivery's unit means (umKind): a UM in dozens IS the dozen count,
  // one in metres IS the metres, and one in pieces is twelve to the dozen --
  // so the form asks only for what the UM does not already say.
  const kind = receiptUmKind(form, line);
  const stage = form.incoming_stage;
  // An edited receipt keeps its own warehouse on offer even if it was retired.
  const stageOptions = stageOptionsFor(kind, warehouses, receipt?.warehouse_id);
  // Named at the Warehouse stage of a stitching line, and on every receipt of
  // goods that never reach the Stitching page (migration 107).
  const warehouseName = stage === STOCK_STAGE || !stitching
    ? (warehouses.find(w => String(w.id) === String(form.warehouse_id))?.name || receipt?.warehouse_name || 'a warehouse')
    : null;
  // Goods off the Stitching page pick their warehouse directly: the active
  // ones, plus the one an edited receipt already sits in, so a retired
  // warehouse still shows rather than a blank -- the stage list's rule.
  const warehouseOptions = warehouses.filter(w => w.is_active || String(w.id) === String(receipt?.warehouse_id ?? ''));
  // Pieces to count from Stitching on; graded from Packing on; a sale at Third
  // Party. The stage is the form's first field, so all of this follows it.
  const dozens = receiptCountsDozens(line, stage);
  const graded = receiptIsGraded(line, stage);
  const sale = receiptIsSale(line, stage);
  // A Warehouse POC checks the goods over: on every receipt that never reaches
  // the Stitching page, and at a warehouse and Third Party on one that does.
  const takesChecker = receiptTakesChecker(line, stage);
  // The checker already on this receipt, from a stage that asked for it. An
  // older stitching receipt at an earlier stage may hold whoever typed it,
  // which is no checker.
  const storedChecker = !isAdd && receiptTakesChecker(line, receipt.incoming_stage)
    ? receipt.checked_by : null;
  // Normalised: a receipt off the Stitching page has a null stage, and the
  // form holds it as ''.
  const stageChanged = !isAdd && (stage || null) !== (receipt.incoming_stage || null);
  // A receipt with no checker stored (053's synthesized rows) stays editable
  // without inventing one, as with Bill No -- unless it is changing stage.
  const requireChecker = isAdd || stageChanged || storedChecker != null;
  // WHO HOLDS THE GOODS at Processing, Stitching or Packing (115): the party
  // whose book the Incoming No is in, and whose code prints before it. Once a
  // challan has gone out of the lot the party moves with the challans, so it is
  // changed on the Stitching page instead -- the server refuses it here.
  const takesParty = receiptTakesParty(line, stage);
  const storedParty = isAdd ? null : (receipt.stage_party_name || null);
  const partyLocked = !isAdd && !stageChanged && Number(receipt.challans_out) > 0;
  const partyOptions = stagePartyOptions(parties, stage, stageChanged ? null : storedParty);
  const pickedParty = (parties || []).find(p => String(p.name).toLowerCase()
    === String(form.stage_party_name ?? '').trim().toLowerCase()) || null;
  const takesMetres = receiptTakesMetres(line, kind);
  const metresFromQty = takesMetres && kind === 'metre';
  const dozensDerivable = receiptDozensDerivable(line, kind, stage);
  const settled = receiptSettledDozens(form, line, kind);
  const gradeTotal = receiptGradeTotal(form);
  const metres = metresFromQty ? form.received_qty : form.qty_in_metres;
  const dozenCount = graded ? (gradeTotal || '') : dozensDerivable ? (settled ?? '') : form.received_dozens;
  const perDozen = takesMetres ? metresPerDozen(metres, dozenCount) : null;
  const umLabel = form.unit_metric || line.unit_metric || '';
  const processingBlocked = stitching ? receiptStageBlockReason('Processing', kind) : null;
  // The units this delivery may be counted in (migration 112): the article's
  // arrival unit first, the unit ordered in, and an edited receipt's own.
  const unitOptions = receiptUnitOptions(line, receipt?.unit_metric || null);
  // The unit a new receipt starts in, as a primitive for the reset below.
  const startUnit = defaultReceiptUnit(line);
  // Counted in a unit other than the line's: what it counts against the order
  // is worked out (pcs against doz) or typed (mtr against Taga).
  const sameUnitAsLine = !line.unit_metric
    || String(umLabel).trim().toLowerCase() === String(line.unit_metric).trim().toLowerCase();
  const typesLineQty = receiptTypesLineQty(form, line);
  const orderQty = lineQtyOf(form, line);

  // A different unit can change what the goods are -- pieces cannot land at
  // Processing -- so the stage follows when it no longer fits. The order's
  // share is a different figure in a different unit, so it is typed afresh.
  const setUnit = (unit) => setForm((f) => {
    const next = { ...f, unit_metric: unit, line_qty: '' };
    if (stitching && f.incoming_stage && receiptStageBlockReason(f.incoming_stage, umKind(unit))) {
      next.incoming_stage = defaultReceiptStage(umKind(unit));
      next.warehouse_id = '';
    }
    return next;
  });

  // A receipt that never had a bill number (migration 053 synthesized those from
  // the legacy flat `received` value) stays editable without inventing one —
  // matching what the server enforces.
  const hadBillNo = !isAdd && !!String(receipt.bill_no ?? '').trim();

  useEffect(() => {
    setForm(isAdd ? {
      ...EMPTY_RECEIPT,
      // The unit the goods arrive in when the article has one (Socks in pcs,
      // fabric in mtr -- migration 112), else the one ordered in.
      unit_metric: startUnit,
      // The first stage this delivery may take: Processing for fabric that has
      // metres, Stitching for anything bought in dozens or pieces.
      incoming_stage: stitching ? defaultReceiptStage(umKind(startUnit)) : '',
    } : {
      received_qty: receipt.received_qty ?? '',
      // A receipt taken before migration 084 has none of its own, so it shows
      // the line's -- which is the unit it was counted in, just never recorded.
      unit_metric: receipt.unit_metric || line.unit_metric || '',
      // The order's share, when it was typed (mtr against Taga). Worked out or
      // not needed otherwise.
      line_qty: receipt.line_qty ?? '',
      received_rate: receipt.received_rate ?? '',
      bill_no: receipt.bill_no ?? '',
      incoming_no: receipt.incoming_no ?? '',
      process_rate: receipt.process_rate ?? '',
      incoming_stage: receipt.incoming_stage ?? '',
      // Which warehouse: at the Warehouse stage read off its prefix, and off
      // the Stitching page the receipt's own (107). Blank on an older receipt
      // of that kind -- the save asks for one.
      warehouse_id: receipt.warehouse_id ?? '',
      qty_in_metres: receipt.qty_in_metres ?? '',
      // Omitted here once, which made every dozen-stage receipt uneditable: the
      // field rendered blank, validation demanded a count, and the real value
      // sat in the database with no way to retype it.
      received_dozens: receipt.received_dozens ?? '',
      // Recorded once, when the delivery was entered. Shown on an edit, never
      // re-decided there -- corrections go through the line's Short cell.
      qty_diff_action: receipt.qty_diff_action ?? '',
      qty_diff_reason: receipt.qty_diff_reason ?? '',
      // A receipt at Packing or a warehouse taken before migration 089 has
      // none, and shows 0s to fill in -- the save asks for them.
      fresh_dozens: String(receipt.fresh_dozens ?? 0),
      second_dozens: String(receipt.second_dozens ?? 0),
      third_dozens: String(receipt.third_dozens ?? 0),
      note: receipt.note ?? '',
      // The hand-over. Checked By is carried into the form only where it is a
      // question (receiptTakesChecker) -- an older stitching receipt at an
      // earlier stage may hold whoever entered it, which is no checker.
      outbound_bill_no: receipt.outbound_bill_no ?? '',
      checked_by: !stitching || isCheckerStage(receipt.incoming_stage) ? (receipt.checked_by ?? '') : '',
      stage_party_name: receipt.stage_party_name ?? '',
    });
  // Primitives, not the line object: the page may hand over a fresh object on
  // any render, and resetting on identity would wipe what the user is typing.
  }, [receipt, isAdd, line.unit_metric, startUnit, stitching]);

  // The Checked By list. Every receipt off the Stitching page asks, and on a
  // stitching line the stage can change under the user, so it is fetched once
  // with the form.
  useEffect(() => {
    listUsersLite({ role: ROLES.WAREHOUSE_POC })
      .then(users => setCheckers(sortByText(users || [], u => u.name)))
      .catch(() => setCheckers([]));
  }, []);

  // Fetched when the form opens, so a warehouse added in Purchase Config a
  // minute ago is already on offer here -- as a stage option on a stitching
  // line, and as the Warehouse field on everything else.
  useEffect(() => {
    listWarehouses()
      .then(rows => setWarehouses(rows || []))
      .catch(() => {
        setWarehouses([]);
        toast.error('Could not load the warehouse list');
      });
  }, []);

  // Fetched when the form opens, like the warehouses: a code set in Purchase
  // Config a minute ago is already here.
  useEffect(() => {
    listStitchingParties()
      .then(rows => setParties(sortByText(rows || [], p => p.name)))
      .catch(() => {
        setParties(null);
        toast.error('Could not load the stitching party list');
      });
  }, []);

  const setField = (field, value) => setForm((f) => ({ ...f, [field]: value }));

  // Puts the pending bills on the saved receipt: the new files (and on each
  // receipt they also cover), then the bills picked from this PO.
  const sendBills = async (rid) => {
    const problems = [];
    let added = 0;
    if (bills.files.length) {
      const out = await send(bills.files, { src: 'receipt', id: rid, also: bills.covers });
      added += out.added.length;
      out.failed.forEach((f) => problems.push(`${f.name}: ${f.error}`));
    }
    for (const b of bills.picked) {
      try {
        const out = await shareBillFile(b.file_id, [{ src: 'receipt', id: rid }]);
        const mine = out.skipped.find((s) => s.src === 'receipt' && Number(s.ref_id) === rid);
        if (mine) problems.push(`${b.name}: ${mine.reason}`);
        else added += 1;
      } catch (err) {
        problems.push(`${b.name}: ${reasonOf(err)}`);
      }
    }
    if (problems.length) {
      toast.error(`The receipt is saved, but ${problems.length === 1 ? 'a bill' : `${problems.length} bills`} couldn't be added — ${problems.join('; ')}. Add ${problems.length === 1 ? 'it' : 'them'} with Add bill in the receipts table.`, { duration: 10000 });
    } else if (added) {
      toast.success(`${added} bill${added > 1 ? 's' : ''} attached`);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    const err = receiptFieldError(form, {
      requireBillNo: isAdd || hadBillNo, requireChecker, line,
      party: { parties, stored: storedParty, stageMoved: stageChanged },
    });
    if (err) { toast.error(err); return; }
    setSaving(true);
    try {
      const billNo = String(form.bill_no ?? '').trim();
      const payload = {
        received_qty: Number(form.received_qty),
        received_rate: Number(form.received_rate),
        // The unit it was counted in -- the line's, or the arrival unit (112).
        // On an edit only when it moved: a restated unit re-runs the server's
        // forwarded-lot guards for nothing.
        ...(String(form.unit_metric ?? '').trim()
          && (isAdd || String(form.unit_metric).trim().toLowerCase()
            !== String(receipt.unit_metric || line.unit_metric || '').trim().toLowerCase())
          ? { unit_metric: String(form.unit_metric).trim() } : {}),
        // What it counts against the order, only where nothing converts it.
        ...(typesLineQty ? { line_qty: Number(form.line_qty) } : {}),
        incoming_no: String(form.incoming_no ?? '').trim() || null,
        process_rate: form.process_rate === '' ? null : Number(form.process_rate),
        note: String(form.note ?? '').trim() || null,
      };
      if (stitching) {
        payload.incoming_stage = form.incoming_stage || null;
        // Into the Warehouse stage, which warehouse -- its prefix follows.
        if (form.incoming_stage === STOCK_STAGE) payload.warehouse_id = Number(form.warehouse_id);
        // Who holds the goods there (115). Restating the stored one is fine:
        // the server judges only a party new to this receipt.
        if (takesParty) payload.stage_party_name = String(form.stage_party_name ?? '').trim();
        // Sent only when typed: a UM in metres is copied across by the server,
        // and goods bought in dozens or pieces carry none.
        payload.qty_in_metres = takesMetres && !metresFromQty && form.qty_in_metres !== ''
          ? Number(form.qty_in_metres) : null;
        if (graded) {
          for (const [, col] of GRADE_FIELDS) payload[col] = Number(form[col]) || 0;
          payload.received_dozens = gradeTotal;
        } else {
          // A UM-settled count is written by the server; only a typed one is sent.
          payload.received_dozens = dozens && !dozensDerivable && form.received_dozens !== ''
            ? Number(form.received_dozens) : null;
        }
        if (sale) {
          payload.incoming_no = null;
          payload.outbound_bill_no = String(form.outbound_bill_no ?? '').trim();
        }
      } else {
        // Where goods off the Stitching page were received (107) -- sent on
        // every save, so an older receipt with none is filled in on its edit.
        payload.warehouse_id = Number(form.warehouse_id);
      }
      // Sent on an add, and on an edit only when it is new to this receipt: the
      // stage moved, or a different checker was picked. An older receipt whose
      // stored name is not a Warehouse POC then still saves an unrelated edit
      // -- the server judges whatever is sent.
      if (takesChecker && (isAdd || stageChanged
          || String(form.checked_by ?? '') !== String(receipt.checked_by ?? ''))) {
        payload.checked_by = Number(form.checked_by);
      }
      // Only ever decided on the delivery that raised the difference.
      if (isAdd && form.qty_diff_action) {
        payload.qty_diff_action = form.qty_diff_action;
        payload.qty_diff_reason = form.qty_diff_reason.trim();
      }
      let savedId;
      if (isAdd) {
        payload.bill_no = billNo || null;
        savedId = (await addOutboundPOLineReceipt(poId, line.id, payload)).id;
        toast.success('Receipt added');
      } else {
        // Omit bill_no entirely for a receipt that never had one, rather than
        // sending an explicit null. The server validates only the fields
        // actually present, so a null would count as touching it and trip the
        // mandatory rule on an edit that has nothing to do with the bill number.
        if (billNo || hadBillNo) payload.bill_no = billNo || null;
        await updateOutboundPOLineReceipt(poId, line.id, receipt.id, payload);
        savedId = receipt.id;
        toast.success('Receipt updated');
      }
      // The bill goes on once the receipt is saved. A bill that fails leaves
      // the receipt saved: it can be added again with Add bill in the receipts table.
      if (savedId) await sendBills(Number(savedId));
      onSaved();
    } catch (err2) {
      toast.error(err2.response?.data?.message || (isAdd ? 'Failed to add receipt' : 'Failed to update receipt'));
    } finally {
      setSaving(false);
    }
  };

  const articleLabel = `${line.category} · ${line.item_name}${line.variant ? ` · ${line.variant}` : ''}`;

  // What the stage hint says. A warehouse and Third Party end the chain in two
  // different ways, and a disabled Processing says why.
  const stageHint = stage === STOCK_STAGE
    ? `Goods received straight into ${warehouseName} are the end of the chain — checked in by a Warehouse POC, and recorded as Closed`
    : sale
      ? 'Sold straight on to a buyer — no incoming number; our outbound bill and a Warehouse POC instead'
      : processingBlocked
        ? `Processing is not available: ${processingBlocked.split(' — ')[0].toLowerCase()}`
        : 'Where these goods arrived — the fields below follow from it';

  // What the Incoming No will print as (115): the Stage Party's code at a
  // job-work stage, so staff see "VM-41" while typing 41.
  const typedNo = String(form.incoming_no ?? '').trim();
  const partyCode = String(pickedParty?.inc_code ?? '').trim();
  const incomingHint = !stitching
    ? 'The gate register number, digits only'
    : stage === STOCK_STAGE
      ? `${warehouseName}'s gate register number, digits only — its code prints before it`
      : !takesParty
        ? 'The gate register number, digits only'
        : !pickedParty
          ? 'Digits only — pick the Stage Party above, and its code prints before the number'
          : !partyCode
            ? noIncCodeMessage(pickedParty.name)
            : typedNo
              ? `Digits only — shown as ${incomingLabel(partyCode, typedNo)}`
              : `Digits only — shown as ${partyCode}-<number>`;

  return (
    <Modal isOpen onClose={onClose} title={isAdd ? 'Add Receipt' : 'Edit Receipt'} size="lg">
      <form onSubmit={submit} className="space-y-4">
        <div className="rounded-lg bg-gray-50 border border-gray-200 px-4 py-3 text-sm">
          <div className="font-medium text-[#003049]">{articleLabel}</div>
          <div className="text-gray-500 text-xs mt-0.5">
            Ordered {line.qty}{line.unit_metric ? ` ${line.unit_metric}` : ''} @ {line.rate}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {/* THE STAGE, first: everything below -- metres, dozens, grades, the
              Third Party hand-over -- reshapes to it, so it is answered before
              anything is typed. Processing is shown disabled, not hidden, for
              goods that have no metres, and the hint says why. */}
          {stitching && (
            <Field label="Stage" required hint={stageHint} className="sm:col-span-2">
              {/* A warehouse is picked here by name: the option sets the stage
                  and which warehouse together. */}
              <select
                value={receiptChoiceKey(form)}
                onChange={e => setForm(f => ({ ...f, ...fromReceiptChoiceKey(e.target.value) }))}
                className={inputCls}
              >
                <option value="">Stage…</option>
                {stageOptions.map(o => (
                  <option key={o.value} value={o.value} disabled={o.disabled}>
                    {o.label}{o.disabled ? ' (not available)' : ''}
                  </option>
                ))}
              </select>
            </Field>
          )}

          {/* WHO HOLDS THE GOODS there (115), straight under the Stage: the
              party whose book the Incoming No is in. Its Inc No code prints
              before the number, so a party without one can't be picked. */}
          {takesParty && (
            <Field
              label="Stage Party"
              required
              className="sm:col-span-2"
              hint={partyLocked
                ? 'Challans have gone out of this lot — change its Stage Party on the Stitching page'
                : pickedParty && !String(pickedParty.inc_code ?? '').trim()
                  ? noIncCodeMessage(pickedParty.name)
                  : `Who holds the goods at ${stage} — the Incoming No is a number in their book`}
            >
              <select
                value={form.stage_party_name}
                onChange={e => setField('stage_party_name', e.target.value)}
                className={inputCls}
                disabled={partyLocked}
              >
                <option value="">Stage Party…</option>
                {partyOptions.map(p => (
                  <option key={p.name} value={p.name}>
                    {p.name}{p.inc_code ? ` (${p.inc_code})` : ' — no Inc No code'}
                  </option>
                ))}
              </select>
            </Field>
          )}

          {/* Goods that never reach the Stitching page have no stage, but they
              land in one of our warehouses -- asked first, in the Stage's slot
              (migration 107). */}
          {!stitching && (
            <Field label="Warehouse" required hint="Where these goods were received" className="sm:col-span-2">
              <select
                value={form.warehouse_id === '' || form.warehouse_id == null ? '' : String(form.warehouse_id)}
                onChange={e => setField('warehouse_id', e.target.value)}
                className={inputCls}
              >
                <option value="">Warehouse…</option>
                {warehouseOptions.map(w => (
                  <option key={w.id} value={String(w.id)}>
                    {w.name}{w.is_active ? '' : ' (retired)'}
                  </option>
                ))}
              </select>
            </Field>
          )}

          <Field
            label="Received Qty"
            required
            hint={umLabel ? `In ${umLabel}${sameUnitAsLine ? ', as ordered' : ''}` : undefined}
          >
            <input
              type="number" min={0.01} step="0.01"
              value={form.received_qty}
              onChange={e => setField('received_qty', e.target.value)}
              className={inputCls}
              required
              autoFocus
            />
          </Field>

          {/* The unit the quantity above is in. The one the line was ordered in,
              or -- where the Outbound Product List names one ("Receive in",
              migration 112) -- the unit the goods arrive and are billed in,
              offered first: Socks in pcs against doz, fabric in mtr against
              Taga. The line still counts in its own unit, through the box
              beside this one. Stored on the receipt (084) so a later edit to
              the line cannot reinterpret a past delivery; the server refuses
              any unit not offered here. */}
          {unitOptions.length > 1 ? (
            <Field
              label="UM"
              required
              hint={sameUnitAsLine ? 'As ordered on the line' : `As received — the line is ordered in ${line.unit_metric}`}
            >
              <select
                value={form.unit_metric || ''}
                onChange={e => setUnit(e.target.value)}
                className={inputCls}
              >
                {unitOptions.map(u => (
                  <option key={u} value={u}>
                    {u}{String(u).toLowerCase() === String(line.unit_metric || '').toLowerCase() ? ' (as ordered)' : ''}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Field label="UM" required hint="As ordered on the line">
              <input
                value={form.unit_metric || ''}
                disabled
                className={`${inputCls} bg-gray-50 text-gray-500`}
              />
            </Field>
          )}

          {/* What a delivery counted in another unit counts against the ORDER,
              in the line's unit -- the figure its Received, Pending and the Qty
              difference use. Pieces against dozens are worked out; nothing
              converts metres to Taga (a Taga varies by roll), so that is
              counted and typed, as the Taga count always was. */}
          {!sameUnitAsLine && (typesLineQty ? (
            <Field
              label={`Qty in ${line.unit_metric}`}
              required
              hint={`How many of the ${fmtNum(line.qty)} ${line.unit_metric} ordered — what the order counts`}
            >
              <input
                type="number" min={0.01} step="0.01"
                value={form.line_qty}
                onChange={e => setField('line_qty', e.target.value)}
                className={inputCls}
              />
            </Field>
          ) : (
            <Field
              label="Counts against the order"
              hint={`${fmtNum(form.received_qty || 0)} ${umLabel} in ${line.unit_metric} — worked out for you`}
            >
              <input
                value={orderQty == null ? '' : `${fmtNum(orderQty)} ${line.unit_metric}`}
                disabled
                className={`${inputCls} bg-gray-50 text-gray-500`}
              />
            </Field>
          ))}

          {/* Fabric is bought in taga and worked in metres, and no factor
              converts the two — the user counts and enters it. A UM that IS
              metres says so itself, and anything bought in dozens or pieces
              has no metres at all. Next to Received Qty because they describe
              the same delivery. */}
          {takesMetres && (metresFromQty ? (
            <Field label="Qty in metres" hint={`Same as Received Qty — the UM is ${umLabel}`}>
              <input value={form.received_qty === '' ? '' : fmtNum(form.received_qty)} disabled className={`${inputCls} bg-gray-50 text-gray-500`} />
            </Field>
          ) : (
            <Field
              label="Qty in metres"
              required
              hint="What the Stitching page counts — work it out and enter it"
            >
              <input
                type="number" min={0.01} step="0.01"
                value={form.qty_in_metres}
                onChange={e => setField('qty_in_metres', e.target.value)}
                className={inputCls}
              />
            </Field>
          ))}

          {/* Goods bought in already stitched or later arrive as countable
              pieces. A UM in dozens is that count already, and goods by the
              piece is twelve to the dozen -- shown, not asked. */}
          {dozens && !graded && (dozensDerivable ? (
            <Field
              label="Dozens Received"
              hint={umKind(umLabel) === 'piece'
                ? `${fmtNum(form.received_qty || 0)} ${umLabel} ÷ 12 — worked out for you`
                : `Same as Received Qty — the UM is ${umLabel}`}
            >
              <input value={settled == null ? '' : fmtNum(settled)} disabled className={`${inputCls} bg-gray-50 text-gray-500`} />
            </Field>
          ) : (
            <Field
              label="Dozens Received"
              required
              hint="How many dozen arrived on this delivery"
            >
              <input
                type="number" min={0.01} step="0.01"
                value={form.received_dozens}
                onChange={e => setField('received_dozens', e.target.value)}
                className={inputCls}
              />
            </Field>
          ))}

          {/* Goods bought in at Packing, a warehouse or Third Party arrive graded,
              exactly as a challan into those stages does: one box per grade, 0
              until filled in, and Dozens Received is their sum -- or, when the
              UM already says how many dozens came, the split of that figure. */}
          {graded && (
            <Field
              label="Dozens Received, by grade"
              required
              hint={dozensDerivable
                ? `Total ${gradeTotal} dozen — must add up to ${settled == null ? 'the Received Qty' : `${fmtNum(settled)} dozen`}`
                : `Total ${gradeTotal} dozen — enter at least one grade`}
              className="sm:col-span-2"
            >
              <div className="grid grid-cols-3 gap-2">
                {GRADE_FIELDS.map(([gradeType, col]) => (
                  <label key={col} className="block">
                    <span className="block text-[11px] text-gray-500 mb-0.5">{gradeType}</span>
                    <input
                      type="number" min={0} step="0.01"
                      value={form[col]}
                      onChange={e => setField(col, e.target.value)}
                      className={inputCls}
                    />
                  </label>
                ))}
              </div>
            </Field>
          )}

          {dozens && takesMetres && (
            <Field label="Metre per Dozen" hint="Metres divided by dozens — worked out for you">
              <input
                value={perDozen == null ? '' : fmtNum(perDozen)}
                disabled
                className={`${inputCls} bg-gray-50 text-gray-500`}
              />
            </Field>
          )}

          <Field label="Received Rate" required hint={`Agreed rate on the line is ${line.rate}`}>
            <input
              type="number" min={0} step="0.001"
              value={form.received_rate}
              onChange={e => setField('received_rate', e.target.value)}
              className={inputCls}
              required
            />
          </Field>

          <Field label="Process Rate" hint="Cost of processing up to the stage received at">
            <input
              type="number" min={0} step="0.01"
              value={form.process_rate}
              onChange={e => setField('process_rate', e.target.value)}
              className={inputCls}
            />
          </Field>

          <Field label="Bill No" required={isAdd || hadBillNo}>
            <input
              value={form.bill_no}
              onChange={e => setField('bill_no', e.target.value)}
              className={inputCls}
              maxLength={INCOMING_NO_MAX}
            />
          </Field>

          {/* A sale takes no incoming number -- nothing arrives anywhere -- and
              records our outbound bill instead, as a challan into Third Party
              does. */}
          {sale ? (
            <Field label="Outbound Bill No" required hint="Our invoice to the buyer — the only handle on goods that have left">
              <input
                value={form.outbound_bill_no}
                onChange={e => setField('outbound_bill_no', e.target.value)}
                className={inputCls}
                maxLength={INCOMING_NO_MAX}
              />
            </Field>
          ) : (
            <Field
              label="Incoming No"
              required={stitching}
              hint={incomingHint}
            >
              {/* Not stripped as it is typed: an older receipt's non-numeric
                  number shows as it is, and Save says what is wrong with it. */}
              <input
                value={form.incoming_no}
                onChange={e => setField('incoming_no', e.target.value)}
                className={inputCls}
                inputMode="numeric"
                maxLength={INCOMING_NO_MAX}
                placeholder="e.g. 0077"
              />
            </Field>
          )}

          {/* Who checked the goods over, a Warehouse POC: on every receipt that
              never reaches the Stitching page, and at the two stages a challan
              asks it too -- into our warehouse, and out to a buyer. An older
              receipt's stored name stays selectable even if it is not one, so
              an unrelated edit does not blank it. */}
          {takesChecker && (
            <Field
              label="Checked By"
              required={requireChecker}
              hint={sale ? 'Who checked the goods out' : `Who received the goods at ${warehouseName}`}
            >
              <select
                value={form.checked_by === '' || form.checked_by == null ? '' : String(form.checked_by)}
                onChange={e => setField('checked_by', e.target.value)}
                className={inputCls}
              >
                <option value="">Select…</option>
                {checkerOptionsFor(checkers, storedChecker, receipt?.checked_by_name).map(o => (
                  <option key={o.value} value={String(o.value)}>{o.label}</option>
                ))}
              </select>
            </Field>
          )}

          {/* A paragraph for whoever reads this PO next. Shown in full, wrapped,
              in the receipts table. */}
          <Field label="Note" hint={`Optional — up to ${NOTE_MAX} characters`} className="sm:col-span-2">
            <textarea
              rows={3}
              value={form.note}
              onChange={e => setField('note', e.target.value)}
              className={inputCls}
              maxLength={NOTE_MAX}
              placeholder="e.g. Two bales arrived damp — vendor informed"
            />
          </Field>
        </div>

        <QtyDifference
          form={form}
          setField={setField}
          line={line}
          isAdd={isAdd}
        />

        {/* The bill itself, as a file or a photo, or one already on another
            receipt of this PO. Sent once the receipt is saved. */}
        {poId && (
          <>
            <PendingBills
              poId={poId}
              src="receipt"
              selfId={receipt?.id ?? null}
              current={Number(receipt?.bill_file_count) || 0}
              value={bills}
              onChange={setBills}
              disabled={saving}
            />
            <BillQueueList queue={queue} onDismiss={dismiss} />
          </>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={saving}>{isAdd ? 'Add Receipt' : 'Save Receipt'}</Button>
        </div>
      </form>
    </Modal>
  );
}
