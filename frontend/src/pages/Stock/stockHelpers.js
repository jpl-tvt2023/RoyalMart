// Non-component helpers for the Stock pages (migration 102). Kept out of the
// .jsx files so those export only components (react-refresh).

export const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN'));

export const articleText = (r) => `${r.category} · ${r.item_name}${r.variant ? ` · ${r.variant}` : ''}`;

export const toastMessage = (err, fallback) => err.response?.data?.message || fallback;
