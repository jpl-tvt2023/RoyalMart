# Outbound — Manual QA Checklist

Pre-merge/pre-deploy regression pass for the outbound vendors + outbound purchase
orders feature. Run this against the test environment
(https://royalmartportalfrontend-test.vercel.app, backend
https://royalmartportal-test.vercel.app/api — both pinned to `feature/Rahul`)
before/after the merge to `main`. Covers UI behaviors the automated backend
suite (`tests/outboundVendors.test.js`, `tests/outboundPOs.test.js`) can't
reach — inline editing, exports, dropdown fallbacks, and history rendering.

No seeded user currently holds the `Purchase_Head` role, so a few checks below
need one-time setup via Admin → User Management: tag a test user
`Purchase_Head` before starting.

## Outbound Vendors page (`/outbound/vendors`)

- [ ] Add Vendor modal: switching a mapping row's Category clears that row's
      Item Name (no stale value survives a category switch).
- [ ] Choosing "Others" swaps the Item Name dropdown for a free-text input,
      live, mid-row.
- [ ] Client-side validation blocks submit (before hitting the network) for:
      empty name, zero article rows, a row with a blank item name.
- [ ] Duplicate name on save shows the 409 inline in the modal (not a toast).
- [ ] Deactivate (Power icon) has no confirm dialog — toggles immediately.
      Reactivate the same way. Status badge updates without a page reload.
- [ ] History drawer on a vendor shows create/update/deactivate entries with
      field diffs.
- [ ] **Known gap — confirm, don't debug**: do a Bulk Upload that touches an
      existing vendor, then open that vendor's History. The bulk action will
      **not** appear (bulk-upsert audit rows are written with no entity id, so
      the History endpoint can never retrieve them — confirmed in code, not a
      test bug). Decide if this needs a follow-up ticket.
- [ ] Download XLSX: columns are exactly `vendor_name, category, item_name,
      variant`. A vendor with zero mappings still exports one row (blank
      category/item_name), not a dropped vendor.
- [ ] Bulk Upload modal: only `.xlsx` accepted; Template button downloads
      headers + one sample row; after a successful upload the Upload button
      stays disabled until you close and reopen the modal (no double-submit).
- [ ] Round-trip: Download XLSX → edit a cell → re-upload via Bulk Upload →
      confirm `updated` vs `skipped: mapping already exists` counts match what
      you changed.

## Outbound PO List (`/outbound/purchase-orders`)

- [ ] **Inline grid editing** (qty/rate/received/short/Approved By edited
      directly in the list): editing a row marks it dirty (Save icon appears
      in Actions) without auto-saving. Two different rows track dirty state
      independently.
- [ ] **Save failure does not revert the edit.** On a PO with no Approved By
      set yet, edit a qty inline and click Save without picking an approver →
      expect the 400 toast, and confirm the qty you typed is still in the
      input (not reverted), so you can add the approver and retry without
      re-typing.
- [ ] After a successful inline save, the dirty flag clears and the Save icon
      disappears.
- [ ] Inline editing is fully disabled on a `Deleted` PO (no inputs, no Save
      icon path).
- [ ] Default filter view loads with Status = "Open" — Deleted/Closed rows are
      hidden until you explicitly pick "All" or "Deleted".
- [ ] **Approved By dropdown fallback**: using the `Purchase_Head`-tagged user
      you set up, approve a PO, then remove that role from the user via User
      Management. Reopen the PO list — the dropdown should still show that
      user, suffixed "(not Purchase Head)", not silently blank the approver.
- [ ] Sortable columns (id, vendor, status, po_date, approved_by, updated_at,
      updated_by) all actually re-sort, including the computed ones.
- [ ] Page-size choice persists across navigating away and back.
- [ ] **XLSX export** columns are exactly `order_no, vendor, company, status,
      approved_by, order_date, category, item_name, variant, qty, rate,
      received, short, pending, last_updated_by, last_updated_at`. Filter to
      more than one page of results and confirm the export includes ALL
      filtered rows, not just the visible page.
- [ ] A PO with zero lines exports one blank-article row, same as the vendor
      export fallback.

## Outbound PO Detail (`/outbound/purchase-orders/new` and `/:id`)

- [ ] **Vendor lock**: the Vendor dropdown is genuinely unclickable (not just
      greyed-out styling) on an existing PO — only selectable when creating a
      new PO.
- [ ] **Line grandfathering**: create a PO with a line, then edit that
      vendor's article config to remove that mapping, then reopen the PO. The
      removed line shows in the article dropdown labeled "(removed from
      vendor config)", stays selected and savable — but adding a brand-new
      line only offers currently-valid vendor mappings (the removed one isn't
      offered as a choice for a new line).
- [ ] Changing vendor on a new (unsaved) PO resets every line's article
      selection — no stale article survives the swap.
- [ ] Status field is read-only and live-previews as you edit received/short,
      before saving.
- [ ] Approved By is optional when creating a new PO, but required (blocked
      client-side, before any network call) when editing an existing one.
- [ ] A `Deleted` PO opened directly by URL is fully read-only: inputs
      disabled, Save/Cancel hidden.
- [ ] History drawer shows create + every update, including ones made via the
      List page's inline editor (both write through the same PATCH). Check
      whether `company_id`/`approved_by` diffs show a name or a raw numeric ID
      — currently these two fields aren't in the label-resolution map used by
      other entity types, so expect raw IDs unless that's been fixed.

## Receipt UM, Stitching columns, and the challan key

New in this change — see migrations `084` and `085`.

- [ ] **Add Receipt asks for UM**, sitting right after Received Qty and
      pre-filled with the line's own unit (`taga` on the two fabric articles).
      It is required — clearing it blocks submit client-side with "UM is
      required", before any network call.
- [ ] An article listed under ONE unit shows UM as a plain disabled box, not a
      one-item dropdown. An article listed under several shows a real select
      offering exactly those units.
- [ ] The saved receipt shows its UM in the new column **between Recd Qty and
      Qty in metres** on the PO detail grid. The "Add receipt" row still spans
      the full receipt block (colspan bumped to 12 — check nothing is off by
      one column).
- [ ] Editing a receipt keeps the stored UM rather than resetting to the line's.
      Changing it shows a `unit_metric` old → new diff in the History drawer.
- [ ] A receipt entered BEFORE this change shows the line's unit rather than a
      dash (migration 084 backfilled it).
- [ ] The Journey drawer no longer prints "entered by …".
- [ ] **Checked By / PCL Inc No**: a challan to Panchal asks for both, a
      challan to Third Party asks for Checked By + Outbound Bill No, and
      neither field appears on a challan to Stitching or Packing. The Checked
      By list holds Warehouse_POC users only.
- [ ] **Add / Edit Receipt asks for Checked By where the goods are checked
      over**, listing Warehouse_POC users only, and refuses to save without
      it:
      - on **every** receipt for a line without "Goes through Stitching"
        (packaging, barcodes);
      - on a stitching line, only when the Stage is **a warehouse** (Panchal,
        or any other in the list) or **Third Party** (the stages a challan
        asks it). Switch the Stage to Processing / Stitching / Packing and the
        field goes.
- [ ] On the PO detail page the Checked By column shows `—` for stitching
      receipts at Processing / Stitching / Packing (e.g. PO 055). Everywhere
      else it shows the stored name, and a name that is not a Warehouse POC
      reads `Name (not Warehouse POC)` — packaging receipts entered from
      21 Sep 2026 hold whoever typed them.
- [ ] Edit such an older receipt: it opens showing `Name (not Warehouse
      POC)`, an unrelated edit (Note) still saves, and picking a Warehouse POC
      replaces it and clears the flag.
- [ ] Edit a Stitching receipt and move it to Panchal: Checked By starts
      empty and must be picked before it saves.
- [ ] Editing a receipt that was taken at a dozen stage (incl. Panchal) opens
      with its Dozens Received filled in and saves without retyping it.
- [ ] **Challan key**: raising the same challan number twice to the SAME party
      is refused with "Challan X has already been used for <party>" — including
      when the two are on different lots. The same number to a DIFFERENT party
      is accepted, even on one lot.
- [ ] Editing a challan onto a number+party pair that already exists is refused;
      renaming just the party onto a clashing pair is refused too.
- [ ] Withdrawing a challan still frees its number for re-entry to that party.

## Stages renamed, Gray removed, dozens from Stitching on, challan lines

New in this change — see migration `087` (run `node src/migrations/preflight-087.js`
first; it must report 0 Gray rows).

**Purchase orders**
- [ ] `/outbound/purchase-orders`: long Vendor, Category, Item Name and Variant
      values wrap onto a second line inside a narrower column instead of
      stretching the table sideways.
- [ ] PO Details: the Article column is narrower. On an approved (read-only) PO
      the article shows as wrapped text (category small and grey above
      `item · variant`); on an editable line it stays a dropdown and the full
      name shows on hover.
- [ ] Add Receipt on a fabric line opens with **Processing** pre-selected. The
      Stage list offers Processing, Stitching, Packing, Panchal — **no Gray**.
- [ ] Picking Panchal shows the hint "… checked in by a Warehouse POC, and
      recorded as Closed". After saving, the lot sits on the Panchal tab as **Closed**
      (untick the status filter to see it) and can be reopened.

**Stitching page**
- [ ] Tabs read **Processing, Stitching, Packing, Panchal, Third Party, All**.
      A session left on the old Gray tab opens on Processing, not blank.
- [ ] Every tab leads with **PO Party Name** (the vendor) and exactly one grey
      line under it: a Panchal lot sent out of Stitching by Mahakali creation
      reads `Stitching - MC` (the stage it LEFT); a lot booked straight in on a
      PO receipt reads `Direct from PO`. A multi-hop lot shows its latest hop
      plus `+N`, full chain on hover. With no Short Name set in Purchase Config
      it shows the party's initials. Every row keeps the same height.
- [ ] Nested challan rows read in one order with dots between the parts —
      `Challan 02 → Panchal · Mahakali creation · Fresh · sent 3570.5 dz ·
      [In Stock]` — the status is the only badge, and the destination lot's
      incoming no is not repeated there (it is on that stage's own tab).
- [ ] **PO No** sits between Article and Status on every tab (All included) and
      links to the PO. **PO Qty (m)** appears on Processing, Stitching and All
      only (089 — see the section below).
- [ ] Processing: Qty (m) and Balance (m). Stitching/Packing: Dozens, M/Dozen,
      Balance (dz). Panchal and Third Party: Dozens only — **no M/Dozen and no
      Balance**.
- [ ] Hovering **M/Dozen** explains where the figure came from; on a lot sent
      on from Stitching it says it was carried over from the Processing challan.
- [ ] On **Panchal and Third Party** the **Rate** column still hovers: PO rate ×
      m/dozen, each stage rate by name, and the total per dozen. The card is not
      clipped by the table edge. (Processing/Stitching/Packing: see below.)
- [ ] Purchase Config → Stitching Parties has a **Short Name** column/field
      (max 10 chars); clearing it falls back to initials.

**Add Challan**
- [ ] Add/Edit Challan: **Line Items sit right under Challan No and Party
      Name**; the rate, PCL Inc No, Checked By and Outbound Bill No follow below
      a light divider. Submitting an empty form reports errors top to bottom.
- [ ] From the **Processing** tab: the rate reads **"Processing rate (per
      metre)"** (per metre since the 089 batch); line items are Challan Type · Sent Qty (m) · Dozens Received ·
      Metre per Dozen. **Add line** adds a row; the **Total** row above the
      lines sums metres and dozens and shows the overall m/dozen.
- [ ] Two lines (Fresh 60 m / 30 dz, Second 20 m / 8 dz) create **two lots** on
      the Stitching tab, each with its own M/Dozen (2 and 2.5); the parent's
      balance falls by 80 m; under the parent the challan shows a total row
      above its two lines.
- [ ] Lines adding up to more than the balance are refused ("Cannot send 110m —
      only 100m is left on this lot"). A missing field on line 2 is reported as
      "Line 2: …".
- [ ] From the **Stitching** tab: rate reads "Stitching rate (per dozen)", and
      a line is only Challan Type · Dozens Sent. The lot that arrives at
      Packing holds exactly those dozens.
- [ ] Editing one line of a two-line challan and changing the rate or party
      changes it on **both** lines; changing the type changes only that line.
- [ ] Write-off from a Stitching lot is in dozens ("only 40 dozen is left").

## Receipt note, Stage Party, stage Rate, graded lots (migrations 089, 090)

Run `npm run migrate` (089, 090) on the target DB, then re-tag parties in
Purchase Config — a tag now means "works at this stage", Processing included.

**Purchase orders — receipt**
- [ ] Add/Edit Receipt has a full-width **Note** textarea after Incoming No. A
      long multi-line note saves; the receipts table shows it in a **Note**
      column, wrapped, line breaks kept — the row grows taller, the column
      stays narrow. The Add receipt / No receipts rows still span the full width.
- [ ] Fabric at **Packing** or **Panchal**: Dozens Received becomes three boxes
      (Fresh / Second / Third, 0 each) with the total in the hint; all zero is
      refused ("Enter the dozens for at least one grade"). Metre per Dozen uses
      the total. The receipts table shows the split under Dozens. At Stitching
      the single Dozens Received box is unchanged.
- [ ] An old Packing/Panchal receipt opens with 0 / 0 / 0 and asks for grades on save.

**Stitching page**
- [ ] **Stage Party Name** sits between Article and PO No on **every** tab, a
      dropdown of parties tagged for that row's stage (Processing included).
      Picking one saves at once; a lot's current party stays selectable even
      if it is no longer tagged.
- [ ] Change a Processing lot's Stage Party after sending it on: the challans
      under it now show the new party, and the grey line on the Stitching lots
      reads `Processing - <new short>`.
- [ ] **Rate** on Processing, Stitching and Packing rows is a plain input —
      **`/m` on Processing rows, `/dz` on Stitching and Packing rows**; the save
      icon appears only after typing. Saving updates the "`<stage>` rate" on
      every challan out of that lot.
- [ ] On a Panchal lot reached from Processing, the Rate hover shows the
      Processing rate as `x/m × m/dz`, converted like the PO rate, while the
      Stitching and Packing rates are taken per dozen as they are.
- [ ] **PO Rate** (Processing tab only) = billed rate + receipt Process Rate;
      hover shows the two parts.
- [ ] **PO Qty (m)** is gone from Packing, Panchal and Third Party.
- [ ] Packing, Panchal and Third Party show **Fresh / Second / Third** after
      Dozens, 0 where a grade is absent.
- [ ] A lot that has sent goods on refuses a blank Stage Party.

**Add Challan**
- [ ] The **Party** list is the parties tagged for the stage the goods are
      **leaving**, pre-filled with the lot's Stage Party; the rate is pre-filled
      with the lot's Rate. Changing either on a lot with earlier challans shows
      the amber "Also changes this lot's Stage Party / Rate…" note.
- [ ] Sending to **Packing / Panchal / Third Party** shows three grade boxes
      (0 each), not line items; out of Processing a single **Sent Qty (m)** sits
      above them and the total row shows m → dz · m/dz. The result is **one**
      lot with the split in the three columns; nested under the parent it reads
      `Fresh 20 · Second 5`.
- [ ] Into **Stitching** the line items are unchanged (one lot per line).
- [ ] Editing a graded challan shows the same three boxes, pre-filled.
- [ ] Reusing a challan number already raised out of the same lot is refused
      ("already been raised out of this lot").
- [ ] Third Party: after the sale, pick the buyer as the Third Party lot's Stage Party.

**One-off merge (after 089)**
- [ ] `node src/migrations/merge-graded-challans.js` (dry run) lists the
      multi-line challans it would merge, the lines it skips and why, and the
      lots whose challans disagree. `--apply` writes `backups/pre-grade-merge-*.json`
      first. Afterwards each merged challan is one lot; the retired lines show in
      the Journey as withdrawn "Merged into lot #N".

## Warehouses become data (migration 096)

Panchal stopped being a stage: the stage is **Warehouse**, and Panchal is the
first row of a warehouses master. Everything that said "Panchal" before should
still say "Panchal" — it is now the warehouse's name, not the stage's.

**Nothing visible changed for Panchal**
- [ ] Stitching tabs still read **Processing, Stitching, Packing, Panchal, Third
      Party, All**, with Panchal's open-lot badge. A session left on the old
      Panchal tab opens on Processing, not blank.
- [ ] Panchal's existing lots are all there, same statuses, same incoming
      numbers (`PNL…`), same **PCL Inc No** column; Close/Reopen still work.
- [ ] Add Challan from a Packing lot shows a **Panchal** tile (hint "our
      warehouse") and asks for **PCL Inc No** and Checked By, as before. The All
      tab's Stage column and a nested challan row read "→ Panchal".
- [ ] Add Receipt on a fabric line lists **Panchal** in the Stage select; picking
      it shows "Goods received straight into Panchal are the end of the chain".

**Adding a second warehouse**
- [ ] Admin → Purchase Config → **Warehouses**: Panchal is listed (code PCL,
      prefixes PNL). **Add Warehouse** with a name, code and prefix creates it,
      and Stitching Prefixes shows the new prefix as `Warehouse · <name>`.
- [ ] A duplicate name, code or prefix is refused inline, and a refused add
      leaves no half-created warehouse behind.
- [ ] Without reloading: the Stitching page shows the new tab after Panchal;
      Add Challan from a Packing lot shows two warehouse tiles with **neither
      pre-selected**; the receipt Stage select lists both.
- [ ] Send a challan to the new warehouse: the field reads "`<code>` Inc No",
      the lot lands on the new tab only (not Panchal's) numbered under the new
      prefix, and both tab badges count correctly.
- [ ] Book a receipt straight into the new warehouse: it asks Checked By (hint
      "Who received the goods at `<name>`") and is Closed on save. Edit it into
      Panchal: it stays Closed, moves tabs and keeps its checker. Edit it into
      Packing: it reopens and the checker goes.
- [ ] Hovering the receipt's Incoming No on the PO detail page reads "In
      `<warehouse>`".

**Rename and retire**
- [ ] Rename the new warehouse: its tab, tiles, Stage option and every lot's
      label change at once; the warehouse's History shows the old name.
- [ ] Deactivate it while it holds lots: it vanishes from Add Challan and Add
      Receipt, but its tab stays and its lots are still there. Reactivate it
      from the same row.
- [ ] Stitching Prefixes: changing the warehouse of a prefix that has lots is
      refused; a Warehouse prefix cannot be saved without a warehouse.

## Receipts in the unit the goods arrive in (migration 112)

Socks are ordered in doz but delivered and billed in pcs. Fabric is ordered in
Taga but billed in mtr. An article's **Receive in** unit (Outbound Product List)
is offered on the receipt, and the line keeps counting in its own unit.

**Purchase Config → Outbound Product List**
- [ ] A **Receive in** column shows **pcs** on Raw Material / Socks (doz) and
      **mtr** on Handkerchief - Bundle Fabric (Taga). The rest are "—".
- [ ] Edit a row: setting Receive in to its own Unit Metric (any casing) is
      refused inline. Clearing it saves, and the History drawer shows the change.

**Socks (doz line, e.g. PO 189 line 1, 300 doz)**
- [ ] Add Receipt: UM is a dropdown, **pcs** pre-selected, `doz (as ordered)` the
      other option. The Received Qty hint reads "In pcs".
- [ ] Type 3600: **Counts against the order** reads **300 doz**, and Qty
      difference is 0. Save, and the receipts table shows 3,600 with
      "= 300 doz" under it, UM pcs. The line's Received is 300 and it closes.
- [ ] 3000 pcs reads −50 doz, offers Write off, and writing it off adds 50 to
      the line's Short.
- [ ] Switch UM to doz: the extra box disappears and Received Qty counts doz.
- [ ] Edit a pcs receipt and change it to doz (and back): the line's Received follows.

**Fabric (Taga line)**
- [ ] Add Receipt: UM **mtr** pre-selected. Qty in metres reads the same as
      Received Qty, and a required **Qty in Taga** box appears.
- [ ] Saving without Qty in Taga says "Qty in Taga is required". With 3075 mtr
      + 36 Taga, the line's Received is 36 and the Processing lot shows 3,075 m.
- [ ] Switch UM to Taga: the form is today's (Received Qty in Taga + typed metres).

**Unchanged**
- [ ] A line whose article has no Receive in (e.g. Handkerchief doz) still shows
      UM greyed out. Challans look exactly as before.

## Write off and Rollover on a challan (migration 113)

Add Challan now has a **Qty difference** panel, like a PO receipt, measured
against what is left on the lot.

- [ ] A Packing lot holding 100 dz: send 98. The panel reads −2 dz, and only
      **Write off** is enabled. Tick it, give the reason "shortage", and Send.
      The toast says "2 dozen written off". The lot reads **Forwarded** with 0
      left, and a "Written off 2 — shortage" row sits under it, withdrawable on
      its own.
- [ ] The same, unticked: the lot keeps 2 dz (Partial), as before.
- [ ] A Stitching lot of 40 dz: send 42 to Packing. Without a tick, it is refused
      ("only 40 dozen is left"). Tick **Rollover**: it needs a reason, then
      saves. The lot shows **0** left (not −2), and the challan row reads
      "Rolled over — <reason>".
- [ ] Out of Processing in metres: send 980 m from a 1,000 m lot with Write off,
      which writes off 20 m.
- [ ] Edit Challan Line on the rolled-over challan: there is no panel, just a
      read-only "Rolled over when this challan was entered". Lowering the
      quantity saves, and raising it past what it sent is refused.

## Copy issues (not functional bugs — flag, don't spend test time here)

- [ ] `frontend/src/utils/roles.js`: the "Purchase Orders" nav item
      (`/outbound/purchase-orders`) still describes itself as "Supplier
      purchase orders (coming soon)" even though the page is fully built.
- [ ] Same file: "Outbound Vendors" nav item still says "Supplier master
      (coming soon)".

## Cross-cutting sanity (given this merge also carries ~100 other commits)

- [ ] Login works for each seeded/real role at least once; dashboard loads.
- [ ] Spot-check one flow each in Procurement, GRN, Builty, Order Summary,
      Products — confirm nothing outbound-adjacent (shared components:
      `Pagination`, `HistoryDrawer`, `NavDropdown`, session-state filters)
      regressed for other pages that also use them.
