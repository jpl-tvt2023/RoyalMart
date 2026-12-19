const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { logAction, diffFields } = require('../services/auditLog.service');
const { validatePassword } = require('../services/passwordPolicy');
const { isSystemUser } = require('../services/systemUser.service');
const { userRolesError, clearAccessCache, ADMIN_KIND } = require('../services/permissions');

// User accounts -- Admin/Owner only (routes/users.routes.js). Revamped in 111
// after RAMS's users.controller.js:
//   - roles are data (`roles` table): the six system ones and any an Admin
//     adds. A user needs at least one
//   - users can be DEACTIVATED (kept on every record, out of every picker,
//     refused at sign-in and on every request) as well as deleted
//   - deactivating or an Admin password reset bumps token_version, which ends
//     the user's refresh cookie. A role change needs no bump: auth.js reads
//     roles live
//   - at least one active Admin or Owner must always remain

// System users (tally-sync, barcode-station) are machine identities other code
// looks up by name and caches by id. Deleting one breaks every write audited
// as it, and a password reset is meaningless -- login refuses them anyway.
async function systemUserRefusal(id, what) {
  const { rows } = await db.execute({ sql: 'SELECT username FROM users WHERE id = ?', args: [id] });
  return rows.length && isSystemUser(rows[0]) ? `${rows[0].username} is a system account and cannot be ${what}` : null;
}

const BCRYPT_COST = 12;
const USERNAME_RE = /^[a-z0-9._-]{3,30}$/;
const LAST_ADMIN = 'At least one active Admin or Owner must remain';

// Login identifier. Normalised to lowercase; the regex enforces the allowed shape.
function normalizeUsername(input) {
  return String(input || '').trim().toLowerCase();
}

function validateUsername(username) {
  if (!username) return 'User ID is required';
  if (!USERNAME_RE.test(username)) {
    return 'User ID must be 3-30 characters: lowercase letters, numbers, dot, underscore or hyphen';
  }
  return null;
}

// name -> { name, kind } for every role a user may be given.
async function knownRoles(client = db) {
  const { rows } = await client.execute('SELECT name, kind FROM roles');
  return new Map(rows.map((r) => [r.name, { name: r.name, kind: r.kind }]));
}

const isAdminLevel = (roles, known) => roles.some((r) => known.get(r)?.kind === ADMIN_KIND);

// Active users other than `exceptId` holding an admin-kind role.
async function otherActiveAdmins(exceptId) {
  const { rows } = await db.execute({
    sql: `SELECT COUNT(DISTINCT u.id) AS n
            FROM users u
            JOIN user_roles ur ON ur.user_id = u.id
            JOIN roles r ON r.name = ur.role
           WHERE u.is_active = 1 AND u.id <> ? AND r.kind = ?`,
    args: [Number(exceptId), ADMIN_KIND],
  });
  return Number(rows[0].n);
}

async function rolesOf(client, userIds) {
  const map = new Map(userIds.map((id) => [Number(id), []]));
  if (!userIds.length) return map;
  const { rows } = await client.execute({
    sql: `SELECT ur.user_id, ur.role FROM user_roles ur
            LEFT JOIN roles r ON r.name = ur.role
           WHERE ur.user_id IN (${userIds.map(() => '?').join(',')})
           ORDER BY COALESCE(r.sort_order, 100), ur.role COLLATE NOCASE`,
    args: userIds,
  });
  for (const r of rows) map.get(Number(r.user_id))?.push(r.role);
  return map;
}

const shape = (row, roles) => ({
  id: Number(row.id),
  name: row.name,
  username: row.username,
  roles,
  is_first_login: Boolean(row.is_first_login),
  is_active: Boolean(row.is_active),
  is_system: isSystemUser(row),
  mfa_enabled: Boolean(row.mfa_enabled),
  created_at: row.created_at,
  updated_at: row.updated_at ?? null,
  updated_by_name: row.updated_by_name ?? null,
});

const USER_COLUMNS = `u.id, u.name, u.username, u.is_first_login, u.is_active, u.mfa_enabled,
                      u.created_at, u.updated_at, eu.name AS updated_by_name`;

async function loadOne(id) {
  const { rows } = await db.execute({
    sql: `SELECT ${USER_COLUMNS} FROM users u LEFT JOIN users eu ON eu.id = u.updated_by WHERE u.id = ?`,
    args: [Number(id)],
  });
  if (!rows.length) return null;
  return shape(rows[0], (await rolesOf(db, [Number(rows[0].id)])).get(Number(rows[0].id)));
}

async function writeRoles(tx, userId, roles) {
  await tx.execute({ sql: 'DELETE FROM user_roles WHERE user_id = ?', args: [userId] });
  for (const role of [...new Set(roles)]) {
    await tx.execute({ sql: 'INSERT INTO user_roles (user_id, role) VALUES (?, ?)', args: [userId, role] });
  }
}

// Minimal, low-privilege listing (id + name only) for pickers like "Approved
// By" that any logged-in user needs to populate, unlike the full `list()`
// below which is Admin/Owner-only and exposes roles/login metadata. Active
// users only (111): a deactivated user cannot be newly picked.
async function listLite(req, res, next) {
  try {
    const { role } = req.query;
    const { rows } = role
      ? await db.execute({
          sql: `SELECT u.id, u.name FROM users u
                JOIN user_roles r ON r.user_id = u.id
                WHERE r.role = ? AND u.is_active = 1 ORDER BY u.name ASC`,
          args: [role],
        })
      : await db.execute('SELECT id, name FROM users WHERE is_active = 1 ORDER BY name ASC');
    res.json(rows);
  } catch (err) { next(err); }
}

// GET /api/users -- active first, then by name.
async function list(req, res, next) {
  try {
    const { rows } = await db.execute(
      `SELECT ${USER_COLUMNS}
         FROM users u
         LEFT JOIN users eu ON eu.id = u.updated_by
        ORDER BY u.is_active DESC, u.name COLLATE NOCASE`,
    );
    const roles = await rolesOf(db, rows.map((r) => Number(r.id)));
    res.json(rows.map((r) => shape(r, roles.get(Number(r.id)))));
  } catch (err) { next(err); }
}

// POST /api/users { name, username, password, roles }
async function create(req, res, next) {
  try {
    const { password, roles } = req.body || {};
    const name = String(req.body?.name || '').trim();
    const username = normalizeUsername(req.body?.username);
    if (!name || !username || !password) {
      return res.status(400).json({ message: 'name, user ID, and password are required' });
    }
    const usernameErr = validateUsername(username);
    if (usernameErr) return res.status(400).json({ message: usernameErr });
    const rolesErr = userRolesError(roles, await knownRoles());
    if (rolesErr) return res.status(400).json({ message: rolesErr });

    const policyError = await validatePassword(password);
    if (policyError) return res.status(400).json({ message: policyError });

    const hash = await bcrypt.hash(password, BCRYPT_COST);
    const unique = [...new Set(roles)];
    // `email` is a retained NOT NULL UNIQUE column no longer used for login; auto-fill it
    // from the username so the constraint is satisfied.
    const email = `${username}@local`;
    const tx = await db.transaction('write');
    let userId;
    try {
      const { rows } = await tx.execute({
        sql: `INSERT INTO users (name, username, email, password_hash, is_first_login, updated_by, updated_at)
              VALUES (?, ?, ?, ?, 1, ?, datetime('now')) RETURNING id`,
        args: [name, username, email, hash, req.user.id],
      });
      userId = Number(rows[0].id);
      await writeRoles(tx, userId, unique);
      await logAction({ client: tx, userId: req.user.id, actionType: 'USER_CREATE', description: `Created user ${username} (${unique.join(', ')})`, entityType: 'user', entityId: userId });
      await tx.commit();
    } catch (e) {
      await tx.rollback();
      if (e.message && e.message.includes('UNIQUE constraint failed')) {
        return res.status(409).json({ message: 'User ID already exists' });
      }
      throw e;
    }
    clearAccessCache();
    res.status(201).json(await loadOne(userId));
  } catch (err) { next(err); }
}

// PUT /api/users/:id { name?, roles? }
async function update(req, res, next) {
  try {
    const id = Number(req.params.id);
    const { roles } = req.body || {};
    const name = req.body?.name == null ? null : String(req.body.name).trim();
    if (!name && roles === undefined) return res.status(400).json({ message: 'Nothing to update' });

    const before = await loadOne(id);
    if (!before) return res.status(404).json({ message: 'User not found' });
    if (before.is_system && roles !== undefined) {
      return res.status(400).json({ message: `${before.username} is a system account and its roles cannot be changed` });
    }

    const known = await knownRoles();
    if (roles !== undefined) {
      const rolesErr = userRolesError(roles, known);
      if (rolesErr) return res.status(400).json({ message: rolesErr });
    }
    const sorted = (list) => [...list].sort();
    const nextRoles = roles === undefined ? before.roles : [...new Set(roles)];
    const rolesChanged = sorted(nextRoles).join(',') !== sorted(before.roles).join(',');
    if (rolesChanged && before.is_active && isAdminLevel(before.roles, known) && !isAdminLevel(nextRoles, known)
      && (await otherActiveAdmins(id)) === 0) {
      return res.status(409).json({ message: LAST_ADMIN });
    }

    const tx = await db.transaction('write');
    try {
      await tx.execute({
        sql: `UPDATE users SET name = COALESCE(?, name), updated_by = ?, updated_at = datetime('now') WHERE id = ?`,
        args: [name || null, req.user.id, id],
      });
      if (rolesChanged) await writeRoles(tx, id, nextRoles);
      const changes = diffFields(
        { name: before.name, roles: sorted(before.roles).join(', ') },
        { name: name || before.name, roles: sorted(nextRoles).join(', ') },
        ['name', 'roles'],
      );
      await logAction({
        client: tx, userId: req.user.id, actionType: 'USER_UPDATE',
        description: `Updated user ${before.username} (${sorted(nextRoles).join(', ')})`,
        entityType: 'user', entityId: id, changes,
      });
      await tx.commit();
    } catch (e) { await tx.rollback(); throw e; }
    clearAccessCache();
    res.json(await loadOne(id));
  } catch (err) { next(err); }
}

// POST /api/users/:id/deactivate -- signed out at once, kept on every record.
async function deactivate(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (id === Number(req.user.id)) return res.status(400).json({ message: 'You cannot deactivate your own account' });
    const user = await loadOne(id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.is_system) return res.status(400).json({ message: `${user.username} is a system account and cannot be deactivated` });
    if (!user.is_active) return res.json(user);
    if (isAdminLevel(user.roles, await knownRoles()) && (await otherActiveAdmins(id)) === 0) {
      return res.status(409).json({ message: LAST_ADMIN });
    }

    const tx = await db.transaction('write');
    try {
      await tx.execute({
        sql: `UPDATE users SET is_active = 0, token_version = token_version + 1, updated_by = ?, updated_at = datetime('now') WHERE id = ?`,
        args: [req.user.id, id],
      });
      await logAction({ client: tx, userId: req.user.id, actionType: 'USER_DEACTIVATE', description: `Deactivated user ${user.username}`, entityType: 'user', entityId: id, changes: [{ field: 'is_active', old: 'Active', new: 'Deactivated' }] });
      await tx.commit();
    } catch (e) { await tx.rollback(); throw e; }
    clearAccessCache();
    res.json(await loadOne(id));
  } catch (err) { next(err); }
}

// POST /api/users/:id/reactivate -- they sign in again with their current password.
async function reactivate(req, res, next) {
  try {
    const id = Number(req.params.id);
    const user = await loadOne(id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.is_active) return res.json(user);

    const tx = await db.transaction('write');
    try {
      await tx.execute({
        sql: `UPDATE users SET is_active = 1, updated_by = ?, updated_at = datetime('now') WHERE id = ?`,
        args: [req.user.id, id],
      });
      await logAction({ client: tx, userId: req.user.id, actionType: 'USER_REACTIVATE', description: `Reactivated user ${user.username}`, entityType: 'user', entityId: id, changes: [{ field: 'is_active', old: 'Deactivated', new: 'Active' }] });
      await tx.commit();
    } catch (e) { await tx.rollback(); throw e; }
    clearAccessCache();
    res.json(await loadOne(id));
  } catch (err) { next(err); }
}

async function remove(req, res, next) {
  try {
    const { id } = req.params;
    if (parseInt(id) === req.user.id) {
      return res.status(400).json({ message: 'Cannot delete your own account' });
    }
    const systemRefusal = await systemUserRefusal(id, 'deleted');
    if (systemRefusal) return res.status(400).json({ message: systemRefusal });

    const user = await loadOne(id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.is_active && isAdminLevel(user.roles, await knownRoles()) && (await otherActiveAdmins(id)) === 0) {
      return res.status(409).json({ message: LAST_ADMIN });
    }

    // supplier_pos was dropped in migration 022; only marketplace POs link to users now.
    // Authorship links (created/onboarded/updated) can't be auto-resolved — block them.
    const { rows: authRows } = await db.execute({
      sql: 'SELECT COUNT(*) AS c FROM marketplace_pos WHERE created_by = ? OR onboarded_by = ? OR updated_by = ?',
      args: [id, id, id],
    });
    const authCount = authRows[0].c;
    if (authCount > 0) {
      return res.status(409).json({
        message: `Cannot delete: user is linked to ${authCount} purchase order${authCount !== 1 ? 's' : ''} as creator/owner. Deactivate them instead.`,
      });
    }

    // POC tag assignments (office_poc / warehouse_poc) are FKs too — deleting while a PO
    // references the user throws a raw FK error. Surface a confirm and, when forced,
    // unassign the user from those POs before deleting.
    const force = req.query.force === 'true';
    const { rows: pocRows } = await db.execute({
      sql: 'SELECT COUNT(*) AS c FROM marketplace_pos WHERE office_poc = ? OR warehouse_poc = ?',
      args: [id, id],
    });
    const pocCount = pocRows[0].c;
    if (pocCount > 0 && !force) {
      return res.status(409).json({
        requiresPocUnassign: true,
        pocCount,
        message: `This user is the POC on ${pocCount} purchase order${pocCount !== 1 ? 's' : ''}. Deleting will unassign them from those orders — or deactivate them instead to keep them on those orders. Continue?`,
      });
    }
    if (pocCount > 0 && force) {
      await db.execute({ sql: 'UPDATE marketplace_pos SET office_poc = NULL WHERE office_poc = ?', args: [id] });
      await db.execute({ sql: 'UPDATE marketplace_pos SET warehouse_poc = NULL WHERE warehouse_poc = ?', args: [id] });
    }

    const { rows } = await db.execute({ sql: 'DELETE FROM users WHERE id = ? RETURNING username', args: [id] });
    if (!rows.length) return res.status(404).json({ message: 'User not found' });
    clearAccessCache();
    await logAction({ userId: req.user.id, actionType: 'USER_DELETE', description: `Deleted user ${rows[0].username}${pocCount > 0 ? ` (unassigned from ${pocCount} PO POC slot${pocCount !== 1 ? 's' : ''})` : ''}`, entityType: 'user', entityId: id });
    res.json({ message: 'User deleted' });
  } catch (err) { next(err); }
}

// POST /api/users/:id/reset-password { newPassword } -- the user must change
// it at their next sign-in, and their current sessions end.
async function adminResetPassword(req, res, next) {
  try {
    const { id } = req.params;
    const systemRefusal = await systemUserRefusal(id, 'given a password');
    if (systemRefusal) return res.status(400).json({ message: systemRefusal });
    const { newPassword } = req.body;
    const policyError = await validatePassword(newPassword);
    if (policyError) return res.status(400).json({ message: policyError });
    const hash = await bcrypt.hash(newPassword, BCRYPT_COST);
    // Also clear MFA so a user who lost their authenticator can recover via admin reset.
    const { rows } = await db.execute({
      sql: `UPDATE users SET password_hash = ?, is_first_login = 1, mfa_enabled = 0, mfa_secret = NULL,
                             token_version = token_version + 1, updated_by = ?, updated_at = datetime('now')
             WHERE id = ? RETURNING username`,
      args: [hash, req.user.id, id],
    });
    if (!rows.length) return res.status(404).json({ message: 'User not found' });
    await logAction({ userId: req.user.id, actionType: 'PASSWORD_RESET', description: `Admin reset password for ${rows[0].username}`, entityType: 'user', entityId: id });
    res.json({ message: 'Password reset. User will be prompted to change on next login.' });
  } catch (err) { next(err); }
}

module.exports = {
  listLite, list, create, update, deactivate, reactivate, remove, adminResetPassword, LAST_ADMIN,
};
