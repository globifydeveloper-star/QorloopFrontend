import { useSyncExternalStore } from 'react';

/**
 * Below the lg breakpoint (1024px) the sidebar is a slide-in menu: the header's menu button opens it, and choosing a
 * screen, the backdrop or Escape closes it. From lg up the sidebar is always shown and this state is ignored.
 */
let open = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

export const mobileNav = {
  open: () => { if (!open) { open = true; emit(); } },
  close: () => { if (open) { open = false; emit(); } },
  toggle: () => { open = !open; emit(); },
};

export function useMobileNavOpen(): boolean {
  return useSyncExternalStore(
    l => { listeners.add(l); return () => listeners.delete(l); },
    () => open,
    () => false,
  );
}
