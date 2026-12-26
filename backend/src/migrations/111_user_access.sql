-- USER ACCESS: ROLES, PAGE PERMISSIONS, DEACTIVATION (client, 2026-12-19).
--
-- Until now access was coarse. Admin and Owner saw everything, every other
-- role saw every non-Admin page with full read and write, and the three POC
-- tags only qualified a person to be picked. The client wants each role
-- configurable page by page, with roles of their own making, and the Users
-- page brought up to RAMS (deactivate instead of delete, sessions that end).
--
-- users.is_active      0 = deactivated. The person cannot sign in, every
--                      request they make is refused at once (auth.js reads it
--                      live), and they drop out of the pickers. Their name
--                      stays on every record and in the history. Delete is
--                      kept for accounts that were never used.
-- users.token_version  carried in the refresh token. Deactivating or an Admin
--                      password reset bumps it, so a 7-day refresh cookie
--                      issued before stops working.
--
-- roles                every role a user can hold. kind says what it means --
--                        admin   Admin, Owner. Every page, always, and the
--                                pages nobody else can be given (Users,
--                                Roles and permissions, Stock Rates, the
--                                Admin tabs on Stock). Never in role_permissions.
--                        access  Employee and every role an Admin creates.
--                                Pages come from role_permissions.
--                        tag     Office_POC, Warehouse_POC, Purchase_Head.
--                                Assignment qualifiers that code looks up by
--                                name (who may be a PO's POC, Approved By,
--                                Checked By). They hold no pages by default
--                                but CAN be given some.
--                      is_system rows are seeded here and their names are
--                      fixed -- code and the audit history name them.
--
-- user_roles           rebuilt to drop the CHECK that listed the six fixed
--                      roles (046) and point at roles(name) instead, so a role
--                      an Admin creates can be held. role stays the NAME, not
--                      an id, so every existing check by name keeps working.
--                      ON UPDATE CASCADE carries a rename, and the controller
--                      also updates both tables itself in the same
--                      transaction, so a rename never depends on the pragma.
--                      Nothing references user_roles, so the plain rebuild
--                      (046 pattern) is safe. Rows are copied verbatim.
--
-- role_permissions     one row per role and page it may use. level is view
--                      (see the page) or edit (also change things there) --
--                      edit implies view. The page keys are the catalog in
--                      src/services/permissions.js (frontend twin
--                      utils/permissions.js). A key that is not in the catalog
--                      is ignored on read.
--
-- SEED = TODAY'S ACCESS, so nothing changes on day one. Employee gets edit on
-- every page it could use before, and view on the two read-only pages (Lead
-- Time Report, Stock). It does NOT get purchase_config, which was Admin-only.
-- The tags get nothing, as before. Admin and Owner need no rows.
--
-- Additive for the code already deployed: the old code validates roles in JS
-- and never reads the new columns, so apply this BEFORE the deploy.

ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS roles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL UNIQUE,
  kind        TEXT    NOT NULL CHECK (kind IN ('admin','access','tag')),
  is_system   INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 100,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  created_by  INTEGER REFERENCES users(id),
  updated_at  TEXT,
  updated_by  INTEGER REFERENCES users(id)
);

INSERT OR IGNORE INTO roles (name, kind, is_system, sort_order, description) VALUES
  ('Admin',         'admin',  1, 1, 'Every page, including Users, Roles and permissions and Stock Rates'),
  ('Owner',         'admin',  1, 2, 'Same as Admin'),
  ('Employee',      'access', 1, 3, 'The pages set for Employee on Roles and permissions'),
  ('Office_POC',    'tag',    1, 50, 'Can be picked as the Office POC on marketplace POs'),
  ('Warehouse_POC', 'tag',    1, 51, 'Can be picked as the Warehouse POC on POs and as Checked By on receipts, challans and RTVs'),
  ('Purchase_Head', 'tag',    1, 52, 'Can be picked as Approved By on outbound POs');

CREATE TABLE user_roles_new (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role    TEXT    NOT NULL REFERENCES roles(name) ON UPDATE CASCADE,
  PRIMARY KEY (user_id, role)
);

INSERT INTO user_roles_new (user_id, role)
SELECT user_id, role FROM user_roles;

DROP TABLE user_roles;
ALTER TABLE user_roles_new RENAME TO user_roles;

CREATE INDEX IF NOT EXISTS idx_user_roles_role ON user_roles(role);

CREATE TABLE IF NOT EXISTS role_permissions (
  role       TEXT    NOT NULL REFERENCES roles(name) ON UPDATE CASCADE ON DELETE CASCADE,
  page       TEXT    NOT NULL,
  level      TEXT    NOT NULL CHECK (level IN ('view','edit')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_by INTEGER REFERENCES users(id),
  PRIMARY KEY (role, page)
);

INSERT OR IGNORE INTO role_permissions (role, page, level) VALUES
  ('Employee', 'purchase_orders',  'edit'),
  ('Employee', 'order_summary',    'edit'),
  ('Employee', 'builty',           'edit'),
  ('Employee', 'grn',              'edit'),
  ('Employee', 'rtv',              'edit'),
  ('Employee', 'lead_time',        'view'),
  ('Employee', 'balaji_builty',    'edit'),
  ('Employee', 'procurement',      'edit'),
  ('Employee', 'outbound_pos',     'edit'),
  ('Employee', 'stitching',        'edit'),
  ('Employee', 'stock',            'view'),
  ('Employee', 'products',         'edit'),
  ('Employee', 'masters',          'edit'),
  ('Employee', 'packaging',        'edit'),
  ('Employee', 'outbound_vendors', 'edit')
