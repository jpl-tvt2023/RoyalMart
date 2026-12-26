const db = require('../config/db');
const { logAction } = require('../services/auditLog.service');
const {
  PAGES, LOCKED_ROWS, LEVELS, ADMIN_KIND, ACCESS_KIND,
  roleNameError, descriptionError, matrixError, normMatrix, clearAccessCache,
} = require('../services/permissions');

// Roles & permissions (111) -- Admin/Owner only (routes/roles.routes.js).
//
// A role is a row in `roles`. The six system ones are seeded and their names
// fixed (code names them). An Admin may add `access` roles, rename them,
// describe them and delete them while nobody holds them. Every role but
// Admin and Owner is given pages on this screen: { page key: 'view' | 'edit' }.
// Every write is audited as entity 'role' and clears the access cache, so it
// applies at once in this process and within seconds in the others.

const LEVEL_LABEL = { view: 'See', edit: 'Edit' };
const levelLabel = (l) => LEVEL_LABEL[l] || '—';

const shapeRole = (r, pages, userCount) => ({
  id: Number(r.id),
  name: r.name,
  kind: r.kind,
  is_system: Boolean(r.is_system),
  description: r.description ?? '',
  sort_order: Number(r.sort_order),
  user_count: Number(userCount || 0),
  pages: r.kind === ADMIN_KIND
    ? Object.fromEntries(PAGES.map((p) => [p.key, p.levels[p.levels.length - 1]]))
    : normMatrix(pages || {}),
  updated_at: r.updated_at ?? null,
  updated_by_name: r.updated_by_name ?? null,
});

async function loadRoles(client = db) {
  const [{ rows: roles }, { rows: perms }, { rows: counts }] = await Promise.all([
    client.execute(`SELECT r.*, u.name AS updated_by_name FROM roles r
                      LEFT JOIN users u ON u.id = r.updated_by
                     ORDER BY r.sort_order, r.name COLLATE NOCASE`),
    client.execute('SELECT role, page, level FROM role_permissions'),
    client.execute(`SELECT ur.role, COUNT(*) AS n FROM user_roles ur
                      JOIN users u ON u.id = ur.user_id
                     WHERE u.is_active = 1
                     GROUP BY ur.role`),
  ]);
  const pagesByRole = {};
  for (const p of perms) (pagesByRole[p.role] ||= {})[p.page] = p.level;
  const countByRole = Object.fromEntries(counts.map((c) => [c.role, c.n]));
  return roles.map((r) => shapeRole(r, pagesByRole[r.name], countByRole[r.name]));
}

async function loadRole(id) {
  return (await loadRoles()).find((r) => r.id === Number(id)) || null;
}

// GET /api/roles
async function list(req, res, next) {
  try {
    res.json({ roles: await loadRoles(), catalog: PAGES, locked: LOCKED_ROWS, levels: LEVELS });
  } catch (err) { next(err); }
}

// The same name, ignoring case, on another role.
async function nameTaken(name, exceptId = null) {
  const { rows } = await db.execute({
    sql: 'SELECT id FROM roles WHERE lower(name) = lower(?) AND id <> ?',
    args: [name, exceptId ?? -1],
  });
  return rows.length > 0;
}

// POST /api/roles { name, description? } -- a new access role with no pages.
async function create(req, res, next) {
  try {
    const name = String(req.body?.name ?? '').trim();
    const description = String(req.body?.description ?? '').trim() || null;
    const err = roleNameError(name) || descriptionError(description);
    if (err) return res.status(400).json({ message: err });
    if (await nameTaken(name)) return res.status(409).json({ message: `A role named ${name} already exists` });

    const tx = await db.transaction('write');
    let id;
    try {
      const { rows } = await tx.execute({
        sql: `INSERT INTO roles (name, kind, is_system, description, sort_order, created_by, updated_by, updated_at)
              VALUES (?, ?, 0, ?, 10, ?, ?, datetime('now')) RETURNING id`,
        args: [name, ACCESS_KIND, description, req.user.id, req.user.id],
      });
      id = Number(rows[0].id);
      await logAction({ client: tx, userId: req.user.id, actionType: 'ROLE_CREATE', description: `Created role ${name}`, entityType: 'role', entityId: id });
      await tx.commit();
    } catch (e) { await tx.rollback(); throw e; }
    clearAccessCache();
    res.status(201).json(await loadRole(id));
  } catch (err) { next(err); }
}

// PATCH /api/roles/:id { name?, description? } -- a system role keeps its name.
async function update(req, res, next) {
  try {
    const before = await loadRole(req.params.id);
    if (!before) return res.status(404).json({ message: 'Role not found' });
    const has = (k) => Object.prototype.hasOwnProperty.call(req.body || {}, k);
    const name = has('name') ? String(req.body.name ?? '').trim() : before.name;
    const description = has('description') ? (String(req.body.description ?? '').trim() || null) : (before.description || null);

    if (name !== before.name) {
      if (before.is_system) return res.status(400).json({ message: `${before.name} is a system role and cannot be renamed` });
      const err = roleNameError(name);
      if (err) return res.status(400).json({ message: err });
      if (await nameTaken(name, before.id)) return res.status(409).json({ message: `A role named ${name} already exists` });
    }
    const descErr = descriptionError(description);
    if (descErr) return res.status(400).json({ message: descErr });

    const changes = [];
    if (name !== before.name) changes.push({ field: 'name', old: before.name, new: name });
    if ((description || '') !== (before.description || '')) changes.push({ field: 'description', old: before.description || null, new: description });
    if (!changes.length) return res.json(before);

    const tx = await db.transaction('write');
    try {
      await tx.execute({
        sql: `UPDATE roles SET name = ?, description = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`,
        args: [name, description, req.user.id, before.id],
      });
      if (name !== before.name) {
        // ON UPDATE CASCADE has done this already when foreign keys are on --
        // done again here so a rename never depends on the pragma.
        await tx.execute({ sql: 'UPDATE user_roles SET role = ? WHERE role = ?', args: [name, before.name] });
        await tx.execute({ sql: 'UPDATE role_permissions SET role = ? WHERE role = ?', args: [name, before.name] });
      }
      await logAction({
        client: tx, userId: req.user.id, actionType: 'ROLE_UPDATE',
        description: name !== before.name ? `Renamed role ${before.name} to ${name}` : `Updated role ${name}`,
        entityType: 'role', entityId: before.id, changes,
      });
      await tx.commit();
    } catch (e) { await tx.rollback(); throw e; }
    clearAccessCache();
    res.json(await loadRole(before.id));
  } catch (err) { next(err); }
}

// PUT /api/roles/:id/permissions { pages: { key: 'view' | 'edit' | null } }
// Replaces the role's pages. Admin and Owner have every page and are refused.
async function setPermissions(req, res, next) {
  try {
    const role = await loadRole(req.params.id);
    if (!role) return res.status(404).json({ message: 'Role not found' });
    if (role.kind === ADMIN_KIND) {
      return res.status(400).json({ message: `${role.name} always has every page and cannot be changed` });
    }
    const pages = req.body?.pages;
    const err = matrixError(pages);
    if (err) return res.status(400).json({ message: err });
    const next_ = normMatrix(pages);

    const changes = [];
    for (const p of PAGES) {
      const was = role.pages[p.key] || null;
      const now = next_[p.key] || null;
      if (was !== now) changes.push({ field: p.label, old: levelLabel(was), new: levelLabel(now) });
    }
    if (!changes.length) return res.json(role);

    const tx = await db.transaction('write');
    try {
      await tx.execute({ sql: 'DELETE FROM role_permissions WHERE role = ?', args: [role.name] });
      for (const [page, level] of Object.entries(next_)) {
        await tx.execute({
          sql: `INSERT INTO role_permissions (role, page, level, updated_by, updated_at) VALUES (?, ?, ?, ?, datetime('now'))`,
          args: [role.name, page, level, req.user.id],
        });
      }
      await tx.execute({
        sql: `UPDATE roles SET updated_by = ?, updated_at = datetime('now') WHERE id = ?`,
        args: [req.user.id, role.id],
      });
      await logAction({
        client: tx, userId: req.user.id, actionType: 'ROLE_PERMISSIONS_UPDATE',
        description: `Changed the pages of ${role.name}: ${changes.map((c) => `${c.field} ${c.old} → ${c.new}`).join(', ')}`,
        entityType: 'role', entityId: role.id, changes,
      });
      await tx.commit();
    } catch (e) { await tx.rollback(); throw e; }
    clearAccessCache();
    res.json(await loadRole(role.id));
  } catch (err) { next(err); }
}

// DELETE /api/roles/:id -- an Admin-made role nobody holds (active or not).
async function remove(req, res, next) {
  try {
    const role = await loadRole(req.params.id);
    if (!role) return res.status(404).json({ message: 'Role not found' });
    if (role.is_system) return res.status(400).json({ message: `${role.name} is a system role and cannot be deleted` });
    const { rows } = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM user_roles WHERE role = ?', args: [role.name] });
    const held = Number(rows[0].n);
    if (held > 0) {
      return res.status(409).json({ message: `${role.name} is held by ${held} user${held === 1 ? '' : 's'}. Take it off them first.` });
    }

    const tx = await db.transaction('write');
    try {
      await tx.execute({ sql: 'DELETE FROM role_permissions WHERE role = ?', args: [role.name] });
      await tx.execute({ sql: 'DELETE FROM roles WHERE id = ?', args: [role.id] });
      await logAction({ client: tx, userId: req.user.id, actionType: 'ROLE_DELETE', description: `Deleted role ${role.name}`, entityType: 'role', entityId: role.id });
      await tx.commit();
    } catch (e) { await tx.rollback(); throw e; }
    clearAccessCache();
    res.json({ message: `Role ${role.name} deleted` });
  } catch (err) { next(err); }
}

module.exports = { list, create, update, setPermissions, remove };
