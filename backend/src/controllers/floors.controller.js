const db = require('../config/db');
const { logAction, diffFields } = require('../services/auditLog.service');

// Floors master (migration 098) -- where Barcode Station stock is: the floor a
// scanner picks on the Stock count tab, and so the floor each pack was last
// scanned on. Since 106 an entry has no floor and the sticker prints none -- a
// pack gets its location only from a scan. Delete means deactivate: past scans
// keep pointing at the floor, so an inactive floor only drops out of the
// station's picker.
//
// EVERY FLOOR IS IN A WAREHOUSE (109, client 2026-12-16): a pack's warehouse
// is the warehouse of the floor it was last scanned on, which is how the Stock
// value tab totals rupees per warehouse. The column is nullable in the schema
// (the 109 backfill could not place every old floor), so the rule is here:
// required on create, and on any edit that leaves the floor active. An
// inactive floor may stay without one.

function normName(v) {
  return v == null ? '' : String(v).trim();
}

const DUPLICATE = 'A floor with that name already exists';
const WAREHOUSE_REQUIRED = 'Warehouse is required';

const parseId = (v) => (v != null && /^\d+$/.test(String(v)) ? Number(v) : null);

// An active warehouse's id, or null.
async function activeWarehouse(v) {
  const id = parseId(v);
  if (id == null) return null;
  const { rows } = await db.execute({ sql: 'SELECT id FROM warehouses WHERE id = ? AND is_active = 1', args: [id] });
  return rows.length ? id : null;
}

const RETURNING = `RETURNING id, name, is_active, warehouse_id, created_at, updated_at,
  (SELECT w.name FROM warehouses w WHERE w.id = floors.warehouse_id) AS warehouse_name`;

async function list(req, res, next) {
  try {
    const { rows } = await db.execute(
      `SELECT f.id, f.name, f.is_active, f.warehouse_id, w.name AS warehouse_name,
              f.created_at, f.updated_at, u.name AS updated_by_name
       FROM floors f
       LEFT JOIN warehouses w ON w.id = f.warehouse_id
       LEFT JOIN users u ON u.id = f.updated_by
       ORDER BY f.is_active DESC, f.name ASC`
    );
    res.json(rows);
  } catch (err) { next(err); }
}

async function create(req, res, next) {
  try {
    const name = normName(req.body?.name);
    if (!name) return res.status(400).json({ message: 'name is required' });
    const warehouseId = await activeWarehouse(req.body?.warehouse_id);
    if (warehouseId == null) return res.status(400).json({ message: WAREHOUSE_REQUIRED });
    const { rows } = await db.execute({
      sql: `INSERT INTO floors (name, warehouse_id, updated_by) VALUES (?, ?, ?) ${RETURNING}`,
      args: [name, warehouseId, req.user.id],
    });
    await logAction({
      userId: req.user.id,
      actionType: 'FLOOR_CREATE',
      description: `Added floor "${name}" in ${rows[0].warehouse_name}`,
      entityType: 'floor',
      entityId: rows[0].id,
    });
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE constraint failed')) {
      return res.status(409).json({ message: DUPLICATE });
    }
    next(err);
  }
}

async function update(req, res, next) {
  try {
    const { id } = req.params;
    const has = (k) => Object.prototype.hasOwnProperty.call(req.body || {}, k);
    const { rows: existing } = await db.execute({
      sql: 'SELECT id, name, is_active, warehouse_id FROM floors WHERE id = ?',
      args: [id],
    });
    if (!existing.length) return res.status(404).json({ message: 'Floor not found' });
    const current = existing[0];

    let nextName = current.name;
    if (has('name')) {
      const n = normName(req.body.name);
      if (!n) return res.status(400).json({ message: 'name cannot be empty' });
      nextName = n;
    }
    let nextActive = current.is_active;
    if (has('is_active')) nextActive = req.body.is_active ? 1 : 0;
    let nextWarehouse = current.warehouse_id == null ? null : Number(current.warehouse_id);
    if (has('warehouse_id')) {
      nextWarehouse = await activeWarehouse(req.body.warehouse_id);
      if (nextWarehouse == null) return res.status(400).json({ message: WAREHOUSE_REQUIRED });
    }
    if (nextActive && nextWarehouse == null) return res.status(400).json({ message: WAREHOUSE_REQUIRED });

    const changes = diffFields(
      current,
      { name: nextName, is_active: nextActive, warehouse_id: nextWarehouse },
      ['name', 'is_active', 'warehouse_id'],
    );
    const { rows } = await db.execute({
      sql: `UPDATE floors SET name = ?, is_active = ?, warehouse_id = ?, updated_by = ?, updated_at = datetime('now')
            WHERE id = ? ${RETURNING}`,
      args: [nextName, nextActive, nextWarehouse, req.user.id, id],
    });
    await logAction({
      userId: req.user.id,
      actionType: 'FLOOR_UPDATE',
      description: `Updated floor #${id}: name="${nextName}", warehouse=${rows[0].warehouse_name || 'none'}, active=${nextActive}`,
      entityType: 'floor',
      entityId: id,
      changes,
    });
    res.json(rows[0]);
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE constraint failed')) {
      return res.status(409).json({ message: DUPLICATE });
    }
    next(err);
  }
}

async function remove(req, res, next) {
  try {
    const { id } = req.params;
    const { rows: existing } = await db.execute({
      sql: 'SELECT id, name FROM floors WHERE id = ?',
      args: [id],
    });
    if (!existing.length) return res.status(404).json({ message: 'Floor not found' });
    const { rows } = await db.execute({
      sql: `UPDATE floors SET is_active = 0, updated_by = ?, updated_at = datetime('now')
            WHERE id = ? ${RETURNING}`,
      args: [req.user.id, id],
    });
    await logAction({
      userId: req.user.id,
      actionType: 'FLOOR_DEACTIVATE',
      description: `Deactivated floor "${existing[0].name}"`,
      entityType: 'floor',
      entityId: id,
    });
    res.json(rows[0]);
  } catch (err) { next(err); }
}

module.exports = { list, create, update, remove };
