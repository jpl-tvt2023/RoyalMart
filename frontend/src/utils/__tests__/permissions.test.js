import { describe, test, expect } from 'vitest';
import {
  LEVELS, PAGE, PAGE_LEVELS, MSG, roleNameError, descriptionError, userCan, topLevel,
} from '../permissions';

// Twin of backend/src/services/permissions.js -- the same literals as
// backend/tests/access.test.js ('the catalog').
describe('permissions mirror', () => {
  test('page keys, groups and levels', () => {
    expect(LEVELS).toEqual(['view', 'edit']);
    expect(Object.entries(PAGE_LEVELS).map(([k, [g, levels]]) => [k, g, levels.join('/')])).toEqual([
      ['purchase_orders', 'Inbound', 'view/edit'],
      ['order_summary', 'Inbound', 'view/edit'],
      ['builty', 'Inbound', 'view/edit'],
      ['grn', 'Inbound', 'view/edit'],
      ['rtv', 'Inbound', 'view/edit'],
      ['lead_time', 'Inbound', 'view'],
      ['balaji_builty', 'Inbound', 'view/edit'],
      ['procurement', 'Outbound', 'view/edit'],
      ['outbound_pos', 'Outbound', 'view/edit'],
      ['stitching', 'Outbound', 'view/edit'],
      ['stock', 'Stocks', 'view'],
      ['stock_value', 'Stocks', 'view'],
      ['products', 'Configurations', 'view/edit'],
      ['masters', 'Configurations', 'view/edit'],
      ['packaging', 'Configurations', 'view/edit'],
      ['outbound_vendors', 'Configurations', 'view/edit'],
      ['purchase_config', 'Admin', 'view/edit'],
    ]);
    expect(Object.values(PAGE).sort()).toEqual(Object.keys(PAGE_LEVELS).sort());
  });

  test('validator messages', () => {
    expect(MSG).toEqual({
      roleNameRequired: 'Role name is required',
      roleNameLength: 'Role name must be 2-40 characters',
      roleNameShape: 'Role name may use letters, numbers, spaces and _ & / -',
      descriptionLength: 'Description must be at most 200 characters',
      noRoles: 'Tick at least one role',
      unknownPage: 'Unknown page',
      badLevel: 'That page has no such level',
    });
    expect(roleNameError('')).toBe(MSG.roleNameRequired);
    expect(roleNameError('x')).toBe(MSG.roleNameLength);
    expect(roleNameError('bad*name')).toBe(MSG.roleNameShape);
    expect(roleNameError('Warehouse Staff')).toBeNull();
    expect(descriptionError('a'.repeat(201))).toBe(MSG.descriptionLength);
  });

  test('userCan', () => {
    const user = { roles: ['GRN Desk'], pages: { grn: 'view', rtv: 'edit' } };
    expect(userCan(user, PAGE.GRN)).toBe(true);
    expect(userCan(user, PAGE.GRN, 'edit')).toBe(false);
    expect(userCan(user, PAGE.RTV, 'edit')).toBe(true);
    expect(userCan(user, PAGE.BUILTY)).toBe(false);
    expect(userCan(user, [PAGE.BUILTY, PAGE.GRN])).toBe(true);
    expect(userCan({ roles: ['Owner'], pages: {} }, PAGE.PURCHASE_CONFIG, 'edit')).toBe(true);
    expect(userCan(null, PAGE.GRN)).toBe(false);
    // Stored before 111 (no pages yet): as before, everything but Purchase
    // Config -- and Stock Value, Admin/Owner only until 2026-12-20.
    expect(userCan({ roles: ['Employee'] }, PAGE.STITCHING, 'edit')).toBe(true);
    expect(userCan({ roles: ['Employee'] }, PAGE.PURCHASE_CONFIG)).toBe(false);
    expect(userCan({ roles: ['Employee'] }, PAGE.STOCK_VALUE)).toBe(false);
    expect(userCan({ roles: ['Employee'] }, [PAGE.STOCK, PAGE.STOCK_VALUE])).toBe(true);
    // Stock Value alone opens the Stock page (its route takes any of its keys).
    expect(userCan({ roles: ['Viewer'], pages: { stock_value: 'view' } }, [PAGE.STOCK, PAGE.STOCK_VALUE])).toBe(true);
    expect(userCan({ roles: ['Viewer'], pages: { stock_value: 'view' } }, PAGE.STOCK)).toBe(false);
    expect(topLevel('stock')).toBe('view');
    expect(topLevel('stock_value')).toBe('view');
    expect(topLevel('grn')).toBe('edit');
  });
});
