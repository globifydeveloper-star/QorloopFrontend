import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, CheckCircle2 } from 'lucide-react';
import { BLOCK_PERMISSION, BlockDialog, productsText, type BlockTarget } from '../catalogue/blocking';
import { useAuth } from '../../auth/AuthContext';
import { useApp } from '../../context/AppContext';
import { ErrorState } from '../common/States';
import { invalidateOnboarding } from '../onboarding/shared';
import { qatarDateTime } from '../../lib/format';
import { ERRORS_XLSX_LIMIT, uploadsApi } from '../../api/uploads';
import { productsApi } from '../../api/products';
import { ERP_REVIEW_TABS, REVIEW_TABS, UPLOAD_ERRORS_PAGE_SIZE } from '../../api/types';
import type { ChangeType, ChangeValue, ReviewRow, ReviewTab, UploadDetail, UploadSummary, UploadRowError, ValueChange } from '../../api/types';
import {
  ConfirmDialog, DISCARDABLE, FailureNotice, SOURCE_LABELS, StatusBadge, StatusProgress, UPLOADS_LIST_KEY, cell, errorText,
  formatBytes, uploadKey, useUploadStatus,
} from './shared';
import { DownloadErrorsButton } from './DownloadErrors';
import { UploadChanges } from '../stock/UploadChanges';
import { recomputeAfterUpload } from '../recon/shared';

const TAB_LABELS: Record<ReviewTab, string> = {
  price: 'Price changes',
  stock: 'Stock changes',
  availability: 'Availability changes',
  new: 'New products',
  unmatched: 'Unmatched rows',
  negative: 'Negative inventory',
  cost: 'Cost changes',
  all: 'All rows',
};

const CHANGE_LABELS: Record<ChangeType, string> = {
  new: 'New product',
  price: 'Price',
  stock: 'Stock',
  price_stock: 'Price and stock',
  availability: 'Availability',
  price_availability: 'Price and availability',
  none: 'No change',
  unmatched: 'Unmatched',
};

/**
 * The counts at the top of every upload's review (ERP and marketplace files alike), always all six, in this order.
 * A count the server did not send (an older upload, no cost column mapped) reads 0.
 */
const SUMMARY_COUNTS: { key: keyof UploadSummary; label: string; opens: ReviewTab | 'errors'; tone?: (n: number) => string | undefined }[] = [
  { key: 'rowsRead', label: 'Rows read', opens: 'all' },
  { key: 'newProducts', label: 'New products', opens: 'new', tone: () => 'text-blue-600' },
  { key: 'negativeStockClamped', label: 'Negative inventory', opens: 'negative', tone: n => (n > 0 ? 'text-amber-600' : undefined) },
  { key: 'stockChanges', label: 'Stock changes', opens: 'stock', tone: () => 'text-blue-600' },
  { key: 'costChanges', label: 'Cost changes', opens: 'cost', tone: () => 'text-blue-600' },
  { key: 'rowsWithErrors', label: 'Rows with errors', opens: 'errors', tone: n => (n > 0 ? 'text-red-600' : undefined) },
];

/** Scrolls a section into view (jsdom has no scrollIntoView). */
const reveal = (el: HTMLElement | null) => el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });

/** Counts the apply confirmation lists: what is about to change in the catalogue. */
const APPLY_COUNTS: { key: keyof UploadSummary; label: string }[] = [
  { key: 'newProducts', label: 'New products' },
  { key: 'priceChanges', label: 'Price changes' },
  { key: 'stockChanges', label: 'Stock changes' },
  { key: 'nameChanges', label: 'Name changes' },
  { key: 'costChanges', label: 'Cost changes' },
  { key: 'stockConflicts', label: 'Stock conflicts (your value stays in effect)' },
  { key: 'missingFromFile', label: 'Missing from file' },
];

/**
 * A count tile is shown when the server sent the count (the ADR 017 counts are missing on older uploads and on
 * marketplace files), missing-from-file only for a full list, and the predicted conflicts only before the apply (after
 * it, the Changes section lists the conflicts that really happened).
 */
function showsTile(s: UploadSummary, key: keyof UploadSummary, status: UploadDetail['status']): boolean {
  if (typeof s[key] !== 'number') return false;
  if (key === 'missingFromFile') return s.contains === 'full';
  if (key === 'stockConflicts') return status !== 'applied';
  return true;
}

const PAGE_SIZE = 50;

/**
 * Upload detail page: live status while processing, the review tabs once the backend reaches needs_review, and the
 * row errors. "Confirm and apply" POSTs /apply, polls while `applying`, and returns to the Dashboard once `applied`;
 * an applied upload is a read-only summary (its errors file stays downloadable from the "Rows with errors" tile).
 */
export const RealUploadReviewView: React.FC = () => {
  const [params] = useSearchParams();
  const id = params.get('upload');
  const status = useUploadStatus(id);

  if (!id) return <Shell><p className="text-sm text-gray-500">No upload selected. Open one from <Link to="/uploads" className="text-[#027864] hover:underline">Uploads</Link>.</p></Shell>;
  if (status.isPending) return <Shell><p className="text-sm text-gray-500">Loading…</p></Shell>;
  if (status.isError) return <Shell><ErrorState error={status.error} onRetry={() => void status.refetch()} /></Shell>;
  return <Detail upload={status.data} />;
};

const Detail: React.FC<{ upload: UploadDetail }> = ({ upload }) => {
  const { can } = useAuth();
  const { showToast } = useApp();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [confirmingApply, setConfirmingApply] = useState(false);
  // Set synchronously while the POST is in flight, so a double click cannot send a second one (the mutation's
  // isPending only shows up after a render).
  const applyInFlight = useRef(false);
  // This page sent the apply, so reaching `applied` returns to the Dashboard (opening an applied upload does not).
  const appliedHere = useRef(false);
  const apply = useMutation({
    mutationFn: () => uploadsApi.apply(upload.id),
    onSuccess: rec => {
      setConfirmingApply(false);
      qc.setQueryData<UploadDetail>(uploadKey(upload.id), old => ({ ...old, ...rec }));
      // Refetch so polling picks up from the new status.
      void qc.invalidateQueries({ queryKey: uploadKey(upload.id) });
      void qc.invalidateQueries({ queryKey: UPLOADS_LIST_KEY });
    },
    onSettled: () => { applyInFlight.current = false; },
  });
  const startApply = () => {
    if (applyInFlight.current) return;
    applyInFlight.current = true;
    appliedHere.current = true;
    apply.mutate();
  };
  const openApply = () => { apply.reset(); setConfirmingApply(true); };

  useEffect(() => {
    if (upload.status === 'applied') {
      invalidateOnboarding(qc);
      void qc.invalidateQueries({ queryKey: ['products', 'marketplace-listings'] });
    }
    if (upload.status !== 'applied' || !appliedHere.current) return;
    appliedHere.current = false;
    // The catalogue changed, so compare it with the marketplaces again straight away.
    const comparing = can('pricing.edit');
    showToast(`Changes from ${upload.fileName} were applied to the catalogue.${comparing ? ' Running the comparison…' : ''}`);
    if (comparing) {
      void recomputeAfterUpload(qc).then(ok => {
        if (!ok) showToast('The changes were applied, but the comparison could not start. Use Run comparison on the Dashboard.', 'error');
      });
    }
    navigate('/');
    // Only a status change matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [upload.status]);

  const discard = useMutation({
    mutationFn: () => uploadsApi.discard(upload.id),
    onSuccess: async () => {
      setConfirming(false);
      await qc.invalidateQueries({ queryKey: uploadKey(upload.id) });
      void qc.invalidateQueries({ queryKey: UPLOADS_LIST_KEY });
    },
  });
  const canDiscard = can('uploads.discard') && DISCARDABLE.has(upload.status) && !apply.isPending;
  const canApply = can('uploads.apply') && upload.status === 'needs_review';
  const rolledBack = upload.status === 'needs_review' && Boolean(upload.errorMessage);
  const summary = upload.summary;
  // An applied upload has no Row errors panel, so its errors file is offered on the "Rows with errors" tile. The
  // backend keeps the stored errors after apply (only discard deletes them).
  const tileDownload = upload.status === 'applied' && can('uploads.view');
  // Clicking a summary tile opens its rows: a review tab (while the upload waits for review) or the Row errors list.
  const tabs = upload.source === 'erp' ? ERP_REVIEW_TABS : REVIEW_TABS;
  const [tab, setTab] = useState<ReviewTab>('price');
  const tabsRef = useRef<HTMLDivElement>(null);
  const errorsRef = useRef<HTMLDivElement>(null);
  const showsReview = upload.status === 'needs_review';
  const showsErrors = showsReview || upload.status === 'rejected' || upload.status === 'failed';
  const opensTile = (opens: ReviewTab | 'errors') => (opens === 'errors' ? showsErrors : showsReview && tabs.includes(opens));
  const openTile = (opens: ReviewTab | 'errors') => {
    if (opens === 'errors') { reveal(errorsRef.current); return; }
    setTab(opens);
    reveal(tabsRef.current);
  };

  return (
    <Shell crumb={upload.fileName}>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">{upload.fileName}</h1>
        <StatusBadge status={upload.status} />
      </div>
      <p className="text-xs text-gray-500 -mt-4">
        {SOURCE_LABELS[upload.source] ?? upload.source} &nbsp;•&nbsp; {upload.contains === 'full' ? 'Full list' : 'Partial update'} &nbsp;•&nbsp; {formatBytes(upload.size)}
      </p>

      {(upload.status === 'uploading' || upload.status === 'processing') && (
        <div className="bg-white border border-gray-200 rounded-xl p-4"><StatusProgress upload={upload} /></div>
      )}

      {upload.status === 'needs_mapping' && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-sm text-amber-900 flex items-center justify-between gap-3">
          <span>Qorloop does not recognise this file layout yet. Its columns need to be mapped.</span>
          {can('uploads.map') && (
            <Link to={`/uploads/mapping?upload=${encodeURIComponent(upload.id)}`} className="px-3 py-1.5 bg-amber-600 text-white text-xs font-semibold rounded-lg shrink-0">Map columns</Link>
          )}
        </div>
      )}

      <FailureNotice upload={upload} />

      {upload.status === 'discarded' && <p className="text-sm text-gray-600">This upload was discarded. Nothing from it was applied.</p>}

      {upload.status === 'applying' && (
        <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-2">
          <StatusProgress upload={upload} />
          <p className="text-xs text-gray-600">Applying the changes to the catalogue. You can leave this page; the upload keeps going.</p>
        </div>
      )}

      {upload.status === 'applied' && (
        <p className="p-4 bg-[#E3FAF3] border border-[#027864]/20 rounded-xl text-sm text-[#02604F] flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            These changes were applied to the catalogue{upload.appliedAt ? ` on ${qatarDateTime(upload.appliedAt)} (Qatar time)` : ''}.
            This upload is now read-only.
          </span>
        </p>
      )}

      {rolledBack && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-900 flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="font-semibold">The changes could not be applied</p>
            <p>{upload.errorMessage}</p>
            <p className="text-xs text-red-800">Everything from this attempt was rolled back, so the catalogue has not changed.</p>
          </div>
          {canApply && (
            <button type="button" onClick={openApply} className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded-lg shrink-0">
              Retry
            </button>
          )}
        </div>
      )}

      {summary && (
        <div className="space-y-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-gray-900">Summary</h2>
          {summary.firstImport && (
            <p className="text-xs text-blue-800 bg-blue-50 border border-blue-100 rounded-lg p-2">This is the first file from this source.</p>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {SUMMARY_COUNTS.map(c => {
              const n = (summary[c.key] as number | undefined) ?? 0;
              const body = (
                <>
                  <div className="text-sm text-gray-500">{c.label}</div>
                  <div className={`text-2xl font-bold mt-1 ${c.tone?.(n) ?? 'text-gray-900'}`}>{n.toLocaleString()}</div>
                </>
              );
              if (opensTile(c.opens)) {
                const active = showsReview && c.opens === tab;
                return (
                  <button key={c.key} type="button" data-testid={`tile-${c.key}`} aria-pressed={c.opens === 'errors' ? undefined : active}
                    title={c.opens === 'errors' ? 'Show the row errors' : `Show ${TAB_LABELS[c.opens].toLowerCase()}`}
                    onClick={() => openTile(c.opens)}
                    className={`text-left bg-white border rounded-xl p-4 transition-colors hover:border-[#027864] hover:bg-[#F8FBFA] ${active ? 'border-[#027864] ring-1 ring-[#027864]' : 'border-gray-200'}`}>
                    {body}
                  </button>
                );
              }
              return (
                <div key={c.key} data-testid={`tile-${c.key}`} className="bg-white border border-gray-200 rounded-xl p-4">
                  {body}
                  {c.key === 'rowsWithErrors' && tileDownload && n > 0 && (
                    <div className="mt-2">
                      <DownloadErrorsButton id={upload.id} capped={n > ERRORS_XLSX_LIMIT} align="start" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {upload.status === 'needs_review' && (summary.stockConflicts ?? 0) > 0 && (
            <p role="note" data-testid="predicted-conflicts" className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2">
              {summary.stockConflicts!.toLocaleString()} stock {summary.stockConflicts === 1 ? 'change' : 'changes'} in this file will meet a stock you edited.
              After you apply, your value stays in effect and each one waits on the Stock conflicts page for you to choose.
            </p>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        <div className="lg:col-span-2 space-y-6">
          {showsReview && (
            <div ref={tabsRef} className="scroll-mt-4">
              <ReviewTabs id={upload.id} tabs={tabs} tab={tab} onTab={setTab} costChanges={summary?.costChanges ?? 0} />
            </div>
          )}
          {upload.status === 'applied' && upload.source === 'erp' && <UploadChanges uploadId={upload.id} applied={summary?.applied} />}
          {showsErrors && <div ref={errorsRef} className="scroll-mt-4"><RowErrors upload={upload} /></div>}
        </div>

        <div className="space-y-2">
          {canApply && (
            <button
              type="button"
              onClick={openApply}
              disabled={apply.isPending}
              className="w-full py-2.5 text-xs font-bold text-white bg-[#027864] hover:bg-[#02604F] rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Confirm and apply
            </button>
          )}
          {canDiscard && (
            <button
              type="button"
              onClick={() => { discard.reset(); setConfirming(true); }}
              className="w-full py-2 text-xs font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
            >
              Discard upload
            </button>
          )}
          <button type="button" onClick={() => navigate('/uploads')} className="w-full py-2 text-xs font-medium text-gray-600 hover:underline">
            Back to uploads
          </button>
        </div>
      </div>

      {confirming && (
        <ConfirmDialog title="Discard this upload?" confirmLabel="Discard" busy={discard.isPending} onConfirm={() => discard.mutate()} onClose={() => setConfirming(false)}>
          <p><span className="font-medium text-gray-900">{upload.fileName}</span> will be marked as discarded. Nothing from it will be applied, and this cannot be undone.</p>
          {discard.isError && <p role="alert" className="mt-2 text-xs text-red-600">{errorText(discard.error)}</p>}
        </ConfirmDialog>
      )}

      {confirmingApply && (
        <ConfirmDialog title="Apply these changes?" confirmLabel="Apply changes" tone="primary" busy={apply.isPending} onConfirm={startApply} onClose={() => setConfirmingApply(false)}>
          <p>The following changes from <span className="font-medium text-gray-900">{upload.fileName}</span> will be written to the catalogue:</p>
          {summary && (
            <dl className="mt-3 divide-y divide-gray-100 border border-gray-200 rounded-lg">
              {APPLY_COUNTS.filter(c => showsTile(summary, c.key, upload.status)).map(c => (
                <div key={c.key} className="flex items-center justify-between px-3 py-2">
                  <dt>{c.label}</dt>
                  <dd className="font-semibold text-gray-900">{(summary[c.key] as number).toLocaleString()}</dd>
                </div>
              ))}
            </dl>
          )}
          <p className="mt-3 font-semibold text-gray-900">This cannot be undone.</p>
          {apply.isError && <p role="alert" className="mt-2 text-xs text-red-600">{errorText(apply.error)}</p>}
        </ConfirmDialog>
      )}
    </Shell>
  );
};

const ReviewTabs: React.FC<{ id: string; tabs: readonly ReviewTab[]; tab: ReviewTab; onTab: (t: ReviewTab) => void; costChanges: number }> = (
  { id, tabs, tab, onTab, costChanges },
) => {
  const [page, setPage] = useState(1);
  const [ticked, setTicked] = useState<Map<string, BlockTarget>>(() => new Map());
  // A new tab (from a click here or on a summary tile) starts at page 1 with nothing ticked.
  const [shownTab, setShownTab] = useState(tab);
  if (shownTab !== tab) { setShownTab(tab); setPage(1); setTicked(new Map()); }
  const q = useQuery({
    queryKey: ['uploads', 'review', id, tab, page],
    queryFn: () => uploadsApi.review(id, tab, page, PAGE_SIZE),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const data = q.data && q.data.tab === tab ? q.data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  // Block from the review: a row matched to a catalogue product can be ticked and blocked (the catalogue's block
  // dialog: reason, preview, confirm). New products and unmatched rows are not in the catalogue, so they have no tick.
  // Ticks are kept across pages of one tab and cleared when the tab changes.
  const { can } = useAuth();
  const canBlock = can(BLOCK_PERMISSION) && BLOCKABLE_TABS.has(tab);
  const [blocking, setBlocking] = useState(false);
  const toggle = (rows: ReviewRow[], on: boolean) => setTicked(prev => {
    const next = new Map(prev);
    for (const r of rows) if (r.matchProductId) { if (on) next.set(r.matchProductId, blockTarget(r)); else next.delete(r.matchProductId); }
    return next;
  });

  return (
    <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
      <div role="tablist" className="flex items-center border-b border-gray-200 px-4 overflow-x-auto">
        {tabs.map(t => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => onTab(t)}
            className={`py-3 px-3 text-xs font-semibold border-b-2 whitespace-nowrap ${tab === t ? 'border-[#027864] text-[#027864]' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
          >
            {TAB_LABELS[t]}{tab === t && data ? ` (${data.total})` : ''}
          </button>
        ))}
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !data ? (
        <p className="p-4 text-xs text-gray-500">Loading…</p>
      ) : (
        <>
          {canBlock && data.rows.some(r => r.matchProductId) && (
            <div role="toolbar" aria-label="Block products" className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-gray-100 bg-[#F8FBFA] text-xs text-gray-600">
              <span data-testid="review-ticked">{ticked.size > 0 ? `${productsText(ticked.size)} ticked` : 'Tick products you want to keep out of comparisons and files.'}</span>
              <span className="flex items-center gap-2">
                {ticked.size > 0 && <button type="button" onClick={() => setTicked(new Map())} className="font-semibold text-gray-600 hover:underline">Clear</button>}
                <button type="button" disabled={ticked.size === 0} onClick={() => setBlocking(true)}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-semibold text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed">
                  <Ban className="w-3.5 h-3.5" aria-hidden /> Block ticked products
                </button>
              </span>
            </div>
          )}
          {tab === 'negative' && data.total > 0 && (
            <p role="note" className="px-4 py-2 border-b border-gray-100 text-xs text-amber-900 bg-amber-50">
              These rows had a negative stock in the file (sold more than was in stock). Qorloop keeps their stock at 0.
            </p>
          )}
          {tab === 'cost' && data.total === 0 && costChanges > 0 ? (
            <p data-testid="cost-older-upload" className="p-4 text-xs text-gray-500">
              This file was checked before Qorloop kept each cost change, so the rows cannot be listed. Upload the file again to see them.
            </p>
          ) : (
            <ReviewTable tab={tab} rows={data.rows} ticks={canBlock ? { ticked, toggle } : undefined} />
          )}
          <Pager page={page} pages={pages} total={data.total} onPage={setPage} />
        </>
      )}
      {blocking && (
        <BlockDialog
          products={[...ticked.values()]}
          onClose={() => setBlocking(false)}
          onBlocked={r => { if (r.blocked > 0) setTicked(new Map()); }}
        />
      )}
    </div>
  );
};

/** Review tabs whose rows can be matched to a catalogue product (and so can be blocked). */
const BLOCKABLE_TABS: ReadonlySet<ReviewTab> = new Set<ReviewTab>(['price', 'stock', 'availability', 'negative', 'cost', 'all']);

/** The block dialog's name for a row: the file's product name when it has one, else its barcode, else the row. */
function blockTarget(r: ReviewRow): BlockTarget {
  const entries = Object.entries(r.parsed.data);
  const pick = (test: (k: string) => boolean) => entries.find(([k, v]) => test(k.toLowerCase()) && v !== null && v !== undefined && String(v).trim() !== '')?.[1];
  const name = pick(k => k === 'name' || k === 'nameen' || k === 'name_en' || k === 'productname' || k === 'product_name') ?? pick(k => k.includes('name') && !k.includes('ar'))
    ?? pick(k => k.includes('barcode'));
  return { id: r.matchProductId!, nameEn: name !== undefined ? String(name) : `Row ${r.rowNumber}` };
}

type Ticks = { ticked: ReadonlyMap<string, BlockTarget>; toggle: (rows: ReviewRow[], on: boolean) => void };

type ChangeKey = 'price' | 'stock' | 'availability' | 'cost';
const CHANGE_COLUMNS: Record<ReviewTab, ChangeKey[]> = {
  price: ['price'],
  stock: ['stock'],
  availability: ['availability'],
  new: [],
  unmatched: [],
  negative: [], // the note above the table says the stock is kept at 0
  cost: ['cost'],
  all: ['price', 'stock', 'availability'],
};
const CHANGE_HEADINGS: Record<ChangeKey, string> = { price: 'Price', stock: 'Stock', availability: 'Availability', cost: 'Cost' };

const ReviewTable: React.FC<{ tab: ReviewTab; rows: ReviewRow[]; ticks?: Ticks }> = ({ tab, rows, ticks }) => {
  if (rows.length === 0) return <p className="p-4 text-xs text-gray-500">No {TAB_LABELS[tab].toLowerCase()}.</p>;
  const changeCols = CHANGE_COLUMNS[tab];
  const tickable = rows.filter(r => r.matchProductId);
  const allTicked = Boolean(ticks) && tickable.length > 0 && tickable.every(r => ticks!.ticked.has(r.matchProductId!));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-semibold">
          <tr>
            {ticks && (
              <th className="py-2.5 pl-3 w-8">
                <input type="checkbox" aria-label="Tick every product on this page" checked={allTicked} disabled={tickable.length === 0}
                  onChange={e => ticks.toggle(tickable, e.target.checked)} className="accent-[#027864]" />
              </th>
            )}
            <th className="py-2.5 px-3 whitespace-nowrap">Row</th>
            {tab === 'all' && <th className="py-2.5 px-3 whitespace-nowrap">Change</th>}
            <th className="py-2.5 px-3 whitespace-nowrap">File row</th>
            {tab !== 'new' && tab !== 'unmatched' && <th className="py-2.5 px-3 whitespace-nowrap">Product</th>}
            {changeCols.map(c => <th key={c} className="py-2.5 px-3 whitespace-nowrap">{CHANGE_HEADINGS[c]}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map(r => {
            const data = describeData(r.parsed.data);
            return (
              <tr key={r.rowNumber} className="hover:bg-gray-50/70">
                {ticks && (
                  <td className="py-2.5 pl-3 w-8">
                    {r.matchProductId && (
                      <input type="checkbox" aria-label={`Tick row ${r.rowNumber}`} checked={ticks.ticked.has(r.matchProductId)}
                        onChange={e => ticks.toggle([r], e.target.checked)} className="accent-[#027864]" />
                    )}
                  </td>
                )}
                <td className="py-2.5 px-3 text-gray-600 font-mono">{r.rowNumber}</td>
                {tab === 'all' && <td className="py-2.5 px-3 text-gray-700 whitespace-nowrap">{CHANGE_LABELS[r.changeType] ?? r.changeType}</td>}
                <td className="py-2.5 px-3 text-gray-700 max-w-[17.5rem] truncate" title={data}>{data}</td>
                {tab !== 'new' && tab !== 'unmatched' && <td className="py-2.5 px-3 text-gray-600 font-mono whitespace-nowrap">{r.matchProductId ?? '—'}</td>}
                {changeCols.map(c => (
                  <td key={c} className="py-2.5 px-3 whitespace-nowrap">
                    <OldNew field={c} change={r.parsed.change[c]} />
                    {c === 'stock' && r.parsed.change.stockConflict && (
                      <span data-testid="row-conflict" className="block mt-0.5 text-[0.6875rem] font-semibold text-amber-800">Conflict with your edited stock (yours stays)</span>
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

const showValue = (field: ChangeKey, v: ChangeValue) => {
  if (v === null || v === '') return '—';
  if (field === 'availability' && typeof v === 'boolean') return v ? 'Available' : 'Unavailable';
  // Prices to 3 decimals (whole fils), as the review compares them: 6.325 → 6.33 would hide a real change.
  if (typeof v === 'number') return v.toLocaleString(undefined, field === 'price' || field === 'cost' ? { minimumFractionDigits: 2, maximumFractionDigits: 3 } : undefined);
  return String(v);
};

const OldNew: React.FC<{ field: ChangeKey; change: ValueChange | undefined }> = ({ field, change }) => {
  if (!change) return <span className="text-gray-300">—</span>;
  return (
    <span data-testid={`change-${field}`}>
      <span className="text-gray-500 line-through decoration-gray-300">{showValue(field, change.old)}</span>
      <span className="mx-1.5 text-gray-400" aria-label="changes to">→</span>
      <span className="font-semibold text-gray-900">{showValue(field, change.new)}</span>
    </span>
  );
};

/** One line summarising the parsed file row, so a change can be traced back to the file. */
const describeData = (data: Record<string, unknown>) =>
  Object.entries(data).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `${k}: ${cell(v)}`).join(' · ');

/** A rejected upload's message that points at bad rows (as opposed to e.g. "no header row"). */
const MENTIONS_INVALID_ROWS = /invalid rows?|rows? (with|had|have) errors|row errors/i;

const RowErrors: React.FC<{ upload: UploadDetail }> = ({ upload }) => {
  const { id } = upload;
  const { can } = useAuth();
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['uploads', 'errors', id, page], queryFn: () => uploadsApi.errors(id, page), placeholderData: keepPreviousData, retry: false });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / UPLOAD_ERRORS_PAGE_SIZE)) : 1;
  const shownCount = q.data?.total ?? upload.summary?.rowsWithErrors ?? 0;
  const hasErrors = (upload.summary?.rowsWithErrors ?? 0) > 0 || (q.data?.total ?? 0) > 0
    || (upload.status === 'rejected' && MENTIONS_INVALID_ROWS.test(upload.errorMessage ?? ''));

  return (
    <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-bold uppercase tracking-wider text-gray-900">
          Row errors{q.data ? ` (${q.data.total})` : ''}
        </h2>
        {hasErrors && can('uploads.view') && <DownloadErrorsButton id={id} capped={shownCount > ERRORS_XLSX_LIMIT} />}
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <p className="p-4 text-xs text-gray-500">Loading…</p>
      ) : q.data.errors.length === 0 ? (
        <p className="p-4 text-xs text-gray-500">No row errors.</p>
      ) : (
        <>
          <ErrorsTable errors={q.data.errors} />
          <Pager page={page} pages={pages} total={q.data.total} onPage={setPage} />
        </>
      )}
    </div>
  );
};

/**
 * Row errors with blocking: an error whose value is a barcode (e.g. "Duplicate barcode") gets a tick box; "Block ticked
 * products" finds those barcodes in the catalogue and opens the block dialog (reason, preview, confirm) for the ones
 * found. Ticks are kept across pages; barcodes not in the catalogue, or already blocked, are named, not blocked.
 */
const ErrorsTable: React.FC<{ errors: UploadRowError[] }> = ({ errors }) => {
  const { can } = useAuth();
  const qc = useQueryClient();
  const canBlock = can(BLOCK_PERMISSION) && can('products.view');
  const [ticked, setTicked] = useState<Map<string, number>>(() => new Map());
  const [finding, setFinding] = useState(false);
  const [targets, setTargets] = useState<BlockTarget[] | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);

  const rows = errors.map(e => ({ e, barcode: barcodeOf(e.value) }));
  const tickable = rows.filter(r => r.barcode);
  const showTicks = canBlock && tickable.length > 0;
  const allTicked = tickable.length > 0 && tickable.every(r => ticked.has(r.barcode!));
  const toggle = (list: typeof rows, on: boolean) => {
    setNote(null);
    setTicked(prev => {
      const next = new Map(prev);
      for (const r of list) if (r.barcode) { if (on) next.set(r.barcode, r.e.row); else next.delete(r.barcode); }
      return next;
    });
  };

  const blockTicked = async () => {
    setFinding(true);
    setNote(null);
    try {
      const barcodes = [...ticked.keys()];
      const found = await Promise.all(barcodes.map(b => qc.fetchQuery({
        queryKey: ['products', 'by-barcode', b],
        queryFn: ({ signal }) => productsApi.list({ q: b, tab: 'all', blocked: 'include', limit: 20 }, signal),
        staleTime: 0,
      }).then(page => page.items.find(i => barcodeOf(i.barcode) === b))));
      const missing = barcodes.filter((_, i) => !found[i]);
      const already = found.filter(p => p?.isBlocked).length;
      const toBlock = found.filter((p): p is NonNullable<typeof p> => Boolean(p && !p.isBlocked)).map(p => ({ id: p.id, nameEn: p.nameEn }));
      const parts = [
        missing.length ? `${missing.length === 1 ? 'Barcode' : 'Barcodes'} not in your catalogue: ${missing.join(', ')}.` : '',
        already ? `${productsText(already)} already blocked.` : '',
      ].filter(Boolean);
      if (parts.length) setNote({ text: parts.join(' ') });
      if (toBlock.length) setTargets(toBlock);
    } catch (e) {
      setNote({ text: errorText(e), error: true });
    } finally {
      setFinding(false);
    }
  };

  return (
  <>
    {showTicks && (
      <div role="toolbar" aria-label="Block products" className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-gray-100 bg-[#F8FBFA] text-xs text-gray-600">
        <span data-testid="errors-ticked">{ticked.size > 0 ? `${productsText(ticked.size)} ticked` : 'Tick barcode errors to block those products.'}</span>
        <span className="flex items-center gap-2">
          {ticked.size > 0 && <button type="button" onClick={() => { setTicked(new Map()); setNote(null); }} className="font-semibold text-gray-600 hover:underline">Clear</button>}
          <button type="button" disabled={ticked.size === 0 || finding} onClick={() => void blockTicked()}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-semibold text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed">
            <Ban className="w-3.5 h-3.5" aria-hidden /> {finding ? 'Finding products…' : 'Block ticked products'}
          </button>
        </span>
      </div>
    )}
    {note && <p role={note.error ? 'alert' : 'status'} data-testid="errors-block-note" className={`px-4 py-2 border-b border-gray-100 text-xs ${note.error ? 'text-red-700 bg-red-50' : 'text-amber-900 bg-amber-50'}`}>{note.text}</p>}
  <div className="overflow-x-auto">
    <table className="w-full text-left text-xs">
      <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-semibold">
        <tr>
          {showTicks && (
            <th className="py-2.5 pl-3 w-8">
              <input type="checkbox" aria-label="Tick every barcode error on this page" checked={allTicked} onChange={ev => toggle(tickable, ev.target.checked)} className="accent-[#027864]" />
            </th>
          )}
          <th className="py-2.5 px-3">Row</th>
          <th className="py-2.5 px-3">Column</th>
          <th className="py-2.5 px-3">Value</th>
          <th className="py-2.5 px-3">Problem</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-gray-100">
        {rows.map(({ e, barcode }, i) => (
          <tr key={`${e.row}-${e.column}-${i}`} className="hover:bg-gray-50/70">
            {showTicks && (
              <td className="py-2.5 pl-3 w-8">
                {barcode && <input type="checkbox" aria-label={`Tick row ${e.row}`} checked={ticked.has(barcode)} onChange={ev => toggle([{ e, barcode }], ev.target.checked)} className="accent-[#027864]" />}
              </td>
            )}
            <td className="py-2.5 px-3 text-gray-600 font-mono">{e.row}</td>
            <td className="py-2.5 px-3 font-medium text-gray-900">{e.column ?? '—'}</td>
            <td className="py-2.5 px-3 font-mono text-gray-600 max-w-[12.5rem] truncate">{e.value ?? ''}</td>
            <td className="py-2.5 px-3 text-red-600">{e.reason}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
    {targets && (
      <BlockDialog products={targets} onClose={() => setTargets(null)} onBlocked={r => { if (r.blocked > 0) setTicked(new Map()); }} />
    )}
  </>
  );
};

/**
 * The normalised barcode an error's value holds (as the backend matches them: digits only, no leading zeros), or
 * undefined when the value is not a barcode: a search reads as a barcode with only digits, spaces, dashes and dots,
 * and a barcode has at least 8 digits (EAN-8), so a price or stock value is not taken for one.
 */
export function barcodeOf(value: string | null): string | undefined {
  if (!value || !/^[\d\s.-]+$/.test(value.trim())) return undefined;
  const digits = value.trim().replace(/\.0+$/, '').replace(/[^0-9]/g, '').replace(/^0+/, '');
  return digits.length >= 8 ? digits : undefined;
}

const Pager: React.FC<{ page: number; pages: number; total: number; onPage: (p: number) => void }> = ({ page, pages, total, onPage }) => (
  <div className="p-3 border-t border-gray-100 text-xs text-gray-500 flex items-center justify-between">
    <span>{total.toLocaleString()} total</span>
    <span className="flex items-center gap-2">
      <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className="px-2 py-1 border rounded disabled:opacity-40">Previous</button>
      <span>Page {page} of {pages}</span>
      <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} className="px-2 py-1 border rounded disabled:opacity-40">Next</button>
    </span>
  </div>
);

const Shell: React.FC<{ crumb?: string; children: React.ReactNode }> = ({ crumb, children }) => (
  <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
    <div className="flex items-center gap-1.5 text-xs text-gray-500">
      <Link to="/uploads" className="text-blue-600 hover:underline">Uploads</Link>
      {crumb && <><span>/</span><span className="text-gray-700">{crumb}</span></>}
    </div>
    {children}
  </div>
);
