import type { ReactNode } from 'react';

/** Bottom sheet: thumb-reachable modal used for all scoring detail flows. */
export function Sheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {children}
        <div className="actions" style={{ marginTop: 12 }}>
          <button className="btn-ghost" style={{ width: '100%' }} onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
