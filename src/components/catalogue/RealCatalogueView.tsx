import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, FolderTree, Search, Sparkles, Upload } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../auth/AuthContext';
import { MARKETPLACES_DIFFER, PRODUCT_TABS, type MarketplaceStatusFilter, type MarketplacesDiffer, type ProductTab } from '../../api/products';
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
import { CompareWith } from './CompareWith';
import { marketplaceName, useReconSummary } from '../recon/shared';
import { realMarketplaceValuesEnabled, realPricingEnabled, realReconEnabled, realSettingsEnabled } from '../../lib/features';
import { updateFilesLink } from '../updateFiles/urlState';
import { money2 } from '../../lib/format';
import { EXPECTED_PRICE_HINT, PriceSourceChip } from '../pricing/shared';
import { RowPriceEditor } from '../pricing/InlinePriceEditor';
import { BulkPriceChangeDialog } from '../pricing/BulkPriceChangeDialog';
import { BulkOfferPanel } from '../pricing/BulkOfferPanel';
import { BULK_OFFER_ROWS_MAX } from '../../api/pricing';
import { CatalogueStockCell } from '../stock/StockCell';
import { BulkStockDialog } from '../stock/BulkStockDialog';
import { CatalogueExportButton } from './CatalogueExportButton';
import { MarketplaceCatalogue } from './MarketplaceCatalogue';
import { BlockedProductsView } from './BlockedProductsView';
import { BLOCK_PERMISSION, BlockDialog, useBlockedCount, type BlockTarget } from './blocking';
import type { ReconMarketplaceId } from '../../api/recon';

const TAB_LABELS: Record<ProductTab, string> = {
  all: 'All', active: 'Active', inactive: 'Inactive', new: 'New', missing: 'Missing from ERP',
};
const NONE: ReadonlySet<string> = new Set();

/** 'Search "milk" · Dairy › Milk', or '' when the list is not filtered (the status tab is left out on purpose). */
function describeFilter(q: string, categoryId: string | undefined, subcategoryId: string | undefined, names: Map<string, Category>): string {
  const sub = subcategoryId ? names.get(subcategoryId) : undefined;
  const cat = categoryId ? names.get(categoryId) : sub?.parentId ? names.get(sub.parentId) : undefined;
  const where = sub ? `${cat?.nameEn ?? 'Category'} › ${sub.nameEn}` : cat ? cat.nameEn : subcategoryId || categoryId ? 'the chosen category' : '';
  return [q ? `Search "${q}"` : '', where].filter(Boolean).join(' · ');
}

/**
 * The catalogue page's views: ?view=talabat|snoonu|blocked (none = the catalogue). Blocked is not a top tab: it is the
 * last of the catalogue's status tabs (All … Missing from ERP | Blocked).
 */
export const CATALOGUE_VIEWS = ['catalogue', 'talabat', 'snoonu', 'blocked'] as const;
export type CatalogueViewId = (typeof CATALOGUE_VIEWS)[number];
const TOP_VIEWS: readonly CatalogueViewId[] = ['catalogue', 'talabat', 'snoonu'];
const MARKETPLACE_VIEWS: Partial<Record<CatalogueViewId, ReconMarketplaceId>> = { talabat: 'talabat', snoonu: 'snoonu' };

const ViewTabs: React.FC<{ view: CatalogueViewId; onChange: (v: CatalogueViewId) => void }> = ({ view, onChange }) => {
  const selected = view === 'blocked' ? 'catalogue' : view;
  return (
    <div role="tablist" aria-label="Catalogue view" className="flex flex-wrap gap-1 border-b border-gray-200">
      {TOP_VIEWS.map(v => (
        <button
          key={v} role="tab" aria-selected={selected === v} onClick={() => onChange(v)}
          className={`px-4 py-2.5 text-sm font-semibold border-b-2 -mb-px ${selected === v ? 'border-[#027864] text-[#027864]' : 'border-transparent text-gray-500 hover:text-gray-800'}`}
        >
          {v === 'catalogue' ? 'Catalogue' : marketplaceName(v)}
        </button>
      ))}
    </div>
  );
};

/**
 * CAT-001 with its views: Catalogue | Talabat | Snoonu. The catalogue (every status tab) and the marketplace tabs leave
 * blocked products out; the catalogue's last status tab, Blocked (n), lists them. The view lives in the URL (?view=).
 */
export const RealCatalogueView: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const asked = params.get('view');
  const view: CatalogueViewId = (CATALOGUE_VIEWS as readonly string[]).includes(asked ?? '') ? asked as CatalogueViewId : 'catalogue';
  // A new view is a history entry and starts clean: the catalogue's compare and filter parameters belong to it.
  const choose = (v: CatalogueViewId) => setParams(v === 'catalogue' ? new URLSearchParams() : new URLSearchParams({ view: v }));
  const tabs = <ViewTabs view={view} onChange={choose} />;
  if (view === 'catalogue' || view === 'blocked') {
    return <CatalogueList viewTabs={tabs} showBlocked={view === 'blocked'} onShowBlocked={on => choose(on ? 'blocked' : 'catalogue')} />;
  }
  const marketplaceId = MARKETPLACE_VIEWS[view];
  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">Catalogue</h1>
        <p className="text-xs text-gray-500 mt-0.5">All products in your Qorloop catalogue. Keep Arabic names, categories and status up to date.</p>
      </div>
      {tabs}
      {marketplaceId && <MarketplaceCatalogue key={marketplaceId} marketplaceId={marketplaceId} />}
    </div>
  );
};

/**
 * The Catalogue tab: GET /api/products, with per-tab counts from the backend (blocked products left out). "Compare with"
 * shows one or two marketplaces' values next to the catalogue's, read-only; the list is always your catalogue.
 */
const CatalogueList: React.FC<{ viewTabs: React.ReactNode; showBlocked: boolean; onShowBlocked: (on: boolean) => void }> = ({ viewTabs, showBlocked, onShowBlocked }) => {
  const { openUploadModal } = useApp();
  const { can } = useAuth();
  const blockedCount = useBlockedCount();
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
  // &notListed=1 (the Dashboard's "Not listed" box): only the products the marketplace's latest file does not list.
  const onlyNotListed = Boolean(marketplaceId) && !two && params.get('notListed') === '1';
  const onlyMismatches = Boolean(marketplaceId) && !two && !onlyNotListed && params.get('mismatches') === '1';
  const marketplaceStatus: MarketplaceStatusFilter | '' = onlyNotListed ? 'not_in_file' : onlyMismatches ? 'mismatch' : '';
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
  const canTick = canBulk || canStockBulk || canEditPrice || canBlock;
  const [stockBulkOpen, setStockBulkOpen] = useState(false);
  const [offerOpen, setOfferOpen] = useState(false);
  const [offerTooMany, setOfferTooMany] = useState(false);
  const offerReason = !canEditPrice ? 'You need permission to edit prices to set offers.' : ticked.size === 0 ? 'Tick rows to set an offer on them.' : undefined;
  const openOffer = () => {
    if (ticked.size > BULK_OFFER_ROWS_MAX) setOfferTooMany(true);
    else { setOfferTooMany(false); setOfferOpen(true); }
  };
  // The bulk changes take no marketplace filter: with "Only mismatches" or "Only where … differ" on, the list's counts
  // are narrowed, so count apart.
  const narrowedByStatus = Boolean(marketplaceId && (marketplaceStatus || (differ && !compareProblem)) && !marketplaceProblem);
  const narrowedLabel = differ ? differLabel : onlyNotListed ? 'Only not listed' : 'Only mismatches';
  const plainCounts = useProductCounts(
    { q: filter.q, tab: 'all', categoryId: filter.categoryId, subcategoryId: filter.subcategoryId },
    narrowedByStatus && (bulkOpen || stockBulkOpen),
  );
  const bulkCounts = narrowedByStatus ? plainCounts.data : counts;
  const bulkCountPending = narrowedByStatus
    ? plainCounts.isPending || plainCounts.isFetching
    : list.isPending || list.isPlaceholderData || (list.isFetching && !list.isFetchingNextPage);
  const rowActions = canEditPrice || canBlock;
  const columns = 7 + (showPrice ? 1 : 0) + (rowActions ? 1 : 0) + (canTick ? 1 : 0) + (showMarketplace ? 3 : 0);

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-gray-900">Catalogue</h1>
          <p className="text-xs text-gray-500 mt-0.5">All products in your Qorloop catalogue. Keep Arabic names, categories and status up to date.</p>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          {can('reports.export') && <CatalogueExportButton filter={filter} categories={names} disabled={list.isPending || list.isPlaceholderData} />}
          <Link to={pathFor('categories')} className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50">
            <FolderTree className="w-3.5 h-3.5 text-gray-500" /> Categories
          </Link>
          <Link to={pathFor('new-products')} className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50">
            <Sparkles className="w-3.5 h-3.5 text-gray-500" /> New products
          </Link>
          {/* The product list has no stock-conflict filter (GET /api/products takes none), so the conflicts have their own page. */}
          <Link to={pathFor('stock-conflicts')} className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50">
            <AlertTriangle className="w-3.5 h-3.5 text-gray-500" /> Stock conflicts
          </Link>
          {can('uploads.upload') && (
            <button onClick={() => openUploadModal('erp')} className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-[#027864] hover:bg-[#02604F] rounded-lg">
              <Upload className="w-3.5 h-3.5" /> Import from ERP
            </button>
          )}
        </div>
      </div>

      {viewTabs}

      {choices.length > 0 && !showBlocked && (
        <CompareWith marketplaceIds={choices.map(c => c.marketplaceId)} selected={[marketplaceId, compareId].filter(Boolean)} onChange={choose} />
      )}

      <div className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden">
        <div role="tablist" aria-label="Product status" className="flex flex-wrap gap-1 px-4 pt-3 border-b border-gray-100">
          {PRODUCT_TABS.map(t => (
            <button
              key={t}
              role="tab"
              aria-selected={!showBlocked && tab === t}
              onClick={() => { setTab(t); if (showBlocked) onShowBlocked(false); }}
              className={`px-3 py-2 text-xs font-semibold border-b-2 -mb-px ${!showBlocked && tab === t ? 'border-[#027864] text-[#027864]' : 'border-transparent text-gray-500 hover:text-gray-800'}`}
            >
              {TAB_LABELS[t]}{counts ? ` (${counts[t]})` : ''}
            </button>
          ))}
          {/* Blocked products are left out of every tab before it; this one lists them (its number ignores the search). */}
          <button
            role="tab"
            aria-selected={showBlocked}
            onClick={() => onShowBlocked(true)}
            className={`px-3 py-2 text-xs font-semibold border-b-2 -mb-px ${showBlocked ? 'border-[#027864] text-[#027864]' : 'border-transparent text-gray-500 hover:text-gray-800'}`}
          >
            {`Blocked${typeof blockedCount.data === 'number' ? ` (${blockedCount.data.toLocaleString('en-US')})` : ''}`}
          </button>
        </div>

        {showBlocked ? <BlockedProductsView embedded /> : (<>

        <div className="flex flex-col md:flex-row gap-3 p-4 border-b border-gray-100">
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
        </div>

        {canTick && (
          <div role="toolbar" aria-label={canBulk ? 'Bulk price change' : canStockBulk ? 'Bulk stock edit' : canEditPrice ? 'Bulk offer' : 'Block products'} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-gray-100 bg-[#F8FBFA] text-xs text-gray-600">
            <span data-testid="ticked-count">
              {ticked.size > 0 ? `${ticked.size} ${ticked.size === 1 ? 'product' : 'products'} ticked`
                : canBulk ? 'Tick rows to change their prices or offers, or change every active product matching the filter.'
                  : canStockBulk ? 'Tick rows to change their stock together, or change every product matching the filter.'
                    : canEditPrice ? 'Tick rows to set an offer on them.'
                      : 'Tick rows to block them together.'}
              {narrowedByStatus && ` A bulk change uses the search and category only, not "${narrowedLabel}".`}
            </span>
            <span className="flex items-center gap-2">
              {ticked.size > 0 && (
                <button type="button" onClick={() => setTick({ key: filterKey, ids: new Set() })} className="h-8 px-3 rounded-lg font-semibold border border-gray-300 bg-white hover:bg-gray-50">Clear ticks</button>
              )}
              {canBlock && (
                <button
                  type="button" onClick={() => setBlocking(items.filter(p => ticked.has(p.id)))} disabled={ticked.size === 0 || !list.data}
                  title={ticked.size === 0 ? 'Tick rows to block them.' : undefined}
                  className="h-8 px-3 rounded-lg font-semibold border border-red-200 text-red-700 bg-white hover:bg-red-50 disabled:opacity-50"
                >
                  Block…
                </button>
              )}
              {canStockBulk && (
                <button type="button" onClick={() => setStockBulkOpen(true)} disabled={!list.data} className="h-8 px-3 rounded-lg font-semibold border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50">
                  Bulk stock edit…
                </button>
              )}
              {showPrice && (
                <>
                  <button
                    type="button" onClick={openOffer} disabled={Boolean(offerReason) || !list.data}
                    title={offerReason} aria-describedby={offerReason ? 'bulk-offer-reason' : undefined}
                    className="h-8 px-3 rounded-lg font-semibold border border-[#027864] text-[#027864] bg-white hover:bg-[#E3FAF3] disabled:opacity-50"
                  >
                    Bulk offer…
                  </button>
                  {offerReason && <span id="bulk-offer-reason" className={canEditPrice ? 'sr-only' : 'text-[0.6875rem] text-gray-500'}>{offerReason}</span>}
                </>
              )}
              {canBulk && (
                <button type="button" onClick={() => setBulkOpen(true)} disabled={!list.data} className="h-8 px-3 rounded-lg font-semibold text-white bg-[#027864] hover:bg-[#02604F] disabled:opacity-50">
                  Bulk price change…
                </button>
              )}
            </span>
          </div>
        )}
        {canTick && offerTooMany && ticked.size > BULK_OFFER_ROWS_MAX && (
          <div role="alert" className="px-4 py-2.5 border-b border-gray-100 bg-amber-50 text-xs text-amber-900">
            {`Too many for the table: the Bulk offer table takes at most ${BULK_OFFER_ROWS_MAX} products; ${ticked.size} are ticked. Untick some rows, or set offers in smaller groups.`}
          </div>
        )}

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
            <span className="text-gray-500">{`Read-only: compared with each other, from their latest files. "Only on ${mpName}" counts as different.`}</span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 border-b border-gray-100 text-xs">
            <label className="inline-flex items-center gap-2 text-gray-700">
              <input type="checkbox" checked={onlyMismatches} onChange={e => setOnlyMismatches(e.target.checked)} className="accent-[#027864]" />
              Only mismatches
            </label>
            <label className="inline-flex items-center gap-2 text-gray-700">
              <input type="checkbox" checked={onlyNotListed} onChange={e => setOnly('notListed', e.target.checked)} className="accent-[#027864]" />
              Only not listed
            </label>
            <span className="text-gray-500">{`Read-only: the ${mpName} values come from its latest file.`}</span>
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
          <p data-testid="marketplace-note" className="px-4 py-2.5 border-b border-gray-100 text-[0.6875rem] text-gray-500">
            {marketplaceNote(marketplaceId, latestUpload, computedAt)}
            {realMarketplaceValuesEnabled() && can('recon.view') && (
              <> <Link to={updateFilesLink(marketplaceId, 'adjust')} data-testid="catalogue-update-files" className="font-semibold text-[#027864] hover:underline">{`Update the ${mpName} file`}</Link></>
            )}
          </p>
        )}
        {showCompare && (
          <p data-testid="compare-note" className="px-4 py-2.5 border-b border-gray-100 text-[0.6875rem] text-gray-500">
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
              : onlyNotListed && !q && !category ? `${mpName}'s latest file lists every product shown here.`
                : filtered ? 'Try another name, barcode or category.' : tab === 'all' ? 'Import an ERP file to add your products.' : undefined}
          />
        ) : (
          <div className="overflow-x-auto" aria-busy={list.isFetching}>
            <table className={`w-full text-left text-xs ${list.isPlaceholderData ? 'opacity-60' : ''}`}>
              <thead className="bg-[#F2F7F6] text-gray-500 uppercase font-semibold text-[0.625rem] tracking-wider border-b border-gray-100">
                <tr>
                  {canTick && (
                    <th className="pl-4 py-3 w-8">
                      <input type="checkbox" aria-label="Tick every row shown" checked={allTicked} onChange={e => toggle(items.map(p => p.id), e.target.checked)} className="accent-[#027864]" />
                    </th>
                  )}
                  <th className="px-4 py-3">Barcode</th>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3 text-right">{showPrice ? 'ERP price (QAR)' : 'ERP price'}</th>
                  {showPrice && <th className="px-4 py-3">Expected price (QAR) <span className="block font-normal normal-case tracking-normal">{EXPECTED_PRICE_HINT}</span></th>}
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
                  {rowActions && <th className="px-4 py-3"><span className="sr-only">{canEditPrice ? 'Price actions' : 'Actions'}</span></th>}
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
                      <td className="px-4 py-3 font-mono text-[0.6875rem] text-gray-900 whitespace-nowrap">{p.barcode}</td>
                      <td className="px-4 py-3 min-w-[13.75rem]">
                        <Link to={pathFor('product-detail', p.id)} className="font-semibold text-gray-900 hover:text-[#027864] hover:underline">{p.nameEn}</Link>
                        {p.nameAr ? <div dir="rtl" lang="ar" className="text-[0.6875rem] text-gray-500 text-left">{p.nameAr}</div>
                          : <div className="text-[0.6875rem] text-amber-700">No Arabic name</div>}
                        {showCompare
                          ? <StackedTwoMarketplaces a={p.marketplace} b={p.compareMarketplace} aName={mpName} bName={cmpName} latestA={latestUpload} latestB={latestCompare} />
                          : showMarketplace && <StackedMarketplaceValues m={p.marketplace} name={mpName} latest={latestUpload} />}
                      </td>
                      <td className="px-4 py-3 text-right font-mono whitespace-nowrap">{showPrice ? money2(p.erpPrice) : qar(p.erpPrice)}</td>
                      {showPrice && (
                        <td className="px-4 py-3 whitespace-nowrap" data-testid="marketplace-price">
                          {p.marketplacePrice
                            ? <span className="inline-flex items-center gap-2"><span className="font-mono">{money2(p.marketplacePrice.price)}</span><PriceSourceChip source={p.marketplacePrice.source} /></span>
                            : <span className="text-gray-400">—</span>}
                        </td>
                      )}
                      <td className="px-4 py-3 text-right font-mono">{p.erpStock}</td>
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
                        {!p.inLatestErpFile && <div className="mt-1 text-[0.6875rem] text-amber-700">Not in latest ERP file</div>}
                      </td>
                      <td className="px-4 py-3">
                        <CategoryCell product={p} tree={tree.data} names={names} editable={canEditProduct} />
                      </td>
                      {rowActions && (
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-3">
                          {canEditPrice && (
                            <button
                              type="button" onClick={() => setEditing(editing === p.id ? null : p.id)} aria-expanded={editing === p.id}
                              aria-label={`Change the price of ${p.nameEn}`} className="font-semibold text-[#027864] hover:underline"
                            >
                              Change price
                            </button>
                          )}
                          {canBlock && (
                            <button type="button" onClick={() => setBlocking([p])} aria-label={`Block ${p.nameEn}`} className="font-semibold text-red-700 hover:underline">
                              Block
                            </button>
                          )}
                        </td>
                      )}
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
      {offerOpen && (
        <BulkOfferPanel
          products={items.filter(p => ticked.has(p.id))}
          onClose={() => setOfferOpen(false)}
          onApplied={() => setTick({ key: filterKey, ids: new Set() })}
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
