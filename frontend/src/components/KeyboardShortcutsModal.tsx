'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';

interface ShortcutItem {
  keys: string[];
  description: string;
}

interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Global Navigation',
    items: [
      { keys: ['G', 'D'], description: 'Go to Dashboard' },
      { keys: ['G', 'W'], description: 'Go to Watchlist' },
      { keys: ['G', 'S'], description: 'Go to Discovery / Search' },
      { keys: ['G', 'A'], description: 'Go to Alerts' },
      { keys: ['G', 'P'], description: 'Go to Portfolio' },
      { keys: ['?'], description: 'Open this keyboard shortcut guide' },
    ],
  },
  {
    title: 'Command Palette',
    items: [
      { keys: ['⌘', 'K'], description: 'Open Command Palette (macOS)' },
      { keys: ['Ctrl', 'K'], description: 'Open Command Palette (Windows / Linux)' },
      { keys: ['Esc'], description: 'Close Command Palette or dialog' },
    ],
  },
  {
    title: 'Theme',
    items: [
      { keys: ['T'], description: 'Toggle light / dark theme' },
      { keys: ['Shift', 'T'], description: 'Cycle theme (light → dark → system)' },
    ],
  },
  {
    title: 'Table Navigation',
    items: [
      { keys: ['↑', '↓'], description: 'Move between rows' },
      { keys: ['←', '→'], description: 'Move between columns' },
      { keys: ['Home'], description: 'Jump to first row' },
      { keys: ['End'], description: 'Jump to last row' },
      { keys: ['Enter'], description: 'Open selected token details' },
      { keys: ['Space'], description: 'Toggle row selection / compare' },
    ],
  },
];

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tagName = target.tagName.toLowerCase();
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') {
    return true;
  }
  if (target.isContentEditable) return true;
  if (target.closest('[contenteditable="true"]')) return true;
  return false;
}

export interface KeyboardShortcutsModalProps {
  /** Optional controlled open state. When omitted, the modal manages its own state. */
  open?: boolean;
  /** Optional callback fired whenever the modal requests a state change. */
  onOpenChange?: (open: boolean) => void;
}

export default function KeyboardShortcutsModal({
  open: controlledOpen,
  onOpenChange,
}: KeyboardShortcutsModalProps = {}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const titleId = useId();

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const close = useCallback(() => {
    setOpen(false);
  }, [setOpen]);

  // Global '?' listener to open the modal.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '?') return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      // Shift is expected for '?' on most layouts, so we don't reject it.
      event.preventDefault();
      setOpen(true);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setOpen]);

  // Focus management + focus trap while open.
  useEffect(() => {
    if (!open) return;

    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const dialog = dialogRef.current;
    if (dialog) {
      const focusables = dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      const first = focusables[0];
      if (first) {
        first.focus();
      } else {
        dialog.focus();
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }

      if (event.key !== 'Tab') return;

      const currentDialog = dialogRef.current;
      if (!currentDialog) return;

      const focusables = Array.from(
        currentDialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);

      if (focusables.length === 0) {
        event.preventDefault();
        currentDialog.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (event.shiftKey) {
        if (active === first || !currentDialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !currentDialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      const previous = previouslyFocusedRef.current;
      if (previous && typeof previous.focus === 'function') {
        previous.focus();
      }
    };
  }, [open, close]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      data-testid="keyboard-shortcuts-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          close();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid="keyboard-shortcuts-modal"
        className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 p-6 text-slate-100 shadow-2xl focus:outline-none"
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h2 id={titleId} className="text-lg font-semibold">
              Keyboard Shortcuts
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Press <kbd className="rounded bg-slate-800 px-1.5 py-0.5 text-xs">?</kbd> anytime
              to open this guide. Press <kbd className="rounded bg-slate-800 px-1.5 py-0.5 text-xs">Esc</kbd> to close.
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Close keyboard shortcuts"
            className="rounded-md px-2 py-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            ✕
          </button>
        </div>

        <div className="grid gap-6 sm:grid-cols-2">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                {group.title}
              </h3>
              <ul className="space-y-2">
                {group.items.map((item) => (
                  <li
                    key={`${group.title}-${item.description}`}
                    className="flex items-center justify-between gap-3 text-sm"
                  >
                    <span className="text-slate-300">{item.description}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {item.keys.map((key, index) => (
                        <React.Fragment key={`${item.description}-${key}-${index}`}>
                          {index > 0 && (
                            <span aria-hidden="true" className="text-slate-500">
                              +
                            </span>
                          )}
                          <kbd className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono text-xs text-slate-200">
                            {key}
                          </kbd>
                        </React.Fragment>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}