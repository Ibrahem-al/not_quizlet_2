import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, Folder as FolderIcon } from 'lucide-react';
import type { Folder } from '@/types';
import { FOLDER_COLORS } from '@/lib/utils';

export function FolderGrid({ children }: { children: ReactNode }) {
  return (
    <div
      className="grid gap-3"
      style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(12.5rem, 100%), 1fr))' }}
    >
      {children}
    </div>
  );
}

/** A folder as a tile that opens it. `detail` is the small second line. */
export function FolderCard({ folder, detail }: { folder: Folder; detail: string }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate(`/folders/${folder.id}`)}
      aria-label={`Open folder ${folder.name}`}
      title={folder.name}
      className="w-full flex items-center gap-3 p-4 text-start cursor-pointer transition-transform hover:-translate-y-0.5"
      style={{
        background: 'var(--color-surface)',
        border: '1px solid var(--color-border)',
        borderRadius: 'var(--radius-lg)',
        boxShadow: 'var(--shadow-xs)',
        fontFamily: 'var(--font-sans)',
      }}
    >
      <FolderIcon size={20} style={{ color: FOLDER_COLORS[folder.color], flexShrink: 0 }} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium truncate" style={{ color: 'var(--color-text)' }}>
          <bdi>{folder.name}</bdi>
        </span>
        <span className="block text-xs truncate" style={{ color: 'var(--color-text-tertiary)' }}>
          {detail}
        </span>
      </span>
      <ChevronRight size={14} className="rtl:rotate-180" style={{ color: 'var(--color-text-tertiary)', flexShrink: 0 }} />
    </button>
  );
}
