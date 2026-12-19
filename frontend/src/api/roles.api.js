import api from './axios';

// Roles & permissions (111) -- Admin/Owner only.

// { roles: [{ id, name, kind, is_system, description, user_count, pages }],
//   catalog: [{ key, group, label, description, levels }], locked: [...], levels }
export async function listRoles() {
  const { data } = await api.get('/roles');
  return data;
}

export async function createRole(payload) {
  const { data } = await api.post('/roles', payload);
  return data;
}

export async function updateRole(id, payload) {
  const { data } = await api.patch(`/roles/${id}`, payload);
  return data;
}

// pages: { key: 'view' | 'edit' } -- the role's whole set; a page left out has none.
export async function setRolePermissions(id, pages) {
  const { data } = await api.put(`/roles/${id}/permissions`, { pages });
  return data;
}

export async function deleteRole(id) {
  const { data } = await api.delete(`/roles/${id}`);
  return data;
}
