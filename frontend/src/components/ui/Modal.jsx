import { useEffect } from 'react';
import { X } from 'lucide-react';

// `sheet`: on a phone (a narrow screen or a touch screen) the dialog is a
// bottom sheet -- full width, flush with the bottom edge, clear of the iPhone
// home bar -- where a thumb can reach it. A PC is unchanged. Opt-in, so only
// the dialogs built for phones (the bills window) change.
const SHEET_WRAP = 'max-sm:p-0 max-sm:items-end pointer-coarse:p-0 pointer-coarse:items-end';
const SHEET_BOX = 'max-sm:max-w-none max-sm:rounded-b-none max-sm:max-h-[92dvh] pointer-coarse:max-w-none pointer-coarse:rounded-b-none pointer-coarse:max-h-[92dvh]';
const SHEET_BODY = 'max-sm:pb-[max(1rem,env(safe-area-inset-bottom))] pointer-coarse:pb-[max(1rem,env(safe-area-inset-bottom))] overscroll-contain';

export default function Modal({ isOpen, onClose, title, children, size = 'md', sheet = false }) {
  useEffect(() => {
    if (isOpen) document.body.style.overflow = 'hidden';
    else document.body.style.overflow = '';
    return () => { document.body.style.overflow = ''; };
  }, [isOpen]);

  if (!isOpen) return null;

  const sizes = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' };

  return (
    <div className={`fixed inset-0 z-50 flex items-center justify-center p-4 ${sheet ? SHEET_WRAP : ''}`}>
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className={`relative bg-white rounded-2xl shadow-2xl w-full ${sizes[size]} max-h-[90vh] flex flex-col ${sheet ? SHEET_BOX : ''}`}>
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-gray-100">
          <h2 className="min-w-0 break-words text-lg font-semibold text-[#003049]">{title}</h2>
          <button onClick={onClose} aria-label="Close" className={`shrink-0 p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 transition-colors ${sheet ? 'pointer-coarse:p-2.5' : ''}`}>
            <X size={18} />
          </button>
        </div>
        <div className={`overflow-y-auto flex-1 px-6 py-4 ${sheet ? SHEET_BODY : ''}`}>{children}</div>
      </div>
    </div>
  );
}
