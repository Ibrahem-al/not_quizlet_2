import { type ReactNode, type RefObject, useEffect, useId, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  danger?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

// Open dialogs, oldest first. Keys go to the top one only, and the page scrolls
// again once the last one closes.
const openPanels: RefObject<HTMLDivElement | null>[] = [];

const sizeClasses: Record<string, string> = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
};

export function Modal({
  isOpen,
  onClose,
  title,
  children,
  danger = false,
  size = 'md',
}: ModalProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    openPanels.push(panelRef);
    document.body.style.overflow = 'hidden';
    return () => {
      openPanels.splice(openPanels.indexOf(panelRef), 1);
      if (openPanels.length === 0) document.body.style.overflow = '';
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (openPanels.at(-1) !== panelRef) return;
      if (e.key === 'Escape') onClose();
      // Keep Tab inside the dialog — aria-modal tells AT the background is
      // unreachable, so the keyboard must match that contract.
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(
            'input, textarea, select, button, [href], [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => !el.hasAttribute('disabled') && el.getClientRects().length > 0);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && (active === first || active === panelRef.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Move focus into the dialog on open and return it on close so keyboard
  // and screen-reader users are not left behind the scrim.
  useEffect(() => {
    if (!isOpen) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    if (panel) {
      const focusable =
        panel.querySelector<HTMLElement>('[data-autofocus]') ??
        panel.querySelector<HTMLElement>(
          'input, textarea, select, button:not([data-modal-close]), [href], [tabindex]:not([tabindex="-1"])',
        );
      (focusable ?? panel).focus();
    }
    return () => {
      // Not when another dialog has opened meanwhile and holds the focus.
      const top = openPanels.at(-1);
      if (!top || top.current?.contains(previouslyFocused)) previouslyFocused?.focus?.();
    };
  }, [isOpen]);

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <motion.div
            className="absolute inset-0"
            style={{ background: 'rgba(0, 0, 0, 0.5)' }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
          />
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={title ? titleId : undefined}
            tabIndex={-1}
            className={cn('relative w-full mx-4 max-h-[calc(100dvh-2rem)] overflow-y-auto', sizeClasses[size])}
            style={{
              background: 'var(--color-surface)',
              borderRadius: 'var(--radius-xl)',
              boxShadow: 'var(--shadow-modal)',
              padding: '1.5rem',
            }}
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
          >
            {title && (
              <div className="flex items-center justify-between gap-3 mb-4">
                <h2
                  id={titleId}
                  className="text-lg font-semibold min-w-0 break-words"
                  style={{
                    color: danger ? 'var(--color-danger)' : 'var(--color-text)',
                    fontFamily: 'var(--font-sans)',
                  }}
                >
                  {title}
                </h2>
                <button
                  data-modal-close
                  aria-label="Close dialog"
                  onClick={onClose}
                  className="flex items-center justify-center shrink-0 w-8 h-8 rounded-full cursor-pointer transition-colors"
                  style={{
                    color: 'var(--color-text-tertiary)',
                    background: 'transparent',
                    border: 'none',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = 'var(--color-muted)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = 'transparent';
                  }}
                >
                  <X size={18} />
                </button>
              </div>
            )}
            {children}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
