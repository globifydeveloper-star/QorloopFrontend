import type { ViewType } from '../../types';
import { VIEW_PERMISSION } from '../../routes/paths';
import { realMarketplaceValuesEnabled, realSettingsEnabled } from '../../lib/features';

/**
 * The sidebar menu, in two groups. Which items a user sees is decided by permissions, never by role names.
 *
 * Each item needs two things:
 * - the permission that guards its screen (VIEW_PERMISSION, unchanged: a direct link still works the same way), and
 * - `menuPermission`: the permission for the work the item is for. A role that can only read (the Analyst holds
 *   uploads.view, files.view, products.view, pricing.view, settings.view and team.view) does not get Uploads,
 *   Generated files, Catalogue, Pricing, Settings or Team in its menu, but can still open those screens by link.
 *
 * The server still enforces every permission; this is only what the menu shows.
 */
export type NavGroupId = 'daily' | 'admin';

export interface NavEntry {
  label: string;
  view: ViewType;
  /** Permission for the item's own work. Omitted: the screen's own guard (VIEW_PERMISSION) is enough. */
  menuPermission?: string;
  /** Other views that keep this item highlighted (a report tab, a product page under Catalogue). */
  alsoActiveFor?: ViewType[];
  /** An extra build-time condition that already applied before the regrouping (Activity needs real settings). */
  enabled?: () => boolean;
}

export interface NavGroup {
  id: NavGroupId;
  title: string;
  items: NavEntry[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    id: 'daily',
    title: 'Daily work',
    // Update files (the main screen: fix and export) sits right under the Dashboard, above Uploads. Generated files
    // and How it works live under Admin, so Daily work holds only the day's work.
    // Reviewing a marketplace is the Review step of Update files (it replaced the planned /review/:marketplaceId item).
    items: [
      { label: 'Dashboard', view: 'dashboard' },
      // The main screen: review, adjust the marketplace values and export the files (real backend only).
      { label: 'Update files', view: 'update-files', enabled: realMarketplaceValuesEnabled },
      { label: 'Uploads', view: 'uploads', menuPermission: 'uploads.upload', alsoActiveFor: ['upload-review', 'column-mapping'] },
      {
        label: 'Catalogue', view: 'catalogue', menuPermission: 'products.edit',
        alsoActiveFor: ['product-detail', 'new-product', 'new-products', 'stock-conflicts', 'categories', 'category-detail'],
      },
    ],
  },
  {
    id: 'admin',
    title: 'Admin',
    items: [
      { label: 'Pricing', view: 'markups', menuPermission: 'pricing.edit' },
      { label: 'Reports', view: 'reports', menuPermission: 'reports.view', alsoActiveFor: ['reports-stock', 'reports-price-discrepancies', 'reports-price-mismatches'] },
      { label: 'Generated files', view: 'outputs-generate', menuPermission: 'files.generate' },
      { label: 'Activity', view: 'activity', menuPermission: 'activity.view', enabled: realSettingsEnabled },
      { label: 'Templates', view: 'templates', menuPermission: 'uploads.map' },
      { label: 'Team', view: 'team', menuPermission: 'team.invite' },
      { label: 'Settings', view: 'settings', menuPermission: 'settings.edit' },
      { label: 'Help & onboarding', view: 'onboarding', menuPermission: 'settings.edit' },
      // The guide, last, with the other help item: open to every role.
      { label: 'How it works', view: 'how-it-works' },
    ],
  },
];

export const isEntryActive = (entry: NavEntry, current: ViewType) => entry.view === current || Boolean(entry.alsoActiveFor?.includes(current));

/** The groups and items this user sees; a group with no visible item is left out. */
export function visibleNav(can: (permission: string) => boolean): NavGroup[] {
  const shows = (e: NavEntry) => {
    const guard = VIEW_PERMISSION[e.view];
    return (!e.enabled || e.enabled()) && (!guard || can(guard)) && (!e.menuPermission || can(e.menuPermission));
  };
  return NAV_GROUPS.map(g => ({ ...g, items: g.items.filter(shows) })).filter(g => g.items.length > 0);
}

/** Where the Admin group's open/closed choice is kept, per user. "v2": Admin became open by default, so a choice
 *  saved while it started collapsed is not carried over. */
export const adminOpenKey = (userId: string) => `qorloop.nav.adminOpen.v2.${userId}`;

/** Admin starts open; it stays closed only when this user closed it. */
export function readAdminOpen(userId: string | undefined): boolean {
  if (!userId) return true;
  try {
    return window.localStorage.getItem(adminOpenKey(userId)) !== '0';
  } catch {
    return true;
  }
}

export function writeAdminOpen(userId: string | undefined, open: boolean): void {
  if (!userId) return;
  try {
    window.localStorage.setItem(adminOpenKey(userId), open ? '1' : '0');
  } catch {
    // Storage blocked (private window, policy): the group still works, it just is not remembered.
  }
}
