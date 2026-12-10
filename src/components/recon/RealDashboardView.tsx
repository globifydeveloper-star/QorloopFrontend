import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, ArrowRight, Box, ChevronRight, CircleAlert, CircleCheck, CircleMinus, Clock, Package, PackageMinus, RotateCw, ShoppingBag, Slash, Tag,
  TriangleAlert, Upload,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../auth/AuthContext';
import type { ReconMarketplaceSummary, ReconReference } from '../../api/recon';
import { pathFor } from '../../routes/paths';
import { realCatalogueEnabled } from '../../lib/features';
import { CompareAgainstToggle } from '../common/CompareAgainstToggle';
import { AdvancedDisclosure, useAdvanced } from '../common/AdvancedDisclosure';
import { ActiveOffersDashboard } from '../pricing/ActiveOffersDashboard';
import { EmptyState, ErrorState, LoadingState } from '../common/States';
import { HOW_IT_WORKS } from '../../content/howItWorks';
import { QuickEditButton, QuickEditDrawer, rowClickOpens } from './QuickEditDrawer';
import { stockFileLink } from './stockFileLink';
import {
  NoReconAccess, RecomputeBanner, REFERENCE_IN_TEXT, RowValues, STOCK_ISSUE_META, fileNote, freshnessText, marketplaceName, qatarDateTime,
  reconErrorText, useRecompute, useRecomputeState, useReconRows, useReconSummary,
} from './shared';

/** Rows shown under "Most urgent stock issues"; the full list is the stock report. */
export const ATTENTION_ROWS = 5;

/** A report link that keeps the marketplace and the compare choice (reference=erp opens Advanced on the report). */
export const reportLink = (kind: 'stock' | 'price', marketplaceId: string, reference: ReconReference) =>
  `${pathFor(kind === 'stock' ? 'reports-stock' : 'reports-price-discrepancies')}?${new URLSearchParams({ marketplace: marketplaceId, reference })}`;

/** DASH-001 on GET /api/recon/summary: one card per marketplace that has a summary. Every count is the server's. */
export const RealDashboardView: React.FC = () => {
  const { can } = useAuth();
  return can('recon.view') ? <Dashboard /> : <NoReconAccess />;
};

const Dashboard: React.FC = () => {
  const { openUploadModal, showToast } = useApp();
  const { can } = useAuth();
  // Without Advanced the Dashboard compares with Catalogue pricing. Inside it, undefined is the store's default (pricing
  // settings); the server names it in the reply.
  const [advanced] = useAdvanced();
  const [chosen, setRequested] = useState<ReconReference | undefined>(undefined);
  const requested: ReconReference | undefined = advanced ? chosen : 'marketplace';
  const summary = useReconSummary(requested);
  const recomputeState = useRecomputeState();
  const recompute = useRecompute(summary.data);
  const reference = requested ?? summary.data?.reference;
  const [selected, setSelected] = useState<string | undefined>(undefined);

  // The pending recompute clears when a newer summary arrives.
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !recomputeState) showToast('The comparison is up to date', 'success');
    wasPending.current = Boolean(recomputeState && !recomputeState.timedOut);
  }, [recomputeState, showToast]);

  const runRecompute = () => recompute.mutate(undefined, {
    onError: e => showToast(`We could not start the comparison: ${reconErrorText(e)}`, 'error'),
  });

  const data = summary.data;
  const connected = data?.marketplaces.filter(m => m.hasData).length ?? 0;
  // The chosen marketplace, else the first one with a file, else the first one.
  const current = data && (data.marketplaces.find(m => m.marketplaceId === selected)
    ?? data.marketplaces.find(m => m.hasData) ?? data.marketplaces[0]);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[1.75rem] leading-tight font-extrabold tracking-tight text-gray-900">{greeting()}</h1>
          <p className="mt-0.5 text-sm sm:text-base text-gray-500">Here&rsquo;s what&rsquo;s happening with your products.</p>
          <p className="mt-1 text-[0.6875rem] text-gray-400">
            {data ? <>Last compared {data.computedAt ? qatarDateTime(data.computedAt) : 'never'} (Qatar time). Prices are compared with {REFERENCE_IN_TEXT[data.reference]}.</>
              : 'Your ERP compared with each marketplace.'}
          </p>
        </div>
        <div className="flex flex-col items-start lg:items-end gap-3">
          {data && (
            <span data-testid="connected" className="inline-flex items-center gap-2 h-8 px-3 rounded-full bg-white border border-gray-200 shadow-xs text-xs text-gray-700">
              <CircleCheck className="w-4 h-4 text-white fill-[#0F9F7F]" aria-hidden />
              {connected} {connected === 1 ? 'marketplace' : 'marketplaces'} connected
            </span>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <AdvancedDisclosure id="dashboard-advanced">
              <CompareAgainstToggle value={reference} onChange={setRequested} disabled={!reference} />
            </AdvancedDisclosure>
            {can('pricing.edit') && (
              <button
                onClick={runRecompute}
                disabled={recompute.isPending || Boolean(recomputeState && !recomputeState.timedOut)}
                className="inline-flex items-center gap-2 h-9 px-3.5 text-xs font-semibold text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                <RotateCw className="w-3.5 h-3.5" aria-hidden /> Run comparison
              </button>
            )}
            {can('uploads.upload') && (
              <button onClick={() => openUploadModal()} className="inline-flex items-center gap-2 h-9 px-3.5 text-xs font-semibold text-white bg-[#027864] hover:bg-[#02604F] rounded-lg">
                <Upload className="w-3.5 h-3.5" aria-hidden /> Upload file
              </button>
            )}
          </div>
        </div>
      </div>

      <RecomputeBanner state={recomputeState} />

      {data && <NegativeStockCard count={data.negativeStock ?? 0} />}

      {summary.isPending ? (
        <LoadingState label="Loading the comparison…" rows={4} />
      ) : summary.isError && !data ? (
        <div className="bg-white border border-gray-200 rounded-2xl">
          <ErrorState error={summary.error} title="We could not load the comparison" onRetry={() => void summary.refetch()} />
        </div>
      ) : !data || !current ? (
        <div className="bg-white border border-gray-200 rounded-2xl">
          <EmptyState
            title="No comparison yet"
            hint="Enable a marketplace and upload your ERP file with Upload file above; each marketplace then gets a tab here."
            action={<HowItWorksLink />}
          />
        </div>
      ) : (
        <div className={`space-y-5 ${summary.isPlaceholderData ? 'opacity-60' : ''}`} aria-busy={summary.isFetching}>
          {data.marketplaces.length > 1 && (
            <div className="flex justify-center">
              <div role="tablist" aria-label="Marketplace" className="inline-flex flex-wrap justify-center gap-1 p-1 rounded-full bg-white border border-gray-200 shadow-sm">
                {data.marketplaces.map(m => {
                  const on = m.marketplaceId === current.marketplaceId;
                  return (
                    <button
                      key={m.marketplaceId}
                      role="tab"
                      id={`mp-tab-${m.marketplaceId}`}
                      aria-selected={on}
                      aria-controls={`mp-panel-${m.marketplaceId}`}
                      onClick={() => setSelected(m.marketplaceId)}
                      className={`inline-flex items-center justify-center gap-2 h-9 min-w-[7rem] px-5 rounded-full text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D9A9]/60 ${
                        on ? 'bg-[#0B6B5C] text-white shadow-sm' : 'text-gray-600 hover:bg-gray-50'}`}
                    >
                      <ShoppingBag className="w-4 h-4" aria-hidden />
                      {marketplaceName(m.marketplaceId)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <MarketplacePanel key={current.marketplaceId} summary={current} reference={data.reference} />
        </div>
      )}

      {/* Below: the running offers. */}
      {can('pricing.view') ? <ActiveOffersDashboard /> : null}
    </div>
  );
};

/** "Good morning!" / "Good afternoon!" / "Good evening!" by the local hour. */
export const greeting = (d = new Date()) => {
  const h = d.getHours();
  return h < 12 ? 'Good morning!' : h < 18 ? 'Good afternoon!' : 'Good evening!';
};

const count = (n: number) => n.toLocaleString('en-US');
const products = (n: number) => `${count(n)} ${n === 1 ? 'product' : 'products'}`;

/**
 * "Negative inventory" from negativeStock in the recon summary (the store as a whole, not one marketplace), opening the
 * Negative inventory list. Like the former stock conflicts badge: hidden at 0 (and on a backend without the field), and
 * without a link when the list is not reachable (no VITE_REAL_CATALOGUE, or no products.view).
 */
export const NegativeStockCard: React.FC<{ count: number }> = ({ count: n }) => {
  const { can } = useAuth();
  if (n <= 0) return null;
  const text = products(n);
  const body = (
    <>
      <span className="w-11 h-11 rounded-full flex items-center justify-center shrink-0 bg-amber-50 text-amber-600"><PackageMinus className="w-5 h-5" aria-hidden /></span>
      <div className="min-w-0 flex-1">
        <div className="text-xs font-semibold text-gray-600">Negative inventory</div>
        <div data-testid="negative-stock-count" className="mt-0.5 text-2xl leading-tight font-bold tracking-tight text-amber-700">{count(n)}</div>
        <div className="text-xs text-gray-500">{n === 1 ? 'product the ERP shows' : 'products the ERP shows'} below 0</div>
      </div>
    </>
  );
  const cls = 'bg-white border border-amber-200 rounded-2xl shadow-xs p-4 flex items-center gap-3';
  return realCatalogueEnabled() && can('products.view')
    ? (
      <Link to={pathFor('negative-stock')} data-testid="negative-stock-card" aria-label={`Negative inventory: ${text} the ERP shows below 0, review them`} className={`${cls} hover:border-amber-300 hover:bg-amber-50/40`}>
        {body}<ChevronRight className="w-4 h-4 text-amber-700" aria-hidden />
      </Link>
    )
    : <div role="status" data-testid="negative-stock-card" className={cls}>{body}</div>;
};

/** Shown in the Dashboard's empty states: the static guide at /how-it-works. */
const HowItWorksLink: React.FC = () => (
  <Link to={pathFor('how-it-works')} className="mt-1 inline-block text-xs font-semibold text-[#027864] hover:underline">{HOW_IT_WORKS.dashboardEmptyLink}</Link>
);

type Issue = {
  kind: 'stock' | 'price' | 'missing';
  title: string;
  text: string;
  value: number;
  action: string;
  to?: string;
  Icon: React.ElementType;
  iconTone: string;
  pillTone: string;
};

/** One marketplace: KPI cards, what needs attention and the most urgent stock rows. */
const MarketplacePanel: React.FC<{ summary: ReconMarketplaceSummary; reference: ReconReference }> = ({ summary: s, reference }) => {
  const { can } = useAuth();
  const name = marketplaceName(s.marketplaceId);
  const fresh = freshnessText(s);

  const panel = (children: React.ReactNode) => (
    <section aria-label={name} id={`mp-panel-${s.marketplaceId}`} className="space-y-5">{children}</section>
  );

  if (!s.hasData) {
    return panel(
      <div className="bg-white border border-gray-200 rounded-2xl shadow-xs p-6 flex items-center gap-4">
        <span className="w-12 h-12 rounded-full bg-gray-100 flex items-center justify-center text-gray-400 shrink-0"><Slash className="w-5 h-5" aria-hidden /></span>
        <div className="flex-1">
          <div className="text-base font-semibold text-gray-800">No data</div>
          <div className="text-sm text-gray-500">Upload a {name} file to compare</div>
          <HowItWorksLink />
        </div>
      </div>,
    );
  }

  const totalProducts = s.listed + s.notListed;
  const upToDate = Math.max(0, s.listed - s.total);
  const missingTo = realCatalogueEnabled() && can('products.view') ? notListedLink(s.marketplaceId) : undefined;
  const issues: Issue[] = [
    {
      kind: 'stock', title: 'Stock mismatches', value: s.stock, action: 'Review stock issues', to: reportLink('stock', s.marketplaceId, reference),
      text: `${name} shows a different availability than your inventory.`,
      Icon: Box, iconTone: 'bg-rose-50 text-rose-600', pillTone: 'bg-rose-50 text-rose-700',
    },
    {
      kind: 'price', title: 'Price mismatches', value: s.price, action: 'Review price issues', to: reportLink('price', s.marketplaceId, reference),
      text: `Products have different prices between your catalogue and ${name}.`,
      Icon: Tag, iconTone: 'bg-amber-50 text-amber-600', pillTone: 'bg-amber-50 text-amber-700',
    },
    {
      kind: 'missing', title: 'Missing products', value: s.notListed, action: 'Review missing products', to: missingTo,
      text: `Products in your catalogue that are not listed on ${name}.`,
      Icon: CircleMinus, iconTone: 'bg-indigo-50 text-indigo-600', pillTone: 'bg-indigo-50 text-indigo-700',
    },
  ];
  // The biggest issue that can be opened from here.

  return panel(
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs">
        <p data-testid="freshness" data-stale={s.stale} className={`inline-flex items-center gap-1.5 ${s.stale ? 'text-amber-800 font-semibold' : 'text-gray-500'}`}>
          {s.stale ? <AlertTriangle className="w-3.5 h-3.5 text-amber-600" aria-hidden /> : <Clock className="w-3.5 h-3.5" aria-hidden />}
          {fresh ?? `${name} upload time unknown`}
          {s.stale && <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[0.625rem]">Out of date</span>}
        </p>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-gray-500">
          {s.lastUploadAt && <span className="whitespace-nowrap">Uploaded {qatarDateTime(s.lastUploadAt)}</span>}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <Kpi label="Total products" value={totalProducts} testId="kpi-total-products" Icon={Package} iconTone="bg-[#E3FAF3] text-[#027864]" />
        <Kpi label="Products needing attention" value={s.total} testId="kpi-attention" Icon={TriangleAlert} iconTone="bg-orange-50 text-orange-500" valueTone={s.total > 0 ? 'text-orange-600' : undefined} />
        <Kpi label="Missing from marketplace" value={s.notListed} testId="kpi-missing" Icon={CircleAlert} iconTone="bg-indigo-50 text-indigo-600" />
        <Kpi label="Up to date" value={upToDate} testId="kpi-up-to-date" Icon={CircleCheck} iconTone="bg-[#E3FAF3] text-[#027864]" valueTone="text-[#0B6B5C]" />
      </div>

      <div className="bg-white border border-gray-200 rounded-2xl shadow-xs px-5 py-4">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-gray-100">
          <h2 className="pl-3 border-l-4 border-[#0B6B5C] text-lg font-bold text-gray-900">What needs your attention?</h2>
          <Link to={reportLink('stock', s.marketplaceId, reference)} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#027864] hover:underline whitespace-nowrap">
            View all issues <ArrowRight className="w-4 h-4" aria-hidden />
          </Link>
        </div>
        <ul className="divide-y divide-gray-100">
          {issues.map(i => (
            <li key={i.kind} data-testid={`issue-${i.kind}`} className="py-3 flex flex-col md:flex-row md:items-center gap-3">
              <div className="flex items-center gap-4 flex-1 min-w-0">
                <span className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${i.iconTone}`}><i.Icon className="w-5 h-5" aria-hidden /></span>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-gray-900">{i.title}</h3>
                  <p className="text-xs text-gray-500">{i.text}</p>
                </div>
              </div>
              <div className="flex items-center gap-4 md:justify-end">
                <span data-testid={`count-${i.kind}`} className={`inline-flex items-center justify-center h-8 min-w-[7.5rem] px-3 rounded-full text-xs font-bold ${i.value > 0 ? i.pillTone : 'bg-[#E3FAF3] text-[#027864]'}`}>
                  {i.value > 0 ? products(i.value) : 'All good'}
                </span>
                {i.to && i.value > 0 ? (
                  <Link
                    to={i.to}
                    aria-label={`${i.action}: ${products(i.value)}`}
                    className="inline-flex items-center justify-center gap-2 h-9 min-w-[12rem] px-4 rounded-lg bg-[#0B5B50] hover:bg-[#08473F] text-xs font-semibold text-white whitespace-nowrap"
                  >
                    {i.action} <ArrowRight className="w-4 h-4" aria-hidden />
                  </Link>
                ) : <span className="hidden md:block min-w-[12rem]" aria-hidden />}
              </div>
            </li>
          ))}
        </ul>
      </div>

      <NeedsAttention summary={s} reference={reference} />
    </>,
  );
};

const Kpi: React.FC<{ label: string; value: number; testId: string; Icon: React.ElementType; iconTone: string; valueTone?: string }> = ({ label, value, testId, Icon, iconTone, valueTone }) => (
  <div className="bg-white border border-gray-200 rounded-2xl shadow-xs p-4 flex items-center gap-3">
    <span className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 ${iconTone}`}><Icon className="w-5 h-5" aria-hidden /></span>
    <div className="min-w-0">
      <div className="text-xs font-semibold text-gray-600">{label}</div>
      <div data-testid={testId} className={`mt-0.5 text-2xl leading-tight font-bold tracking-tight ${valueTone ?? 'text-gray-900'}`}>{count(value)}</div>
    </div>
  </div>
);

/** The Catalogue with one marketplace's columns, showing only the products not listed on it. */
export const notListedLink = (marketplaceId: string) =>
  `${pathFor('catalogue')}?${new URLSearchParams({ marketplace: marketplaceId, notListed: '1' })}`;

/** The most urgent stock rows, in the server's order (available but out of stock first, then lost sales). */
const NeedsAttention: React.FC<{ summary: ReconMarketplaceSummary; reference: ReconReference }> = ({ summary: s, reference }) => {
  const { can } = useAuth();
  const rows = useReconRows({ marketplaceId: s.marketplaceId, type: 'stock', reference }, { enabled: s.stock > 0, limit: ATTENTION_ROWS });
  const items = rows.data?.pages[0]?.items ?? [];
  const name = marketplaceName(s.marketplaceId);
  // Quick edit loads the product and its stock, so it needs products.view.
  const editable = can('products.view');
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <div aria-label={`Needs attention on ${name}`} role="region" className="bg-white border border-gray-200 rounded-2xl shadow-xs px-5 py-4">
      <h2 className="text-sm font-bold text-gray-900">Most urgent stock issues</h2>
      {s.stock > 0 && <p data-testid="file-note" className="mt-0.5 text-xs text-gray-500">{fileNote(s)}</p>}
      {s.stock === 0 ? (
        <p className="mt-2 text-xs text-gray-500">No stock issues on {name}.</p>
      ) : rows.isPending ? (
        <LoadingState label={`Loading ${name} stock issues…`} rows={2} />
      ) : rows.isError ? (
        <div role="alert" className="mt-2 text-xs text-red-700 flex items-center gap-2">
          We could not load the stock issues. <button onClick={() => void rows.refetch()} className="font-semibold underline">Try again</button>
        </div>
      ) : (
        <ul className="mt-2 divide-y divide-gray-100">
          {items.map(r => {
            const meta = r.stockIssue ? STOCK_ISSUE_META[r.stockIssue] : undefined;
            return (
              <li
                key={r.productId} data-testid="attention-row" data-issue={r.stockIssue ?? ''}
                onClick={editable ? e => { if (rowClickOpens(e)) setEditing(r.productId); } : undefined}
                className={`py-2.5 flex flex-col sm:flex-row sm:items-start lg:flex-col 2xl:flex-row gap-1.5 sm:gap-3 text-sm ${editable ? 'cursor-pointer hover:bg-gray-50' : ''}`}
              >
                {meta && (
                  <span className={`self-start inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[0.6875rem] font-semibold whitespace-nowrap ${meta.tone}`}>
                    <meta.Icon className="w-3 h-3" aria-hidden /> {meta.label}
                  </span>
                )}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="truncate">
                    {can('products.view')
                      ? <Link to={pathFor('product-detail', r.productId)} className="font-semibold text-gray-900 hover:text-[#027864] hover:underline">{r.nameEn}</Link>
                      : <span className="font-semibold text-gray-900">{r.nameEn}</span>}
                    <span className="ml-2 font-mono text-xs text-gray-500">{r.barcode}</span>
                  </div>
                  <RowValues row={r} kind="stock" reference={reference} />
                </div>
                <span className="self-start flex flex-wrap items-center gap-2">
                  {can('files.view') && can('files.preview') && can('files.generate') && r.stockIssue && (
                    <Link to={stockFileLink(s.marketplaceId, reference)} className="text-xs font-semibold text-[#027864] hover:underline">
                      Prepare {r.stockIssue === 'available_but_out_of_stock' ? 'Unavailable' : 'Available'} update
                    </Link>
                  )}
                  {editable && <QuickEditButton row={r} onOpen={setEditing} />}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {s.stock > 0 && (
        <Link to={reportLink('stock', s.marketplaceId, reference)} className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-[#027864] hover:underline">
          See all {s.stock} stock {s.stock === 1 ? 'issue' : 'issues'} <ChevronRight className="w-3.5 h-3.5" aria-hidden />
        </Link>
      )}
      {editing && (
        <QuickEditDrawer
          list={{ kind: 'stock', rows: items, summary: s, reference, more: s.stock > items.length }}
          productId={editing} onNavigate={setEditing} onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
};
