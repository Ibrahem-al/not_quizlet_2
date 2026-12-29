import { useState } from 'react';
import { Folder, Layers, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { isNameTaken, renameItem } from '@/lib/libraryActions';
import { useNameNoticeStore, type NameNotice } from '@/stores/useNameNoticeStore';

const keyOf = (n: NameNotice) => `${n.kind}:${n.id}`;

/** Says that a number was added to a name that was already taken, shows the
 *  full new name, and lets the user change it or accept it. */
function NameNoticeDialog() {
  const notices = useNameNoticeStore((s) => s.notices);
  const clear = useNameNoticeStore((s) => s.clear);
  // Keeps the text in place while the dialog fades out.
  const [shown, setShown] = useState(notices);
  if (notices.length > 0 && notices !== shown) setShown(notices);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const close = () => {
    setEdits({});
    setErrors({});
    clear();
  };

  const done = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const problems: Record<string, string> = {};
      for (const notice of notices) {
        const name = edits[keyOf(notice)]?.trim();
        if (name === undefined || name === notice.name) continue;
        if (!name) problems[keyOf(notice)] = 'Enter a name.';
        else if (isNameTaken(notice.kind, notice.id, name)) {
          problems[keyOf(notice)] = `Another ${notice.kind} here is already called that.`;
        } else await renameItem(notice.kind, notice.id, name);
      }
      setErrors(problems);
      if (Object.keys(problems).length === 0) close();
    } finally {
      setBusy(false);
    }
  };

  const one = shown.length === 1 ? shown[0] : null;

  return (
    <Modal
      isOpen={notices.length > 0}
      onClose={close}
      title={one ? 'That name is already used' : 'Some names are already used'}
      size="sm"
    >
      <form onSubmit={done}>
        <p className="text-sm mb-3 break-words" style={{ color: 'var(--color-text-secondary)' }}>
          {one ? (
            <>
              There is already a {one.kind} called <bdi>&quot;{one.wanted.trim()}&quot;</bdi> here, so a
              number was added at the end. The full name is now:
            </>
          ) : (
            'A number was added at the end of these names, because each was already used there. The full names are now:'
          )}
        </p>
        <div className="flex flex-col gap-2 max-h-[45dvh] overflow-y-auto">
          {shown.map((notice) => {
            const key = keyOf(notice);
            const Icon = notice.kind === 'folder' ? Folder : Layers;
            return (
              <div key={key}>
                <div
                  className="flex items-center gap-2 p-2.5"
                  style={{
                    border: `1px solid ${edits[key] === undefined ? 'var(--color-border)' : 'var(--color-primary)'}`,
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <Icon size={16} className="flex-shrink-0" style={{ color: 'var(--color-text-tertiary)' }} />
                  {edits[key] === undefined ? (
                    <>
                      <span
                        dir="auto"
                        className="flex-1 min-w-0 font-semibold [overflow-wrap:anywhere]"
                        style={{ color: 'var(--color-text)' }}
                      >
                        {notice.name}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        icon={<Pencil size={14} />}
                        onClick={() => setEdits((prev) => ({ ...prev, [key]: notice.name }))}
                      >
                        Edit name
                      </Button>
                    </>
                  ) : (
                    <input
                      autoFocus
                      dir="auto"
                      value={edits[key]}
                      onChange={(e) => {
                        const value = e.target.value;
                        setEdits((prev) => ({ ...prev, [key]: value }));
                        setErrors((prev) => ({ ...prev, [key]: '' }));
                      }}
                      aria-label={`New name for ${notice.name}`}
                      aria-invalid={Boolean(errors[key])}
                      className="flex-1 min-w-0 h-9 text-sm bg-transparent outline-none"
                      style={{
                        color: 'var(--color-text)',
                        border: 'none',
                        outline: 'none', // the frame around it changes color instead
                        fontFamily: 'var(--font-sans)',
                      }}
                    />
                  )}
                </div>
                {errors[key] && (
                  <p role="alert" className="text-xs mt-1" style={{ color: 'var(--color-danger)' }}>
                    {errors[key]}
                  </p>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex justify-end mt-4">
          <Button type="submit" data-autofocus disabled={busy}>
            Done
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default NameNoticeDialog;
