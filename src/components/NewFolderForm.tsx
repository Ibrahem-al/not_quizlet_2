import { useState } from 'react';
import type { FolderColor } from '@/types';
import { Button } from '@/components/ui/Button';
import { FOLDER_COLORS } from '@/lib/utils';

const COLORS = Object.keys(FOLDER_COLORS) as FolderColor[];

interface ColorPickerProps {
  value: FolderColor;
  onChange: (color: FolderColor) => void;
}

export function FolderColorPicker({ value, onChange }: ColorPickerProps) {
  return (
    <div className="flex flex-wrap gap-2.5 p-1">
      {COLORS.map((color) => (
        <button
          key={color}
          type="button"
          onClick={() => onChange(color)}
          className="w-7 h-7 rounded-full cursor-pointer flex-shrink-0"
          style={{
            background: FOLDER_COLORS[color],
            border: 'none',
            outline: value === color ? '2px solid var(--color-text)' : 'none',
            outlineOffset: 2,
          }}
          aria-label={color}
          aria-pressed={value === color}
        />
      ))}
    </div>
  );
}

interface NewFolderFormProps {
  placeholder?: string;
  submitLabel?: string;
  onCreate: (name: string, color: FolderColor) => Promise<void>;
  onCancel: () => void;
}

/** Name and color for a new folder. The parent closes it after `onCreate`. */
export function NewFolderForm({
  placeholder = 'Folder name',
  submitLabel = 'Create',
  onCreate,
  onCancel,
}: NewFolderFormProps) {
  const [name, setName] = useState('');
  const [color, setColor] = useState<FolderColor>('blue');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await onCreate(name, color);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <input
        autoFocus
        dir="auto"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          // Close this form, not the dialog around it.
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          onCancel();
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="w-full h-10 px-3 text-sm"
        style={{
          background: 'var(--color-surface)',
          color: 'var(--color-text)',
          border: '1px solid var(--color-border)',
          borderRadius: 'var(--radius-md)',
          fontFamily: 'var(--font-sans)',
        }}
      />
      <FolderColorPicker value={color} onChange={setColor} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" className="flex-1" disabled={busy || !name.trim()}>
          {submitLabel}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
