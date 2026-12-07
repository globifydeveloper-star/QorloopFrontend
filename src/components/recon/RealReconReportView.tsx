import React, { useEffect, useRef, useState } from 'react';
import { UploadFileButton } from '../common/UploadFileButton';
import { Link, useSearchParams } from 'react-router-dom';
import { QuickEditButton, QuickEditDrawer, rowClickOpens } from './QuickEditDrawer';
import { Download, Loader2, Slash } from 'lucide-react';
import { reconApi } from '../../api/recon';
import { ApiError } from '../../api/client';
import { friendlyError } from '../../api/errors';
import { saveBlob } from '../uploads/shared';
import { collectReportRows, reportWorkbook } from './reportExport';
import { useAuth } from '../../auth/AuthContext';
import {
  RECON_REFERENCES, RECON_STATUSES,
  type ReconMarketplaceSummary, type ReconReference, type ReconRow, type ReconStatus,
} from '../../api/recon';
import { pathFor } from '../../routes/paths';
import { CompareAgainstToggle } from '../common/CompareAgainstToggle';
import { AdvancedDisclosure, useAdvanced } from '../common/AdvancedDisclosure';
import { CatalogueStockCell } from '../stock/StockCell';
import { EmptyState, ErrorState, LoadingState } from '../common/States';
import {
  MarketplaceAvailability, NOT_IN_FILE, NoReconAccess, OwnAvailability, PRICE_SOURCE_LABELS, RECON_STATUS_META,
  RecomputeBanner, ReconStatusPill, StockIssuePill, fileNote, freshnessText, marketplaceName, money2, ownSide, priceDifference,
  qatarDateTime, useRecomputeState, useReconRows, useReconSummary,
} from './shared';

export type ReportKind = 'stock' | 'price';

const COPY: Record<ReportKind, { title: string; issues: (n: number) => string }> = {
  stock: {
    title: 'Stock report',
    issues: n => `${n} stock ${n === 1 ? 'issue' : 'issues'}`,
  },
  price: {
    title: 'Price report',
    issues: n => `${n} price ${n === 1 ? 'mismatch' : 'mismatches'}`,
  },
};

const isReference = (v: string | null): v is ReconReference => RECON_REFERENCES.includes(v as ReconReference);
const isStatus = (v: string | null): v is ReconStatus => RECON_STATUSES.includes(v as ReconStatus);

/**
 * RPT-001 (stock) and RPT-002 (price) on GET /api/recon/rows. Filters, the marketplace and the compare-against choice
 * live in the URL and go to the server; counts are the same stored summary the dashboard shows. Read-only.
 */
export const RealReconReportView: React.FC<{ kind: ReportKind }> = ({ kind }) => {
  const { can } = useAuth();
  return can('recon.view') ? <Report kind={kind} /> : <NoReconAccess />;
};

const Report: React.FC<{ kind: ReportKind }> = ({ kind }) => {
  const [params, setParams] = useSearchParams();
  const refParam = params.get('reference');
  const statusParam = params.get('status');
  // Without Advanced (?advanced=1, or a link naming reference=erp) the report compares with Catalogue pricing.
  const [advanced] = useAdvanced();
  const requested: ReconReference | undefined = !advanced ? 'marketplace' : isReference(refParam) ? refParam : undefined;
  const status = isStatus(statusParam) ? statusParam : undefined;

  const summary = useReconSummary(requested);
  const recomputeState = useRecomputeState();
  const marketplaces = summary.data?.marketplaces ?? [];
  const reference = requested ?? summary.data?.reference;
  const selected: ReconMarketplaceSummary | undefined =
    marketplaces.find(m => m.marketplaceId === params.get('marketplace')) ?? marketplaces[0];

  const set = (key: string, value: string | undefined) => setParams(p => {
    const next = new URLSearchParams(p);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });

  const copy = COPY[kind];
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">{copy.title}</h1>
        <AdvancedDisclosure id="report-advanced">
          <CompareAgainstToggle value={reference} onChange={r => setParams(p => { const q = new URLSearchParams(p); q.set('reference', r); q.set('advanced', '1'); return q; }, { replace: true })} disabled={!reference} />
        </AdvancedDisclosure>
      </div>

      <RecomputeBanner state={recomputeState} />

      <div className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden">
        {summary.isPending ? (
          <LoadingState label="Loading the comparison…" rows={6} />
        ) : summary.isError && !summary.data ? (
          <ErrorState error={summary.error} title="We could not load the comparison" onRetry={() => void summary.refetch()} />
        ) : !selected || !reference ? (
          <EmptyState title="No comparison yet" hint="Enable a marketplace and upload your ERP file; its report then appears here." />
        ) : (
          <>
            <div role="tablist" aria-label="Marketplace" className="flex flex-wrap gap-1 px-4 pt-3 border-b border-gray-100">
              {marketplaces.map(m => (
                <button
                  key={m.marketplaceId}
                  role="tab"
                  aria-selected={m.marketplaceId === selected.marketplaceId}
                  onClick={() => set('marketplace', m.marketplaceId)}
                  className={`px-3 py-2 text-xs font-semibold border-b-2 -mb-px ${m.marketplaceId === selected.marketplaceId ? 'border-[#027864] text-[#027864]' : 'border-transparent text-gray-500 hover:text-gray-800'}`}
                >
                  {marketplaceName(m.marketplaceId)} ({m.hasData ? (kind === 'stock' ? m.stock : m.price) : 'No data'})
                </button>
              ))}
            </div>

            {!selected.hasData ? (
              <div className="flex flex-col items-center justify-center gap-2 py-14 text-center">
                <Slash className="w-6 h-6 text-gray-300" aria-hidden />
                <div className="text-sm font-semibold text-gray-800">No data</div>
                <div className="text-xs text-gray-500">Upload a {marketplaceName(selected.marketplaceId)} file to compare</div>
                <UploadFileButton source={selected.marketplaceId} label={`Upload ${marketplaceName(selected.marketplaceId)} file`} variant="primary" className="mt-1" />
              </div>
            ) : (
              <ReportBody
                kind={kind} summary={selected} reference={reference} status={status}
                onStatus={v => set('status', v)}
                stale={summary.isPlaceholderData}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
};

const ReportBody: React.FC<{
  kind: ReportKind; summary: ReconMarketplaceSummary; reference: ReconReference; status?: ReconStatus;
  onStatus: (v: string | undefined) => void; stale: boolean;
}> = ({ kind, summary: s, reference, status, onStatus, stale }) => {
  const { can } = useAuth();
  const rows = useReconRows({ marketplaceId: s.marketplaceId, type: kind, status, reference });
  const items = rows.data?.pages.flatMap(p => p.items) ?? [];
  const name = marketplaceName(s.marketplaceId);
  const count = kind === 'stock' ? s.stock : s.price;
  const linkable = can('products.view');
  // A row click (or its Edit button) opens the quick edit drawer; the product name still opens the full page.
  const [editing, setEditing] = useState<string | null>(null);
  const open = (e: React.MouseEvent, r: ReconRow) => { if (linkable && rowClickOpens(e)) setEditing(r.productId); };

  return (
    <>
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 p-4 border-b border-gray-100">
        <div className="text-xs text-gray-600" data-testid="report-counts">
          <span className="font-semibold text-gray-900">{COPY[kind].issues(count)}</span> on {name}
          <span className="text-gray-400"> · </span>{s.total} total ({s.stock} stock, {s.price} price)
          <span className="text-gray-400"> · </span>
          <span className={s.stale ? 'text-amber-800 font-semibold' : ''}>{freshnessText(s) ?? 'Upload time unknown'}{s.stale ? ' (out of date)' : ''}</span>
          <p data-testid="file-note" className="mt-0.5 text-[0.6875rem] text-gray-500">{fileNote(s)}</p>
        </div>
        <div className="flex items-start gap-2">
          <label className="flex items-center gap-2 text-xs text-gray-600">
            Status
            <select value={status ?? ''} onChange={e => onStatus(e.target.value || undefined)} className="h-9 px-2 text-xs border border-gray-300 rounded-lg bg-white">
              <option value="">All statuses</option>
              {RECON_STATUSES.map(st => <option key={st} value={st}>{RECON_STATUS_META[st].label}</option>)}
            </select>
          </label>
          <ReportDownloadButton kind={kind} marketplaceId={s.marketplaceId} status={status} reference={reference} disabled={rows.isPending || items.length === 0} />
        </div>
      </div>

      {rows.isPending ? (
        <LoadingState label="Loading rows…" rows={8} />
      ) : rows.isError && !rows.data ? (
        <ErrorState error={rows.error} title="We could not load this report" onRetry={() => void rows.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={status ? `No rows with status "${RECON_STATUS_META[status].label}"` : kind === 'stock' ? `No stock issues on ${name}` : `No price mismatches on ${name}`}
          hint={status ? 'Choose another status or All statuses.' : undefined}
        />
      ) : (
        <div className="overflow-x-auto" aria-busy={rows.isFetching}>
          <table className={`w-full text-left text-xs ${rows.isPlaceholderData || stale ? 'opacity-60' : ''}`}>
            <thead className="bg-[#F2F7F6] text-gray-500 uppercase font-semibold text-[0.625rem] tracking-wider border-b border-gray-100">
              {kind === 'stock' ? (
                <tr>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3">Issue</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">ERP stock</th>
                  <th className="px-4 py-3 text-right">Catalogue stock</th>
                  <th className="px-4 py-3">{reference === 'erp' ? 'ERP' : 'Catalogue'}</th>
                  <th className="px-4 py-3">Marketplace</th>
                  <th className="px-4 py-3">Last updated</th>
                  {linkable && <th className="px-4 py-3"><span className="sr-only">Edit</span></th>}
                </tr>
              ) : (
                <tr>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Expected price (QAR) <span className="block font-normal normal-case tracking-normal">{reference === 'erp' ? 'from the ERP price' : 'from your pricing'}</span></th>
                  <th className="px-4 py-3 text-right">Price on {name} (QAR)</th>
                  <th className="px-4 py-3 text-right">Difference (QAR)</th>
                  <th className="px-4 py-3">Price rule</th>
                  <th className="px-4 py-3">Last updated</th>
                  {linkable && <th className="px-4 py-3"><span className="sr-only">Edit</span></th>}
                </tr>
              )}
            </thead>
            <tbody className="divide-y divide-gray-100 text-gray-700">
              {items.map(r => (
                <tr key={r.productId} onClick={e => open(e, r)} className={linkable ? 'hover:bg-gray-50 cursor-pointer' : ''}>
                  <td className="px-4 py-3 min-w-[13.75rem]">
                    {linkable
                      ? <Link to={pathFor('product-detail', r.productId)} onClick={e => e.stopPropagation()} className="font-semibold text-gray-900 hover:text-[#027864] hover:underline">{r.nameEn}</Link>
                      : <span className="font-semibold text-gray-900">{r.nameEn}</span>}
                    <div className="font-mono text-[0.6875rem] text-gray-500">{r.barcode}{r.sku ? ` · ${r.sku}` : ''}</div>
                  </td>
                  {kind === 'stock' ? (
                    <>
                      <td className="px-4 py-3"><StockIssuePill issue={r.stockIssue} /></td>
                      <td className="px-4 py-3"><ReconStatusPill status={r.status} /></td>
                      <td className="px-4 py-3 text-right font-mono">{r.erpStock}</td>
                      <td className="px-4 py-3 text-right whitespace-nowrap"><CatalogueStockCell catalogueStock={r.catalogueStock} source={r.catalogueStockSource} conflict={r.stockConflict} /></td>
                      {/* The availability the issue was judged on: by the catalogue stock (marketplace reference) or the ERP stock. */}
                      <td className="px-4 py-3 min-w-[8.75rem]" data-testid="reference-available">
                        <OwnAvailability {...ownSide(r, reference)} />
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap" data-testid="marketplace-available"><MarketplaceAvailability value={r.actualAvailable} /></td>
                    </>
                  ) : (
                    <>
                      <td className="px-4 py-3"><ReconStatusPill status={r.status} /></td>
                      <td className="px-4 py-3 text-right font-mono" data-testid="expected">{money2(r.expectedPrice)}</td>
                      <td className="px-4 py-3 text-right font-mono" data-testid="actual">{r.actualPrice === null ? NOT_IN_FILE : money2(r.actualPrice)}</td>
                      <td className="px-4 py-3 text-right font-mono" data-testid="difference">{priceDifference(r.actualPrice, r.expectedPrice)}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {reference === 'erp' ? 'ERP price' : r.marketplacePriceSource ? PRICE_SOURCE_LABELS[r.marketplacePriceSource] : '—'}
                      </td>
                    </>
                  )}
                  <td className="px-4 py-3 whitespace-nowrap" data-testid="updated">{qatarDateTime(r.lastUpdated)}</td>
                  {linkable && <td className="px-4 py-3 text-right"><QuickEditButton row={r} onOpen={setEditing} /></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rows.isFetchNextPageError && (
        <div role="alert" className="px-4 py-3 text-xs text-red-700 border-t border-gray-100 flex items-center gap-3">
          We could not load more rows.
          <button onClick={() => void rows.fetchNextPage()} className="font-semibold underline">Try again</button>
        </div>
      )}
      {rows.hasNextPage && !rows.isFetchNextPageError && (
        <div className="p-4 border-t border-gray-100 text-center">
          <button
            onClick={() => void rows.fetchNextPage()}
            disabled={rows.isFetchingNextPage}
            className="h-9 px-4 rounded-lg text-xs font-semibold border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50"
          >
            {rows.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
      {editing && (
        <QuickEditDrawer
          list={{ kind, rows: items, summary: s, reference, more: Boolean(rows.hasNextPage) }}
          productId={editing} onNavigate={setEditing} onClose={() => setEditing(null)}
        />
      )}
    </>
  );
};

/**
 * Downloads what the report shows, as Excel: every row for this marketplace, report (stock or price), status and
 * comparison, including rows not loaded on screen yet.
 */
const ReportDownloadButton: React.FC<{
  kind: ReportKind; marketplaceId: ReconMarketplaceSummary['marketplaceId']; status?: ReconStatus; reference: ReconReference; disabled?: boolean;
}> = ({ kind, marketplaceId, status, reference, disabled }) => {
  const controller = useRef<AbortController | null>(null);
  const [loaded, setLoaded] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const name = marketplaceName(marketplaceId);
  const what = kind === 'stock' ? 'stock issues' : 'price issues';
  const run = async () => {
    if (controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setLoaded(0); setError(null);
    try {
      const rows = await collectReportRows(reconApi.rows, { marketplaceId, type: kind, status, reference }, current.signal, setLoaded);
      const bytes = await reportWorkbook(kind, rows, reference, name);
      current.signal.throwIfAborted();
      const file = `qorloop-${kind}-issues-${marketplaceId}${status ? `-${status}` : ''}-${new Date().toISOString().slice(0, 10)}.xlsx`;
      saveBlob(new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), file);
    } catch (cause) {
      if (!current.signal.aborted) setError(cause instanceof ApiError ? friendlyError(cause).message : cause instanceof Error ? cause.message : 'Could not download the report. Please try again.');
    } finally {
      if (controller.current === current) controller.current = null;
      if (!current.signal.aborted) setLoaded(null);
    }
  };
  const label = `Download ${what} on ${name}${status ? ` (${RECON_STATUS_META[status].label})` : ''} as Excel`;
  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button" onClick={() => void run()} disabled={disabled || loaded !== null} aria-busy={loaded !== null}
        aria-label={label} title={label}
        className="inline-flex items-center justify-center gap-1.5 h-9 min-w-9 px-2.5 rounded-lg border border-[#027864]/40 bg-white text-xs font-semibold text-[#027864] hover:bg-[#E3FAF3] disabled:opacity-50"
      >
        {loaded === null ? <Download className="w-4 h-4" aria-hidden /> : <><Loader2 className="w-4 h-4 animate-spin" aria-hidden />{loaded.toLocaleString('en-US')}</>}
      </button>
      {error && <p role="alert" className="max-w-56 text-right text-[0.6875rem] text-red-700">{error}</p>}
    </div>
  );
};
