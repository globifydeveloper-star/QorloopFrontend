import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Ban, Barcode, Boxes, Copy, Eye, MoreVertical, ChevronDown, FolderInput, FolderTree, Info, Layers, Menu, Package, Percent, Search, SlidersHorizontal, Sparkles, Tag, TrendingUp } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { MARKETPLACES_DIFFER, PRODUCT_TABS, type MarketplaceStatusFilter, type MarketplacesDiffer, type ProductItem, type ProductTab } from '../../api/products';
import { useApp } from '../../context/AppContext';
import { settingsApi } from '../../api/settings';
import { indexCategories, type Category } from '../../api/categories';
import { pathFor } from '../../routes/paths';
import { EmptyState, ErrorState, LoadingState } from '../common/States';
import { ProductStatusPill, qar, useCategoryTree, useDebounced, useProductCounts, useProductList } from './shared';
import { CategoryCell } from './CategoryCell';
import { StatusToggle } from './StatusToggle';
import {
  ComparedBadge, DifferenceBadge, MarketplaceAvailabilityCell, MarketplacePriceCell, MarketplaceSummaryCell, StackedMarketplaceValues,
  StackedTwoMarketplaces, marketplaceNote, newestUpload,
} from './MarketplaceColumns';
import { marketplaceName, useReconSummary } from '../recon/shared';
import { realMarketplaceValuesEnabled, realPricingEnabled, realReconEnabled, realSettingsEnabled } from '../../lib/features';
import { updateFilesLink } from '../updateFiles/urlState';
import { money2 } from '../../lib/format';
import { EXPECTED_PRICE_HINT, PriceSourceChip } from '../pricing/shared';
import { RowPriceEditor } from '../pricing/InlinePriceEditor';
import { BulkPriceChangeDialog } from '../pricing/BulkPriceChangeDialog';
import { CatalogueStockCell, ErpStockCell } from '../stock/StockCell';
import { BulkStockDialog } from '../stock/BulkStockDialog';
import { CatalogueExportButton } from './CatalogueExportButton';
import { BlockedProductsView } from './BlockedProductsView';
import { BLOCK_PERMISSION, BlockDialog, useBlockedCount, type BlockTarget } from './blocking';
import { BulkCategoryDialog } from './BulkCategoryDialog';
import { BarcodeBulkDialog } from '../bulk/BarcodeBulkDialog';
import type { BulkOp } from '../bulk/barcodeBulk';

const TAB_LABELS: Record<ProductTab, string> = {
  all: 'All', active: 'Active', inactive: 'Inactive', new: 'New', missing: 'Missing from ERP',
};
const NONE: ReadonlySet<string> = new Set();

const SHOW_EXPECTED_KEY = 'qorloop.catalogue.showExpectedPrice';
const readShowExpected = () => {
  try { return window.localStorage.getItem(SHOW_EXPECTED_KEY) === '1'; } catch { return false; }
};
const writeShowExpected = (on: boolean) => {
  try { window.localStorage.setItem(SHOW_EXPECTED_KEY, on ? '1' : '0'); } catch { /* storage unavailable: not remembered */ }
};

/** 'Search "milk" · Dairy › Milk', or '' when the list is not filtered (the status tab is left out on purpose). */
function describeFilter(q: string, categoryId: string | undefined, subcategoryId: string | undefined, names: Map<string, Category>): string {
  const sub = subcategoryId ? names.get(subcategoryId) : undefined;
  const cat = categoryId ? names.get(categoryId) : sub?.parentId ? names.get(sub.parentId) : undefined;
  const where = sub ? `${cat?.nameEn ?? 'Category'} › ${sub.nameEn}` : cat ? cat.nameEn : subcategoryId || categoryId ? 'the chosen category' : '';
  return [q ? `Search "${q}"` : '', where].filter(Boolean).join(' · ');
}

/**
 * The catalogue page's views: ?view=blocked (none = the catalogue). Blocked is the last of the catalogue's status tabs
 * (All … Missing from ERP | Blocked). The page is the ERP catalogue only: no Talabat / Snoonu views here.
 */
export const CATALOGUE_VIEWS = ['catalogue', 'blocked'] as const;
export type CatalogueViewId = (typeof CATALOGUE_VIEWS)[number];

/**
 * CAT-001: the ERP catalogue. Every status tab leaves blocked products out; the last status tab, Blocked (n), lists
 * them. The view lives in the URL (?view=blocked); an older ?view=talabat|snoonu link opens the catalogue.
 */
export const RealCatalogueView: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const showBlocked = params.get('view') === 'blocked';
  // A new view is a history entry and starts clean: the catalogue's filter parameters belong to it.
  const choose = (v: CatalogueViewId) => setParams(v === 'catalogue' ? new URLSearchParams() : new URLSearchParams({ view: v }));
  return <CatalogueList showBlocked={showBlocked} onShowBlocked={on => choose(on ? 'blocked' : 'catalogue')} />;
};

/**
 * "Bulk actions ▾": every bulk change of the catalogue in one dropdown (a disclosure: the button says whether it is
 * open, the panel holds ordinary buttons). Closes on a choice, Escape or a click outside.
 */
const BulkActionsMenu: React.FC<{ children: (close: () => void) => React.ReactNode }> = ({ children }) => {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);
  return (
    <div ref={root} className="relative" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); button.current?.focus(); } }}>
      <button
        ref={button} type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
        className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg font-semibold text-white bg-[#027864] hover:bg-[#02604F]"
      >
        <Layers className="w-3.5 h-3.5" aria-hidden="true" /> Bulk actions
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div data-testid="bulk-actions-menu" className="absolute right-0 z-20 mt-1.5 w-72 rounded-xl border border-gray-200 bg-white py-1.5 shadow-lg">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
};

/**
 * The catalogue's status tabs (All … Missing from ERP | Blocked) behind a burger button that names the chosen one.
 * The panel is a vertical tab list; it closes on a choice, Escape or a click outside.
 */
const StatusMenu: React.FC<{
  current: string;
  options: { key: string; label: string; selected: boolean; choose: () => void }[];
}> = ({ current, options }) => {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);
  return (
    <div ref={root} className="relative inline-block" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); button.current?.focus(); } }}>
      <button
        ref={button} type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(o => !o)}
        className="inline-flex items-center gap-2 h-9 px-3 rounded-lg border border-gray-200 bg-white text-xs font-semibold text-gray-700 hover:bg-gray-50"
      >
        <Menu className="w-4 h-4 text-gray-500" aria-hidden="true" />
        <span className="text-gray-500 font-medium">Status:</span>
        <span className="text-[#027864]">{current}</span>
        <ChevronDown className={`w-3.5 h-3.5 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div
          role="tablist" aria-label="Product status" aria-orientation="vertical"
          className="absolute left-0 z-20 mt-1.5 w-60 rounded-xl border border-gray-200 bg-white py-1.5 shadow-lg"
        >
          {options.map(o => (
            <button
              key={o.key} type="button" role="tab" aria-selected={o.selected}
              onClick={() => { o.choose(); setOpen(false); button.current?.focus(); }}
              className={`block w-full text-left px-3.5 py-2 text-xs font-semibold ${o.selected ? 'bg-[#027864]/10 text-[#027864]' : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'}`}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

/**
 * A product row's ⋮ options menu. The panel is fixed to the viewport (placed under the button, or above it near the
 * bottom of the screen) so the table's scroll box never clips it. Closes on a choice, Escape, a click outside or scroll.
 */
const RowOptionsMenu: React.FC<{ name: string; children: (close: () => void) => React.ReactNode }> = ({ name, children }) => {
  const [pos, setPos] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const open = pos !== null;
  const close = () => setPos(null);
  const toggle = () => {
    if (open) { close(); return; }
    const r = button.current!.getBoundingClientRect();
    const right = Math.max(8, window.innerWidth - r.right);
    setPos(window.innerHeight - r.bottom < 320 && r.top > 320 ? { bottom: window.innerHeight - r.top + 4, right } : { top: r.bottom + 4, right });
  };
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t)) close();
    };
    document.addEventListener('mousedown', outside);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', outside);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);
  return (
    <div className="inline-block" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); close(); button.current?.focus(); } }}>
      <button
        ref={button} type="button" onClick={toggle} aria-expanded={open} aria-label={`Options for ${name}`}
        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border ${open ? 'border-[#027864] bg-[#E3FAF3] text-[#027864]' : 'border-transparent text-gray-500 hover:border-gray-200 hover:bg-gray-50 hover:text-gray-800'}`}
      >
        <MoreVertical className="w-4 h-4" aria-hidden="true" />
      </button>
      {pos && (
        <div
          ref={panel} data-testid="row-options-menu" style={{ position: 'fixed', top: pos.top, bottom: pos.bottom, right: pos.right }}
          className="z-40 w-56 rounded-xl border border-gray-200 bg-white py-1.5 text-left shadow-lg"
        >
          {children(close)}
        </div>
      )}
    </div>
  );
};

const ROW_ITEM = 'flex w-full items-center gap-2.5 px-3 py-2 text-xs font-semibold';
const RowMenuButton: React.FC<{
  icon: React.ComponentType<{ className?: string }>; label: string; danger?: boolean; onClick: () => void; children: React.ReactNode;
}> = ({ icon: Icon, label, danger, onClick, children }) => (
  <button type="button" onClick={onClick} aria-label={label} className={`${ROW_ITEM} ${danger ? 'text-red-700 hover:bg-red-50' : 'text-gray-800 hover:bg-[#F2FAF7]'}`}>
    <Icon className={`w-4 h-4 shrink-0 ${danger ? 'text-red-600' : 'text-[#027864]'}`} aria-hidden="true" />
    {children}
  </button>
);
const RowMenuLink: React.FC<{ icon: React.ComponentType<{ className?: string }>; to: string; children: React.ReactNode }> = ({ icon: Icon, to, children }) => (
  <Link to={to} className={`${ROW_ITEM} text-gray-800 hover:bg-[#F2FAF7]`}>
    <Icon className="w-4 h-4 shrink-0 text-[#027864]" aria-hidden="true" />
    {children}
  </Link>
);

const MenuItem: React.FC<{
  icon: React.ComponentType<{ className?: string }>;
  hint: string;
  disabled?: boolean;
  danger?: boolean;
  title?: string;
  describedBy?: string;
  onClick: () => void;
  children: string;
}> = ({ icon: Icon, hint, disabled, danger, title, describedBy, onClick, children }) => (
  <button
    type="button" onClick={onClick} disabled={disabled} title={title} aria-describedby={describedBy}
    className={`flex w-full items-start gap-2.5 px-3 py-2 text-left disabled:opacity-50 disabled:cursor-not-allowed ${danger ? 'hover:bg-red-50' : 'hover:bg-[#F2FAF7]'}`}
  >
    <Icon className={`mt-0.5 w-4 h-4 shrink-0 ${danger ? 'text-red-600' : 'text-[#027864]'}`} aria-hidden="true" />
    <span>
      <span className={`block text-xs font-semibold ${danger ? 'text-red-700' : 'text-gray-900'}`}>{children}</span>
      <span aria-hidden="true" className="block text-[0.75rem] font-normal text-gray-500">{hint}</span>
    </span>
  </button>
);

/**
 * The catalogue: GET /api/products, with per-tab counts from the backend (blocked products left out). There is no
 * marketplace selector; a link that names marketplaces (?marketplace=&compare=, from the Dashboard) still shows their
 * values next to the catalogue's, read-only, until "Hide marketplace values".
 */
const CatalogueList: React.FC<{ showBlocked: boolean; onShowBlocked: (on: boolean) => void }> = ({ showBlocked, onShowBlocked }) => {
  const { can } = useAuth();
  const blockedCount = useBlockedCount();
  const blockedLabel = `Blocked${typeof blockedCount.data === 'number' ? ` (${blockedCount.data.toLocaleString('en-US')})` : ''}`;
  const [tab, setTab] = useState<ProductTab>('all');
  const [search, setSearch] = useState('');
  // "" = all; "c:<id>" = a category; "s:<id>" = a subcategory
  const [category, setCategory] = useState('');
  const q = useDebounced(search.trim());

  // "Compare with" offers the enabled marketplaces that have a file. Settings list them for settings.view; otherwise the
  // recon summary does (recon.view). Neither readable, or none with a file: no control, the catalogue as before.
  const fromSettings = realSettingsEnabled() && can('settings.view');
  const enabled = useQuery({
    queryKey: ['settings', 'marketplaces'], queryFn: ({ signal }) => settingsApi.marketplaces(signal), enabled: fromSettings, retry: false,
  });
  const summary = useReconSummary(undefined, { enabled: realReconEnabled() && can('recon.view') });
  const choices: { marketplaceId: string; lastUploadAt: string | null }[] =
    (enabled.data?.items ?? summary.data?.marketplaces ?? []).filter(m => m.hasData);
  // The choice lives in the URL: ?marketplace=talabat (links from the Dashboard and Update files use it) and, for two
  // side by side, &compare=snoonu. One: &mismatches=1 (against the catalogue). Two: &differ=any|price|availability
  // (with each other). A marketplace that is not offered (no file, not enabled, not readable) is left out.
  const [params, setParams] = useSearchParams();
  const chosen = choices.find(c => c.marketplaceId === params.get('marketplace'));
  const marketplaceId = chosen?.marketplaceId ?? '';
  const compareChosen = marketplaceId ? choices.find(c => c.marketplaceId === params.get('compare') && c.marketplaceId !== marketplaceId) : undefined;
  const compareId = compareChosen?.marketplaceId ?? '';
  const two = Boolean(compareId);
  // &notListed=1 (the Dashboard's "Missing products" box): exactly the products that box counts, the ones the
  // marketplace's latest file does not list although they are active and in the latest ERP file. Products that need
  // not be listed (inactive, gone from the ERP file) still show "Not in the file" in the list, but are not missing.
  const onlyNotListed = Boolean(marketplaceId) && !two && params.get('notListed') === '1';
  const onlyMismatches = Boolean(marketplaceId) && !two && !onlyNotListed && params.get('mismatches') === '1';
  const marketplaceStatus: MarketplaceStatusFilter | '' = onlyNotListed ? 'not_listed' : onlyMismatches ? 'mismatch' : '';
  const differParam = params.get('differ');
  const differ: MarketplacesDiffer | '' = two && MARKETPLACES_DIFFER.includes(differParam as MarketplacesDiffer) ? differParam as MarketplacesDiffer : '';
  const setParam = (key: string, value: string | null) => setParams(prev => {
    const next = new URLSearchParams(prev);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });
  // A new choice of marketplaces is a history entry (Back returns to the previous one) and starts without a filter.
  const choose = (ids: string[]) => setParams(prev => {
    const next = new URLSearchParams(prev);
    if (ids[0]) next.set('marketplace', ids[0]); else next.delete('marketplace');
    if (ids[1]) next.set('compare', ids[1]); else next.delete('compare');
    next.delete('mismatches');
    next.delete('notListed');
    next.delete('differ');
    return next;
  });
  // The two filters exclude each other: turning one on turns the other off.
  const setOnly = (key: 'mismatches' | 'notListed', on: boolean) => setParams(prev => {
    const next = new URLSearchParams(prev);
    next.delete('mismatches');
    next.delete('notListed');
    if (on) next.set(key, '1');
    return next;
  }, { replace: true });
  const setOnlyMismatches = (on: boolean) => setOnly('mismatches', on);
  const setDiffer = (d: MarketplacesDiffer | '') => setParam('differ', d || null);

  const filter = useMemo(() => ({
    q, tab,
    categoryId: category.startsWith('c:') ? category.slice(2) : undefined,
    subcategoryId: category.startsWith('s:') ? category.slice(2) : undefined,
    ...(marketplaceId ? { marketplaceId, ...(marketplaceStatus ? { marketplaceStatus } : {}) } : {}),
    ...(compareId ? { compareMarketplaceId: compareId, ...(differ ? { marketplacesDiffer: differ } : {}) } : {}),
  }), [q, tab, category, marketplaceId, marketplaceStatus, compareId, differ]);
  const list = useProductList(filter);
  const tree = useCategoryTree();
  const names = useMemo(() => indexCategories(tree.data), [tree.data]);

  // The backend leaves blocked products out by default; a row that still says so is never shown here.
  const items = (list.data?.pages.flatMap(p => p.items) ?? []).filter(p => !p.isBlocked);
  const counts = list.data?.pages[0]?.counts;
  const filtered = Boolean(q || category || onlyMismatches || onlyNotListed || differ);
  const marketplaceProblem = marketplaceId ? list.data?.pages[0]?.marketplaceProblem : undefined;
  const compareProblem = two && !marketplaceProblem ? list.data?.pages[0]?.compareProblem : undefined;
  // A missing marketplace object means "not available": no extra columns.
  const showMarketplace = Boolean(marketplaceId) && !marketplaceProblem && items.some(p => p.marketplace);
  const marketplaceMissing = Boolean(marketplaceId) && !marketplaceProblem && items.length > 0 && !showMarketplace && !list.isPlaceholderData;
  // Two side by side: both marketplaces' values arrived (else the first one alone, and the view says why).
  const showCompare = showMarketplace && two && !compareProblem && items.some(p => p.compareMarketplace);
  const mpName = marketplaceId ? marketplaceName(marketplaceId) : '';
  const cmpName = compareId ? marketplaceName(compareId) : '';
  // The latest file of that marketplace (settings or summary), else the newest one among the shown rows.
  const latestUpload = showMarketplace ? chosen?.lastUploadAt ?? newestUpload(items) : null;
  const latestCompare = showCompare ? compareChosen?.lastUploadAt ?? newestUpload(items, 'compareMarketplace') : null;
  const differLabel = `Only where ${mpName} and ${cmpName} differ`;
  // A new comparison changes the stored statuses the list shows: refetch it once the summary moves on.
  const qc = useQueryClient();
  const computedAt = summary.data?.computedAt ?? null;
  const seenComputedAt = useRef(computedAt);
  useEffect(() => {
    if (seenComputedAt.current && computedAt && computedAt !== seenComputedAt.current && marketplaceId) {
      void qc.invalidateQueries({ queryKey: ['products', 'list'] });
    }
    seenComputedAt.current = computedAt;
  }, [computedAt, marketplaceId, qc]);
  // The backend adds marketplacePrice only for pricing.view.
  const showPrice = realPricingEnabled() && can('pricing.view');
  // Inline price edit (pricing.edit): one row's editor open at a time, under the row.
  const canEditPrice = showPrice && can('pricing.edit');
  // The Expected price column only when asked for ("Show expected price"), remembered in this browser.
  const [showExpected, setShowExpectedState] = useState(() => readShowExpected());
  const setShowExpected = (on: boolean) => { setShowExpectedState(on); writeShowExpected(on); };
  const expectedColumn = showPrice && showExpected;
  const [editing, setEditing] = useState<string | null>(null);
  // Bulk price change (pricing.bulk): ticked rows belong to the filter they were ticked under.
  const canBulk = showPrice && can('pricing.bulk');
  const filterKey = JSON.stringify(filter);
  const [tick, setTick] = useState<{ key: string; ids: ReadonlySet<string> }>({ key: filterKey, ids: new Set() });
  const ticked = tick.key === filterKey ? tick.ids : NONE;
  const toggle = (ids: string[], on: boolean) => setTick(() => {
    const next = new Set(ticked);
    for (const id of ids) { if (on) next.add(id); else next.delete(id); }
    return { key: filterKey, ids: next };
  });
  const allTicked = items.length > 0 && items.every(p => ticked.has(p.id));
  const [bulkOpen, setBulkOpen] = useState(false);
  const bulkFilter = { q: filter.q || undefined, categoryId: filter.categoryId, subcategoryId: filter.subcategoryId };
  const filterSummary = describeFilter(filter.q, filter.categoryId, filter.subcategoryId, names);
  // Bulk stock edit (catalogue.stock_edit) uses the same ticks; its filter selection takes products of any status.
  const canStockBulk = can('catalogue.stock_edit');
  // Bulk offer (pricing.edit) uses the same ticks: a table of the ticked rows, up to BULK_OFFER_ROWS_MAX.
  // Block (products.block): one row, or the ticked rows, after a preview.
  const canBlock = can(BLOCK_PERMISSION);
  const canEditProduct = can('products.edit');
  const canActivate = can('products.activate');
  const [blocking, setBlocking] = useState<BlockTarget[] | null>(null);
  // Bulk category (products.edit): the ticked rows into one category, one PATCH each.
  const [categoryOpen, setCategoryOpen] = useState(false);
  const canTick = canBulk || canStockBulk || canEditPrice || canBlock || canEditProduct;
  const toolbarLabel = canBulk ? 'Bulk price change' : canStockBulk ? 'Bulk stock edit' : canEditPrice ? 'Bulk offer' : canBlock ? 'Block products' : 'Bulk category';
  const [stockBulkOpen, setStockBulkOpen] = useState(false);
  // Price, stock, offer and block / unblock: the barcode bulk update (paste barcodes from the ERP sheet, or use the ticks).
  const [barcodeOp, setBarcodeOp] = useState<BulkOp | null>(null);
  const offerReason = !canEditPrice ? 'You need permission to edit prices to set offers.' : undefined;
  // The bulk changes take no marketplace filter: with "Only mismatches" or "Only where … differ" on, the list's counts
  // are narrowed, so count apart.
  const narrowedByStatus = Boolean(marketplaceId && (marketplaceStatus || (differ && !compareProblem)) && !marketplaceProblem);
  const plainCounts = useProductCounts(
    { q: filter.q, tab: 'all', categoryId: filter.categoryId, subcategoryId: filter.subcategoryId },
    narrowedByStatus && (bulkOpen || stockBulkOpen),
  );
  const bulkCounts = narrowedByStatus ? plainCounts.data : counts;
  const bulkCountPending = narrowedByStatus
    ? plainCounts.isPending || plainCounts.isFetching
    : list.isPending || list.isPlaceholderData || (list.isFetching && !list.isFetchingNextPage);
  // Back to the ERP catalogue alone (a Dashboard link put marketplaces in the URL).
  const hideMarketplaces = (
    <button type="button" onClick={() => choose([])} className="ml-auto font-semibold text-[#027864] hover:underline">Hide marketplace values</button>
  );
  // A row's ⋮ menu opens the same dialogs for that one product (else they take the ticked rows).
  const [rowTarget, setRowTarget] = useState<ProductItem[] | null>(null);
  const dialogProducts = rowTarget ?? items.filter(p => ticked.has(p.id));
  const { showToast } = useApp();
  const copyBarcode = async (barcode: string) => {
    try {
      await navigator.clipboard.writeText(barcode);
      showToast(`Barcode ${barcode} copied`, 'success');
    } catch {
      showToast('Could not copy the barcode', 'error');
    }
  };
  // The last column (the ⋮ options menu) is always there.
  const columns = 8 + (expectedColumn ? 1 : 0) + (canTick ? 1 : 0) + (showMarketplace ? 3 : 0);

  return (
    <div className="p-4 sm:p-8 space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-center gap-4">
          <span className="hidden sm:flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#E3FAF3] text-[#027864]">
            <Package className="w-7 h-7" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-gray-900">Catalogue</h1>
            <p className="text-xs text-gray-500 mt-0.5">Manage your products and keep your catalogue organized.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {can('reports.export') && <CatalogueExportButton filter={filter} categories={names} disabled={list.isPending || list.isPlaceholderData} />}
          <Link to={pathFor('categories')} className="inline-flex items-center gap-2 h-9 px-3.5 text-xs font-semibold text-gray-700 bg-white border border-gray-200 rounded-xl shadow-sm hover:bg-gray-50">
            <FolderTree className="w-3.5 h-3.5 text-gray-500" /> Categories
          </Link>
          {/* The product list has no stock-conflict filter (GET /api/products takes none), so the conflicts have their own page. */}
          <Link to={pathFor('stock-conflicts')} className="inline-flex items-center gap-2 h-9 px-3.5 text-xs font-semibold text-gray-700 bg-white border border-gray-200 rounded-xl shadow-sm hover:bg-gray-50">
            <AlertTriangle className="w-3.5 h-3.5 text-gray-500" /> Stock conflicts
          </Link>
          <Link to={pathFor('new-products')} className="inline-flex items-center gap-2 h-9 px-3.5 text-xs font-semibold text-white bg-[#027864] rounded-xl shadow-sm hover:bg-[#02604F]">
            <Sparkles className="w-3.5 h-3.5" /> New products
          </Link>
        </div>
      </div>

      {/* The product list fills the page edge to edge: no card around it. */}
      <div data-testid="catalogue-list" className="-mx-4 sm:-mx-8 bg-white border-y border-gray-200">

        <div className="px-4 py-3 border-b border-gray-100">
          <StatusMenu
            current={showBlocked ? blockedLabel : `${TAB_LABELS[tab]}${counts ? ` (${counts[tab]})` : ''}`}
            options={[
              ...PRODUCT_TABS.map(t => ({
                key: t, label: `${TAB_LABELS[t]}${counts ? ` (${counts[t]})` : ''}`, selected: !showBlocked && tab === t,
                choose: () => { setTab(t); if (showBlocked) onShowBlocked(false); },
              })),
              // Blocked products are left out of every tab before it; this one lists them (its number ignores the search).
              { key: 'blocked', label: blockedLabel, selected: showBlocked, choose: () => onShowBlocked(true) },
            ]}
          />
        </div>

        {showBlocked ? <BlockedProductsView embedded /> : (<>

        <div className="flex flex-col md:flex-row md:items-center gap-3 p-4 border-b border-gray-100">
          <label className="relative flex-1">
            <span className="sr-only">Search products</span>
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search by English name, barcode or SKU"
              className="w-full h-9 pl-9 pr-3 text-xs border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#027864]/30"
            />
          </label>
          <label className="md:w-64">
            <span className="sr-only">Category</span>
            <select value={category} onChange={e => setCategory(e.target.value)} className="w-full h-9 px-2 text-xs border border-gray-300 rounded-lg bg-white">
              <option value="">All categories</option>
              {(tree.data ?? []).map(c => (
                <React.Fragment key={c.id}>
                  <option value={`c:${c.id}`}>{c.nameEn}</option>
                  {c.children.map(s => <option key={s.id} value={`s:${s.id}`}>{`   ${c.nameEn} › ${s.nameEn}`}</option>)}
                </React.Fragment>
              ))}
            </select>
          </label>
          {showPrice && (
            <label className="inline-flex items-center gap-2 h-9 px-3 text-xs font-medium text-gray-700 border border-gray-300 rounded-lg bg-white whitespace-nowrap cursor-pointer select-none">
              <input type="checkbox" checked={showExpected} onChange={e => setShowExpected(e.target.checked)} className="accent-[#027864]" />
              Show expected price
            </label>
          )}

        {/* Bulk actions sit in the search row (no bar of their own): the ticked count, Clear ticks, then the dropdown. */}
        {canTick && (
          <div role="toolbar" aria-label={toolbarLabel} className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
            <span className={`items-center gap-2 whitespace-nowrap ${ticked.size > 0 ? 'flex' : 'hidden'}`}>
              {ticked.size > 0 && <Info className="w-4 h-4 shrink-0 text-[#027864]" aria-hidden="true" />}
              <span data-testid="ticked-count">
                {ticked.size > 0 ? `${ticked.size} ${ticked.size === 1 ? 'product' : 'products'} ticked` : ''}
              </span>
            </span>
            <span className="flex items-center gap-2">
              {ticked.size > 0 && (
                <button type="button" onClick={() => setTick({ key: filterKey, ids: new Set() })} className="h-8 px-3 rounded-lg font-semibold border border-gray-300 bg-white hover:bg-gray-50">Clear ticks</button>
              )}
              <BulkActionsMenu>
                {close => (<>
                  {canEditPrice && (
                    <MenuItem icon={TrendingUp} hint="Paste barcodes, then set new prices" disabled={!list.data} onClick={() => { close(); setBarcodeOp('price'); }}>
                      Bulk price change…
                    </MenuItem>
                  )}
                  {canStockBulk && (
                    <MenuItem icon={Boxes} hint="Paste barcodes, then set new stock" disabled={!list.data} onClick={() => { close(); setBarcodeOp('stock'); }}>
                      Bulk stock update…
                    </MenuItem>
                  )}
                  {showPrice && (
                    <>
                      <MenuItem
                        icon={Tag} hint="Paste barcodes, then set offer prices" disabled={Boolean(offerReason) || !list.data}
                        title={offerReason} describedBy={offerReason ? 'bulk-offer-reason' : undefined}
                        onClick={() => { close(); setBarcodeOp('offer'); }}
                      >
                        Bulk offer…
                      </MenuItem>
                      {offerReason && <span id="bulk-offer-reason" className={canEditPrice ? 'sr-only' : 'block px-3 pb-2 text-[0.75rem] text-gray-500'}>{offerReason}</span>}
                    </>
                  )}
                  {canBlock && (
                    <MenuItem icon={Ban} danger hint="Paste barcodes, then block or unblock them" disabled={!list.data} onClick={() => { close(); setBarcodeOp('block'); }}>
                      Block or unblock…
                    </MenuItem>
                  )}
                  {(canBulk || canStockBulk || canEditProduct) && (
                    <>
                      <div role="separator" className="my-1 border-t border-gray-100" />
                      <p aria-hidden="true" className="px-3 pt-1 pb-0.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-gray-400">More options</p>
                    </>
                  )}
                  {canBulk && (
                    <MenuItem icon={Percent} hint="By percent or amount, on ticked rows or the filter" disabled={!list.data} onClick={() => { close(); setBulkOpen(true); }}>
                      Change prices by percentage…
                    </MenuItem>
                  )}
                  {canStockBulk && (
                    <MenuItem icon={SlidersHorizontal} hint="Set or reset stock on ticked rows or the filter" disabled={!list.data} onClick={() => { close(); setStockBulkOpen(true); }}>
                      Stock by filter…
                    </MenuItem>
                  )}
                  {canEditProduct && (
                    <MenuItem
                      icon={FolderInput} hint="Put the ticked rows into one category" disabled={ticked.size === 0 || !list.data}
                      title={ticked.size === 0 ? 'Tick rows to put them into a category.' : undefined}
                      onClick={() => { close(); setCategoryOpen(true); }}
                    >
                      Bulk category…
                    </MenuItem>
                  )}
                </>)}
              </BulkActionsMenu>
            </span>
          </div>
        )}
        </div>

        {marketplaceId && !marketplaceProblem && (two && !compareProblem ? (
          <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 border-b border-gray-100 text-xs">
            <label className="inline-flex items-center gap-2 text-gray-700">
              <input type="checkbox" checked={Boolean(differ)} onChange={e => setDiffer(e.target.checked ? 'any' : '')} className="accent-[#027864]" />
              {differLabel}
            </label>
            {differ && (
              <label className="inline-flex items-center gap-1.5 text-gray-600">
                <span>in</span>
                <select data-testid="differ-on" value={differ} onChange={e => setDiffer(e.target.value as MarketplacesDiffer)} className="h-8 px-2 text-xs border border-gray-300 rounded-lg bg-white">
                  <option value="any">price or availability</option>
                  <option value="price">price</option>
                  <option value="availability">availability</option>
                </select>
              </label>
            )}
            {hideMarketplaces}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 border-b border-gray-100 text-xs">
            <label className="inline-flex items-center gap-2 text-gray-700">
              <input type="checkbox" checked={onlyMismatches} onChange={e => setOnlyMismatches(e.target.checked)} className="accent-[#027864]" />
              Only mismatches
            </label>
            <label className="inline-flex items-center gap-2 text-gray-700" title={`Active products in your latest ERP file that ${mpName}'s latest file does not list (the Dashboard's Missing products)`}>
              <input type="checkbox" checked={onlyNotListed} onChange={e => setOnly('notListed', e.target.checked)} className="accent-[#027864]" />
              Only not listed
            </label>
            {hideMarketplaces}
          </div>
        ))}
        {compareProblem && (
          <div role="status" className="px-4 py-2.5 border-b border-gray-100 bg-amber-50 text-xs text-amber-800">
            {`${cmpName} values cannot be shown next to ${mpName}: ${/[.!?]$/.test(compareProblem) ? compareProblem : `${compareProblem}.`} The list below shows ${mpName} alone.`}
          </div>
        )}
        {marketplaceProblem && (
          <div role="status" className="px-4 py-2.5 border-b border-gray-100 bg-amber-50 text-xs text-amber-800">
            {`${mpName} values cannot be shown: ${/[.!?]$/.test(marketplaceProblem) ? marketplaceProblem : `${marketplaceProblem}.`} The list below is the catalogue without them.`}
          </div>
        )}
        {marketplaceMissing && (
          <div role="status" className="px-4 py-2.5 border-b border-gray-100 bg-amber-50 text-xs text-amber-800">
            {`${mpName} values are not available from this server yet; the list below is the catalogue without them.`}
          </div>
        )}
        {showMarketplace && (
          <p data-testid="marketplace-note" className="px-4 py-2.5 border-b border-gray-100 text-[0.75rem] text-gray-500">
            {marketplaceNote(marketplaceId, latestUpload, computedAt)}
            {realMarketplaceValuesEnabled() && can('recon.view') && (
              <> <Link to={updateFilesLink(marketplaceId, 'adjust')} data-testid="catalogue-update-files" className="font-semibold text-[#027864] hover:underline">{`Update the ${mpName} file`}</Link></>
            )}
          </p>
        )}
        {showCompare && (
          <p data-testid="compare-note" className="px-4 py-2.5 border-b border-gray-100 text-[0.75rem] text-gray-500">
            {marketplaceNote(compareId, latestCompare, computedAt)}
            {realMarketplaceValuesEnabled() && can('recon.view') && (
              <> <Link to={updateFilesLink(compareId, 'adjust')} data-testid="catalogue-update-compare-file" className="font-semibold text-[#027864] hover:underline">{`Update the ${cmpName} file`}</Link></>
            )}
          </p>
        )}

        {list.isPending ? (
          <LoadingState label="Loading products…" rows={8} />
        ) : list.isError && !list.data ? (
          <ErrorState error={list.error} title="We could not load the catalogue" onRetry={() => void list.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState
            title={differ && !q && !category ? `${mpName} and ${cmpName} match`
              : onlyMismatches && !q && !category ? `No mismatches on ${mpName}`
              : onlyNotListed && !q && !category ? `Every product is listed on ${mpName}`
                : filtered ? 'No products match this search' : tab === 'all' ? 'No products yet' : `No ${TAB_LABELS[tab].toLowerCase()} products`}
            hint={differ && !q && !category ? `No product shown here differs between their latest files.`
              : onlyMismatches && !q && !category ? `No product shown here differs from ${mpName}'s latest file.`
              : onlyNotListed && !q && !category ? `${mpName}'s latest file lists every active product in your latest ERP file.`
                : filtered ? 'Try another name, barcode or category.' : tab === 'all' ? 'Import an ERP file to add your products.' : undefined}
          />
        ) : (
          <div className="overflow-x-auto" aria-busy={list.isFetching}>
            <table className={`w-full text-left text-xs ${list.isPlaceholderData ? 'opacity-60' : ''}`}>
              <thead className="bg-[#F2F7F6] text-gray-500 uppercase font-semibold text-[0.6875rem] tracking-wider border-b border-gray-100">
                <tr>
                  {canTick && (
                    <th className="pl-4 py-3 w-8">
                      <input type="checkbox" aria-label="Tick every row shown" checked={allTicked} onChange={e => toggle(items.map(p => p.id), e.target.checked)} className="accent-[#027864]" />
                    </th>
                  )}
                  <th className="px-4 py-3">Barcode</th>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3 text-right">{showPrice ? 'ERP price (QAR)' : 'ERP price'}</th>
                  {expectedColumn && <th className="px-4 py-3">Expected price (QAR) <span className="block font-normal normal-case tracking-normal">{EXPECTED_PRICE_HINT}</span></th>}
                  <th className="px-4 py-3 text-right">ERP stock</th>
                  <th className="px-4 py-3 text-right">Catalogue stock</th>
                  {showCompare ? (
                    <>
                      <th className="hidden md:table-cell px-4 py-3">{mpName}</th>
                      <th className="hidden md:table-cell px-4 py-3">{cmpName}</th>
                      <th className="hidden md:table-cell px-4 py-3">{`${mpName} vs ${cmpName}`}</th>
                    </>
                  ) : showMarketplace && (
                    <>
                      <th className="hidden md:table-cell px-4 py-3">{`Availability on ${mpName}`}</th>
                      <th className="hidden md:table-cell px-4 py-3 text-right">{`Price on ${mpName}`}</th>
                      <th className="hidden md:table-cell px-4 py-3">Compared</th>
                    </>
                  )}
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3 w-12"><span className="sr-only">Options</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-gray-700">
                {items.map(p => {
                  return (
                    <React.Fragment key={p.id}>
                    <tr className={ticked.has(p.id) ? 'bg-[#F2F7F6]' : 'hover:bg-gray-50'}>
                      {canTick && (
                        <td className="pl-4 py-3">
                          <input type="checkbox" aria-label={`Tick ${p.nameEn}`} checked={ticked.has(p.id)} onChange={e => toggle([p.id], e.target.checked)} className="accent-[#027864]" />
                        </td>
                      )}
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          <Barcode className="w-4 h-4 shrink-0 text-[#027864]" aria-hidden="true" />
                          <span data-testid="barcode" className="font-mono text-[0.875rem] font-bold tracking-wider text-gray-900">{p.barcode}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3 min-w-[13.75rem]">
                        <Link to={pathFor('product-detail', p.id)} className="font-semibold text-gray-900 hover:text-[#027864] hover:underline">{p.nameEn}</Link>
                        {p.nameAr ? <div dir="rtl" lang="ar" className="text-[0.75rem] text-gray-500 text-left">{p.nameAr}</div>
                          : <div className="text-[0.75rem] text-amber-700">No Arabic name</div>}
                        {showCompare
                          ? <StackedTwoMarketplaces a={p.marketplace} b={p.compareMarketplace} aName={mpName} bName={cmpName} latestA={latestUpload} latestB={latestCompare} />
                          : showMarketplace && <StackedMarketplaceValues m={p.marketplace} name={mpName} latest={latestUpload} />}
                      </td>
                      <td className="px-4 py-3 text-right font-mono whitespace-nowrap">{showPrice ? money2(p.erpPrice) : qar(p.erpPrice)}</td>
                      {expectedColumn && (
                        <td className="px-4 py-3 whitespace-nowrap" data-testid="marketplace-price">
                          {p.marketplacePrice
                            ? <span className="inline-flex items-center gap-2"><span className="font-mono">{money2(p.marketplacePrice.price)}</span><PriceSourceChip source={p.marketplacePrice.source} /></span>
                            : <span className="text-gray-400">—</span>}
                        </td>
                      )}
                      <td className="px-4 py-3 text-right whitespace-nowrap"><ErpStockCell erpStock={p.erpStock} erpNegativeStock={p.erpNegativeStock} /></td>
                      <td className="px-4 py-3 text-right whitespace-nowrap"><CatalogueStockCell catalogueStock={p.catalogueStock} source={p.catalogueStockSource} conflict={p.stockConflict} /></td>
                      {showCompare ? (
                        <>
                          <td className="hidden md:table-cell px-4 py-3 whitespace-nowrap" data-testid="mp-a-cell"><MarketplaceSummaryCell m={p.marketplace} latest={latestUpload} /></td>
                          <td className="hidden md:table-cell px-4 py-3 whitespace-nowrap" data-testid="mp-b-cell"><MarketplaceSummaryCell m={p.compareMarketplace} latest={latestCompare} /></td>
                          <td className="hidden md:table-cell px-4 py-3" data-testid="mp-difference-cell"><DifferenceBadge a={p.marketplace} b={p.compareMarketplace} aName={mpName} bName={cmpName} /></td>
                        </>
                      ) : showMarketplace && (
                        <>
                          <td className="hidden md:table-cell px-4 py-3 whitespace-nowrap" data-testid="mp-availability-cell"><MarketplaceAvailabilityCell m={p.marketplace} /></td>
                          <td className="hidden md:table-cell px-4 py-3 text-right whitespace-nowrap" data-testid="mp-price-cell"><MarketplacePriceCell m={p.marketplace} latest={latestUpload} /></td>
                          <td className="hidden md:table-cell px-4 py-3" data-testid="mp-compared-cell"><ComparedBadge m={p.marketplace} /></td>
                        </>
                      )}
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-2">
                          <StatusToggle product={p} canEdit={canEditProduct} canActivate={canActivate} />
                          <ProductStatusPill status={p.status} />
                        </span>
                        {!p.inLatestErpFile && <div className="mt-1 text-[0.75rem] text-amber-700">Not in latest ERP file</div>}
                      </td>
                      <td className="px-4 py-3">
                        <CategoryCell product={p} tree={tree.data} names={names} editable={canEditProduct} />
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <RowOptionsMenu name={p.nameEn}>
                          {close => (<>
                            <RowMenuLink icon={Eye} to={pathFor('product-detail', p.id)}>View details</RowMenuLink>
                            {canEditPrice && (
                              <RowMenuButton icon={TrendingUp} label={`Change the price of ${p.nameEn}`} onClick={() => { close(); setEditing(editing === p.id ? null : p.id); }}>
                                {editing === p.id ? 'Close price editor' : 'Change price'}
                              </RowMenuButton>
                            )}
                            {canEditPrice && (
                              <RowMenuButton icon={Tag} label={`Set an offer on ${p.nameEn}`} onClick={() => { close(); setRowTarget([p]); setBarcodeOp('offer'); }}>
                                Set an offer
                              </RowMenuButton>
                            )}
                            {canStockBulk && (
                              <RowMenuButton icon={Boxes} label={`Update the stock of ${p.nameEn}`} onClick={() => { close(); setRowTarget([p]); setBarcodeOp('stock'); }}>
                                Update stock
                              </RowMenuButton>
                            )}
                            {canEditProduct && (
                              <RowMenuButton icon={FolderInput} label={`Move ${p.nameEn} to a category`} onClick={() => { close(); setRowTarget([p]); setCategoryOpen(true); }}>
                                Move to a category
                              </RowMenuButton>
                            )}
                            <RowMenuButton icon={Copy} label={`Copy the barcode of ${p.nameEn}`} onClick={() => { close(); void copyBarcode(p.barcode); }}>
                              Copy barcode
                            </RowMenuButton>
                            {canBlock && (
                              <>
                                <div role="separator" className="my-1 border-t border-gray-100" />
                                <RowMenuButton icon={Ban} danger label={`Block ${p.nameEn}`} onClick={() => { close(); setBlocking([p]); }}>
                                  Block
                                </RowMenuButton>
                              </>
                            )}
                          </>)}
                        </RowOptionsMenu>
                      </td>
                    </tr>
                    {canEditPrice && editing === p.id && (
                      <tr aria-label={`Price editor for ${p.nameEn}`}>
                        <td colSpan={columns} className="px-4 py-4 bg-[#F8FBFA] border-t border-gray-100">
                          <RowPriceEditor productId={p.id} onClose={() => setEditing(null)} />
                        </td>
                      </tr>
                    )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {list.isFetchNextPageError && (
          <div role="alert" className="px-4 py-3 text-xs text-red-700 border-t border-gray-100 flex items-center gap-3">
            We could not load more products.
            <button onClick={() => void list.fetchNextPage()} className="font-semibold underline">Try again</button>
          </div>
        )}
        {list.hasNextPage && !list.isFetchNextPageError && (
          <div className="p-4 border-t border-gray-100 text-center">
            <button
              onClick={() => void list.fetchNextPage()}
              disabled={list.isFetchingNextPage}
              className="h-9 px-4 rounded-lg text-xs font-semibold border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50"
            >
              {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
            </button>
          </div>
        )}
        </>)}
      </div>

      {bulkOpen && (
        <BulkPriceChangeDialog
          tickedIds={[...ticked]}
          filter={bulkFilter}
          // The list's own count for this search and category: exactly the active products a filter selection takes.
          filterActiveCount={bulkCountPending ? undefined : bulkCounts?.active}
          filterCountPending={bulkCountPending}
          filterSummary={filterSummary}
          onClose={() => setBulkOpen(false)}
          onApplied={() => setTick({ key: filterKey, ids: new Set() })}
        />
      )}
      {blocking && (
        <BlockDialog
          products={blocking}
          onClose={() => setBlocking(null)}
          onBlocked={r => { if (r.blocked > 0) { setTick({ key: filterKey, ids: new Set() }); setEditing(null); } }}
        />
      )}
      {barcodeOp && (
        <BarcodeBulkDialog
          op={barcodeOp}
          ticked={dialogProducts}
          onClose={() => { setBarcodeOp(null); setRowTarget(null); }}
          onApplied={() => { if (!rowTarget) setTick({ key: filterKey, ids: new Set() }); setEditing(null); }}
        />
      )}
      {categoryOpen && (
        <BulkCategoryDialog
          products={dialogProducts}
          tree={tree.data}
          names={names}
          onClose={() => { setCategoryOpen(false); setRowTarget(null); }}
          onApplied={() => { if (!rowTarget) setTick({ key: filterKey, ids: new Set() }); }}
        />
      )}
      {stockBulkOpen && (
        <BulkStockDialog
          tickedIds={[...ticked]}
          filter={bulkFilter}
          // The list's "All" count for this search and category: a stock filter selection takes any status.
          filterCount={bulkCountPending ? undefined : bulkCounts?.all}
          filterSummary={filterSummary}
          onClose={() => setStockBulkOpen(false)}
          onApplied={() => setTick({ key: filterKey, ids: new Set() })}
        />
      )}
    </div>
  );
};
