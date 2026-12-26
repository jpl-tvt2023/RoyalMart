import { Link } from 'react-router-dom';

// Small KPI card: icon, big number, label. A link when given `to` (Dashboard),
// a toggle button when given `onClick` (e.g. the GRN expiry card), where
// `active` marks it as switched on.
const COLORS = {
  navy:    'bg-[#003049]/5 border-[#003049]/20 text-[#003049]',
  darkRed: 'bg-red-100 border-red-300 text-red-800',
  red:     'bg-red-50 border-red-200 text-red-700',
  amber:   'bg-amber-50 border-amber-200 text-amber-700',
  yellow:  'bg-yellow-50 border-yellow-200 text-yellow-800',
};
const ACTIVE_RING = {
  navy:    'ring-[#003049]/40',
  darkRed: 'ring-red-400',
  red:     'ring-red-300',
  amber:   'ring-amber-300',
  yellow:  'ring-yellow-300',
};

// size="compact": one row, the same box as a md <Button> (border, px-4 py-2,
// text-sm, rounded-lg), to sit in a page header beside buttons.
export default function StatCard({ to, onClick, active = false, label, value, icon: Icon, color, title, size }) {
  const tone = COLORS[color] ? color : 'navy';
  const compact = size === 'compact';
  const shape = compact
    ? 'rounded-lg border px-4 py-2 text-sm inline-flex items-center gap-2 whitespace-nowrap'
    : 'rounded-xl border p-3 flex items-center gap-3';
  const cls = `${shape} text-left transition-shadow hover:shadow-sm ${COLORS[tone]} ${active ? `ring-2 ring-offset-1 ${ACTIVE_RING[tone]}` : ''}`;
  const body = compact ? (
    <>
      <Icon size={16} className="shrink-0" />
      <span className="font-bold">{value}</span>
      <span className="font-medium">{label}</span>
    </>
  ) : (
    <>
      <div className="p-1.5 rounded-lg bg-white/70 shadow-sm shrink-0">
        <Icon size={16} />
      </div>
      <div className="min-w-0">
        <p className="text-lg font-bold leading-none">{value}</p>
        <p className="text-xs font-medium opacity-80 mt-1 truncate">{label}</p>
      </div>
    </>
  );
  if (to) return <Link to={to} title={title} className={cls}>{body}</Link>;
  return (
    <button type="button" onClick={onClick} title={title} aria-pressed={active} className={cls}>
      {body}
    </button>
  );
}
