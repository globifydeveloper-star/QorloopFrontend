import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, Ban, Boxes, Check, CheckCircle2, Info, Loader2, Package, RefreshCw, Tag, TrendingUp, X, XCircle } from 'lucide-react';
import {
  PRODUCT_BLOCK_IDS_MAX, PRODUCT_BLOCK_REASONS, PRODUCT_BLOCK_REASON_LABELS, type BlockPreview, type ProductBlockReason, type ProductItem,
} from '../../api/products';
import type { BulkOfferPreview } from '../../api/pricing';
import { useApp } from '../../context/AppContext';
import { ConfirmDialog } from '../uploads/shared';
import { catalogueErrorText } from '../catalogue/shared';
import { BLOCK_EXPLAINED, ENDED_OFFERS_NOT_RESTORED, invalidateAfterBlock, offersText } from '../catalogue/blocking';
import { expectRecompute } from '../recon/shared';
import { invalidatePriced, useStoreWarnText } from '../pricing/shared';
import { isStale } from '../pricing/priceChange';
import { namesText, usePricingMarketplaces } from '../pricing/InlinePriceEditor';
import { qatarToday } from '../pricing/offerTable';
import { percentText, readWarnPercent } from '../pricing/bulkChange';
import { invalidateStock } from '../stock/queries';
import {
  BULK_BARCODES_MAX, currentOf, fillSelected, initialValue, lookupBarcode, lookupBarcodes, normalPriceText, parseBarcodes, plural, pricePercentChange, productOf, rowState, tally, valueText,
  type BlockMode, type BulkOp, type BulkRow, type ParsedBarcodes, type RowContext, type RowState,
} from './barcodeBulk';
import {
  applyBlock, applyOffers, applyPrice, applyStock, blockPreview, bulkErrorText, eachRow, newIdempotencyKey, offerItems, offerRejections, previewOffers,
  type BlockSummary, type ReadyRow, type RowOutcome,
} from './bulkApply';

type Step = 'paste' | 'review' | 'confirm' | 'done';

const OPS: Record<BulkOp, { title: string; icon: React.ComponentType<{ className?: string }>; current: string; next: string; done: string }> = {
  price: { title: 'Bulk price change', icon: TrendingUp, current: 'Current price (QAR)', next: 'New price (QAR)', done: 'prices updated' },
  stock: { title: 'Bulk stock update', icon: Boxes, current: 'Current stock', next: 'New stock', done: 'stock values updated' },
  offer: { title: 'Bulk offer', icon: Tag, current: 'Current offer (QAR)', next: 'Offer price (QAR)', done: 'offers set' },
  block: { title: 'Block or unblock products', icon: Ban, current: 'Current status', next: 'New status', done: 'products changed' },
};
const DESCRIPTION = 'Paste product barcodes copied from your ERP Excel sheet to quickly find and update multiple products.';
/** What the second pasted column holds, per operation. */
const VALUE_NAME: Record<Exclude<BulkOp, 'block'>, string> = { price: 'new price', stock: 'new stock', offer: 'offer price' };
const VALUE_LABEL: Record<Exclude<BulkOp, 'block'>, string> = { price: 'New prices (QAR)', stock: 'New stock', offer: 'Offer prices (QAR)' };
const VALUE_NAMES: Record<Exclude<BulkOp, 'block'>, string> = { price: 'new prices', stock: 'new stock values', offer: 'offer prices' };
const STEPS = ['Paste Barcodes', 'Review Products', 'Apply Changes'] as const;

const primary = 'inline-flex items-center justify-center gap-1.5 h-10 px-5 rounded-xl text-sm font-semibold text-white bg-[#027864] hover:bg-[#02604F] disabled:opacity-50 disabled:cursor-not-allowed';
const secondary = 'inline-flex items-center justify-center gap-1.5 h-10 px-5 rounded-xl text-sm font-semibold text-gray-800 border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50';
const small = 'inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl text-xs font-semibold text-gray-800 border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50';

/** Rows that can never be ticked: not in the catalogue, or unable to take this operation. */
const lockedKinds = new Set<RowState['kind']>(['not_found', 'lookup_error', 'ineligible']);

/**
 * The barcode bulk update every Bulk action of the catalogue opens (price, stock, offer, block / unblock):
 *   1. Paste barcodes (or take the rows ticked in the catalogue): cleaned, de-duplicated and looked up in the store's
 *      own catalogue as soon as they are pasted.
 *   2. Review the products: one row per barcode, the current value next to an editable new one; unmatched barcodes
 *      stay in the table as "Product not found" and are never sent.
 *   3. Apply: a summary of what changes and what is left out (and the server's own check for offers and blocks), then
 *      the changes are sent once, and each row reports its own outcome.
 */
export const BarcodeBulkDialog: React.FC<{
  op: BulkOp;
  /** Rows ticked in the catalogue: offered as an alternative to pasting. */
  ticked?: readonly ProductItem[];
  onClose: () => void;
  /** After at least one product changed (the catalogue clears its ticks). */
  onApplied?: () => void;
}> = ({ op, ticked = [], onClose, onApplied }) => {
  const uid = useId();
  const qc = useQueryClient();
  const { showToast } = useApp();
  const meta = OPS[op];
  const Icon = meta.icon;
  const markets = usePricingMarketplaces();
  const today = useMemo(() => qatarToday(), []);

  const [step, setStep] = useState<Step>('paste');
  const [text, setText] = useState('');
  /** The values column (price, stock, offer), pasted on its own and matched to the barcodes line by line. */
  const [values, setValues] = useState('');
  const valuesRef = useRef<HTMLTextAreaElement>(null);
  const [parsed, setParsed] = useState<ParsedBarcodes | null>(null);
  const [lookup, setLookup] = useState<{ done: number; total: number } | null>(null);
  const [lookupFailed, setLookupFailed] = useState<string>();
  const [rows, setRows] = useState<BulkRow[]>([]);
  const [edited, setEdited] = useState(false);
  const [fill, setFill] = useState('');
  const [blockMode, setBlockMode] = useState<BlockMode>('block');
  const [blockReason, setBlockReason] = useState<ProductBlockReason | ''>('');
  const [offerStart, setOfferStart] = useState(today);
  const [offerEnd, setOfferEnd] = useState('');
  // Price: rows whose new price moves by more than this percent are flagged "Check". Starts from the store's setting
  // (Pricing page); a change here is for this update only.
  const storeWarn = useStoreWarnText();
  const [warnEdit, setWarnText] = useState<string>();
  const warnText = warnEdit ?? storeWarn;
  const warn = op === 'price' ? readWarnPercent(warnText) : {};
  const onWarnText = (v: string) => setWarnText(v);
  // Step 3: the server's own check (offers, block), the apply progress and the outcomes.
  const [check, setCheck] = useState<{ state: 'idle' | 'loading' | 'ok' | 'error'; offer?: BulkOfferPreview; block?: BlockPreview; error?: string }>({ state: 'idle' });
  const [applying, setApplying] = useState<{ done: number; total: number } | null>(null);
  const [applyError, setApplyError] = useState<string>();
  const [outcomes, setOutcomes] = useState<Map<string, RowOutcome>>(new Map());
  const [blockSummary, setBlockSummary] = useState<BlockSummary | null>(null);
  const [askClose, setAskClose] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  const offerKey = useRef<string | undefined>(undefined);
  useEffect(() => () => abort.current?.abort(), []);

  const ctx: RowContext = {
    hasMarketplace: markets.state === 'loading' || markets.ids.length > 0,
    offerStart, offerEnd, today, blockMode, warnAbovePercent: warn.value,
  };
  const states = useMemo(() => new Map(rows.map(r => [r.key, rowState(op, r, ctx)])),
    [rows, op, ctx.hasMarketplace, offerStart, offerEnd, today, blockMode, warn.value]);
  const t = tally([...states.values()]);
  const ready: ReadyRow[] = rows.filter(r => states.get(r.key)!.kind === 'ready').map(r => ({ key: r.key, product: productOf(r)!, value: states.get(r.key)!.value }));
  const busy = Boolean(lookup) || check.state === 'loading' || Boolean(applying);
  const dirty = (edited || rows.length > 0) && step !== 'done';

  const close = () => {
    if (busy && applying) return;
    if (dirty) setAskClose(true); else { abort.current?.abort(); onClose(); }
  };

  // ── Step 1: paste and find ──

  const withValues = op !== 'block';
  const parse = (from: string, vals = values) => parseBarcodes(from, withValues ? vals : '');

  const toRows = (entries: { key: string; text: string; result: BulkRow['lookup']; pasted?: string }[]): BulkRow[] =>
    entries.map(e => {
      const p = e.result.kind === 'found' ? e.result.product : undefined;
      return { key: e.key, barcodeText: e.text, lookup: e.result, selected: Boolean(p), value: initialValue(op, p, e.pasted), pasted: e.pasted };
    });

  const find = async (from: ParsedBarcodes) => {
    setParsed(from);
    setLookupFailed(undefined);
    if (from.entries.length === 0) return;
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setLookup({ done: 0, total: from.entries.length });
    try {
      const res = await lookupBarcodes(from.entries.map(e => e.barcode), {
        signal: ac.signal, errorText: catalogueErrorText, onProgress: done => { if (!ac.signal.aborted) setLookup({ done, total: from.entries.length }); },
      });
      if (ac.signal.aborted) return;
      setRows(toRows(from.entries.map(e => ({ key: e.barcode, text: e.text, result: res.get(e.barcode)!, pasted: e.value }))));
      setEdited(false);
      resetCheck();
      setStep('review');
    } catch (e) {
      if (!ac.signal.aborted) setLookupFailed(catalogueErrorText(e));
    } finally {
      if (abort.current === ac) { abort.current = null; setLookup(null); }
    }
  };

  /** The pasted text where the cursor is. */
  const pastedInto = (e: React.ClipboardEvent<HTMLTextAreaElement>, current: string): string | undefined => {
    const pasted = e.clipboardData.getData('text');
    if (!pasted) return undefined;
    e.preventDefault();
    const el = e.currentTarget;
    return `${current.slice(0, el.selectionStart ?? current.length)}${pasted}${current.slice(el.selectionEnd ?? current.length)}`;
  };

  /**
   * Barcodes pasted. Block / unblock: the products are looked up at once. Price, stock, offer: the values column is
   * next (focused), unless it is already filled, then the products are looked up.
   */
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const next = pastedInto(e, text);
    if (next === undefined) return;
    setText(next);
    if (!withValues || values.trim()) void find(parse(next));
    else valuesRef.current?.focus();
  };

  /** Values pasted: matched line by line to the barcodes already pasted, and the products are looked up. */
  const onPasteValues = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const next = pastedInto(e, values);
    if (next === undefined) return;
    setValues(next);
    if (text.trim()) void find(parse(text, next));
  };

  const takeTicked = () => {
    const list = ticked.slice(0, BULK_BARCODES_MAX);
    setParsed(null);
    setRows(toRows(list.map(p => ({ key: `id:${p.id}`, text: p.barcode, result: { kind: 'found' as const, product: p } }))));
    setEdited(false);
    resetCheck();
    setStep('review');
  };

  const retryLookups = async () => {
    const failed = rows.filter(r => r.lookup.kind === 'error');
    if (!failed.length || lookup) return;
    setLookup({ done: 0, total: failed.length });
    let done = 0;
    for (const r of failed) {
      let result: BulkRow['lookup'];
      try { result = await lookupBarcode(r.key); } catch (e) { result = { kind: 'error', message: catalogueErrorText(e) }; }
      setRows(rs => rs.map(x => (x.key === r.key ? { ...x, lookup: result, selected: result.kind === 'found', value: initialValue(op, result.kind === 'found' ? result.product : undefined, x.pasted) } : x)));
      setLookup({ done: ++done, total: failed.length });
    }
    setLookup(null);
  };

  // ── Step 2: edit ──

  const resetCheck = () => { setCheck({ state: 'idle' }); offerKey.current = undefined; setApplyError(undefined); };
  const changeRow = (key: string, patch: Partial<BulkRow>) => { setRows(rs => rs.map(r => (r.key === key ? { ...r, ...patch } : r))); setEdited(true); };
  const selectable = rows.filter(r => !lockedKinds.has(states.get(r.key)!.kind) && !(op === 'block' && states.get(r.key)!.kind === 'unchanged'));
  const allSelected = selectable.length > 0 && selectable.every(r => r.selected);
  const selectAll = (on: boolean) => { const keys = new Set(selectable.map(r => r.key)); setRows(rs => rs.map(r => (keys.has(r.key) ? { ...r, selected: on } : r))); setEdited(true); };

  // ── Step 3: check and apply ──

  /** The server's own check of what would change (offers, block); price, stock and unblock have none. */
  const runCheck = async () => {
    if (op === 'offer') {
      setCheck({ state: 'loading' });
      try { setCheck({ state: 'ok', offer: await previewOffers(offerItems(ready, offerStart, offerEnd)) }); } catch (e) { setCheck({ state: 'error', error: bulkErrorText(e, 'offers') }); }
    } else if (op === 'block' && blockMode === 'block') {
      if (ready.length > PRODUCT_BLOCK_IDS_MAX) { setCheck({ state: 'error', error: `At most ${PRODUCT_BLOCK_IDS_MAX} products can be blocked at once.` }); return; }
      setCheck({ state: 'loading' });
      try { setCheck({ state: 'ok', block: await blockPreview(ready, blockReason as ProductBlockReason) }); } catch (e) { setCheck({ state: 'error', error: bulkErrorText(e, 'block') }); }
    }
  };
  const toConfirm = async () => {
    if (ready.length === 0 || inFlight.current) return;
    resetCheck();
    setStep('confirm');
    await runCheck();
  };

  const offerRejected = check.offer ? offerRejections(check.offer) : new Map<string, string>();
  const toSend = op === 'offer' ? ready.filter(r => !offerRejected.has(r.product.id)) : ready;
  const applyCount = op === 'offer' ? (check.offer?.willChange ?? 0) : op === 'block' && blockMode === 'block' ? (check.block?.toBlock ?? 0) : toSend.length;
  const needsCheck = op === 'offer' || (op === 'block' && blockMode === 'block');
  const canApply = toSend.length > 0 && applyCount > 0 && !busy && (!needsCheck || check.state === 'ok');

  /** changedCount: what the server counted, when its answer has counts rather than rows (block / unblock). */
  const finish = (result: Map<string, RowOutcome>, changedCount?: number) => {
    setOutcomes(result);
    setApplying(null);
    setStep('done');
    const all = [...result.values()];
    const updated = changedCount ?? all.filter(o => o.outcome === 'updated').length;
    const failed = all.filter(o => o.outcome === 'failed').length;
    if (op === 'price' || op === 'offer') {
      invalidatePriced(qc);
      if (op === 'offer') void qc.invalidateQueries({ queryKey: ['pricing', 'active-offers'] });
      if (updated > 0) expectRecompute(qc);
    } else if (op === 'stock') invalidateStock(qc, updated > 0);
    else invalidateAfterBlock(qc, updated > 0);
    if (updated > 0) onApplied?.();
    if (updated > 0 && failed === 0) showToast(`${plural(updated, 'product')} updated`, 'success');
    else if (updated > 0) showToast(`${plural(updated, 'product')} updated, ${count(failed)} failed`, 'warning');
    else if (failed > 0) showToast('No product was updated', 'error');
  };

  const apply = async () => {
    if (!canApply || inFlight.current) return;
    inFlight.current = true;
    setApplyError(undefined);
    const result = new Map<string, RowOutcome>();
    try {
      if (op === 'price' || op === 'stock') {
        const mp = markets.ids[0];
        setApplying({ done: 0, total: toSend.length });
        await eachRow(toSend,
          r => (op === 'stock' ? applyStock(r) : mp ? applyPrice(r, mp) : Promise.resolve({ outcome: 'failed', message: 'No marketplace is enabled to price it on.' } as RowOutcome)),
          (key, o) => { result.set(key, o); setApplying({ done: result.size, total: toSend.length }); });
        finish(result);
      } else if (op === 'offer') {
        setApplying({ done: 0, total: toSend.length });
        // The same key for every retry of this review: a lost answer is replayed, never applied twice.
        offerKey.current ??= newIdempotencyKey();
        const res = await applyOffers(toSend, offerItems(toSend, offerStart, offerEnd), offerKey.current, check.offer?.previewToken);
        finish(res.outcomes);
      } else {
        setApplying({ done: 0, total: toSend.length });
        const res = await applyBlock(blockMode, toSend, blockReason || undefined, check.block?.previewToken);
        setBlockSummary(res.summary);
        finish(res.outcomes, res.summary.changed);
      }
    } catch (e) {
      // A whole call (offers, block) failed: nothing is reported as done.
      setApplying(null);
      if (isStale(e) && needsCheck) {
        // The products changed since the check: check again (a new check needs a new key), then ask for a new confirmation.
        offerKey.current = undefined;
        setApplyError('Some products changed since the check. They were checked again: look at the new numbers, then apply.');
        await runCheck();
      } else {
        setApplyError(`${bulkErrorText(e, op === 'offer' ? 'offers' : 'block')} If the connection dropped, the changes may already be applied; trying again is safe.`);
      }
    } finally {
      inFlight.current = false;
    }
  };

  // ── Render ──

  const stepIndex = step === 'paste' ? 0 : step === 'review' ? 1 : 2;
  const counts = outcomes.size ? {
    updated: [...outcomes.values()].filter(o => o.outcome === 'updated').length,
    unchanged: [...outcomes.values()].filter(o => o.outcome === 'unchanged').length,
    failed: [...outcomes.values()].filter(o => o.outcome === 'failed').length,
  } : { updated: 0, unchanged: 0, failed: 0 };

  return (
    <div
      className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-2 sm:p-4"
      onMouseDown={e => { if (e.target === e.currentTarget) close(); }}
      onKeyDown={e => { if (e.key === 'Escape' && !askClose) { e.stopPropagation(); close(); } }}
    >
      <section role="dialog" aria-modal="true" aria-labelledby={`${uid}-title`} className="flex w-full max-w-6xl max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex-col rounded-3xl bg-white shadow-2xl">
        <header className="px-5 sm:px-7 pt-5 sm:pt-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-4">
              <span className="hidden sm:flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#E3FAF3] text-[#027864]"><Icon className="w-6 h-6" aria-hidden="true" /></span>
              <div>
                <h2 id={`${uid}-title`} className="text-xl sm:text-2xl font-bold tracking-tight text-gray-900">{meta.title}</h2>
                <p className="text-sm text-gray-500">{DESCRIPTION}</p>
              </div>
            </div>
            <button type="button" onClick={close} disabled={Boolean(applying)} aria-label="Close" className="p-1 text-gray-400 hover:text-gray-600 disabled:opacity-40"><X className="w-5 h-5" /></button>
          </div>
          <ol aria-label="Steps" className="mt-5 flex items-center gap-2 sm:gap-4">
            {STEPS.map((s, i) => (
              <li key={s} aria-current={i === stepIndex ? 'step' : undefined} className={`flex flex-1 items-center gap-2 pb-3 border-b-2 ${i === stepIndex ? 'border-[#027864]' : 'border-transparent'}`}>
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${i < stepIndex ? 'bg-[#027864] text-white' : i === stepIndex ? 'bg-[#027864] text-white' : 'bg-gray-200 text-gray-500'}`}>
                  {i < stepIndex ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : i + 1}
                </span>
                <span className={`text-xs sm:text-sm ${i === stepIndex ? 'font-semibold text-gray-900' : 'text-gray-500'}`}>{s}</span>
                {i < STEPS.length - 1 && <span aria-hidden="true" className="hidden md:block flex-1 h-px bg-gray-200" />}
              </li>
            ))}
          </ol>
        </header>

        <div className="flex-1 overflow-y-auto px-5 sm:px-7 py-5 space-y-4">
          {step === 'paste' && (
            <PasteStep
              text={text} onText={setText} onPaste={onPaste} parsed={text.trim() ? parse(text) : null} op={op}
              values={values} onValues={setValues} onPasteValues={onPasteValues} valuesRef={valuesRef}
              lookup={lookup} failed={lookupFailed} ticked={ticked.length} onUseTicked={takeTicked} uid={uid}
            />
          )}

          {step === 'review' && (
            <>
              <MatchSummary parsed={parsed} t={t} fromTicked={!parsed} onPasteAgain={() => { setStep('paste'); resetCheck(); }} />
              {t.lookupErrors > 0 && (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
                  <span>{`${plural(t.lookupErrors, 'barcode')} could not be checked. They are not updated.`}</span>
                  <button type="button" onClick={() => void retryLookups()} disabled={Boolean(lookup)} className={small}><RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />{lookup ? `Checking… ${lookup.done} of ${lookup.total}` : 'Check again'}</button>
                </div>
              )}
              <OperationControls
                op={op} uid={uid} marketplaces={markets.ids} marketsKnown={markets.state === 'known'}
                blockMode={blockMode} onBlockMode={m => { setBlockMode(m); setEdited(true); }}
                blockReason={blockReason} onBlockReason={r => { setBlockReason(r); setEdited(true); }}
                offerStart={offerStart} offerEnd={offerEnd} today={today}
                onOfferStart={v => { setOfferStart(v); setEdited(true); }} onOfferEnd={v => { setOfferEnd(v); setEdited(true); }}
                warnText={warnText} onWarnText={onWarnText} warnError={warn.error}
              />
              {op === 'price' && warn.value !== undefined && t.warned > 0 && <WarnBanner count={t.warned} percent={warn.value} />}
              {op !== 'block' && t.found > 0 && (
                <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); setRows(rs => fillSelected(op, rs, fill, ctx)); setEdited(true); }}>
                  <label className="flex flex-col gap-1 text-xs font-semibold text-gray-700">
                    {`Set every selected row to`}
                    <input
                      value={fill} onChange={e => setFill(e.target.value)} inputMode={op === 'stock' ? 'numeric' : 'decimal'}
                      placeholder={op === 'stock' ? 'e.g. 20' : 'e.g. 25.00'} className="h-9 w-36 px-3 text-sm font-mono border border-gray-300 rounded-xl"
                    />
                  </label>
                  <button type="submit" disabled={!fill.trim()} className={small}>Apply to selected</button>
                </form>
              )}
              <ProductTable
                op={op} rows={rows} states={states} allSelected={allSelected} anySelectable={selectable.length > 0}
                onSelectAll={selectAll} onRow={changeRow}
              />
            </>
          )}

          {step === 'confirm' && (
            <ConfirmStep
              op={op} t={t} rows={rows} states={states} ready={ready} check={check} offerRejected={offerRejected} warnAbovePercent={warn.value}
              blockMode={blockMode} blockReason={blockReason} marketplaces={markets.ids} applying={applying} applyError={applyError}
            />
          )}

          {step === 'done' && (
            <DoneStep op={op} rows={rows} outcomes={outcomes} counts={blockSummary ? { updated: blockSummary.changed, unchanged: blockSummary.already, failed: 0 } : counts} blockSummary={blockSummary} blockMode={blockMode} />
          )}
        </div>

        <footer className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3 px-5 sm:px-7 py-4 border-t border-gray-100">
          <div className="flex items-center gap-2 rounded-xl bg-[#F2FAF7] px-4 py-2.5 text-xs text-gray-700 sm:max-w-[60%]">
            <Info className="w-4 h-4 shrink-0 text-[#027864]" aria-hidden="true" />
            <span data-testid="bulk-footer-note">
              {step === 'paste' ? (op === 'block'
                ? 'Copy the barcode column from Excel and paste it here. Products are found automatically.'
                : `Paste the barcode column, then the ${VALUE_NAME[op]} column next to it. They are matched line by line.`)
                : step === 'review' ? `${plural(t.ready, 'product')} ready${t.excluded > 0 ? ` · ${count(t.excluded)} left out` : ''}. Select products or change values one by one.`
                  : step === 'confirm' ? 'Nothing has been changed yet. Check the summary, then apply.'
                    : 'Done. The catalogue shows the new values now.'}
            </span>
          </div>
          <div className="flex justify-end gap-2">
            {step === 'paste' && (<>
              <button type="button" onClick={close} className={secondary}>Cancel</button>
              <button type="button" onClick={() => void find(parse(text))} disabled={Boolean(lookup) || !parse(text).entries.length} className={primary}>
                {lookup ? <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />Finding…</> : <>Find products<ArrowRight className="w-4 h-4" aria-hidden="true" /></>}
              </button>
            </>)}
            {step === 'review' && (<>
              <button type="button" onClick={close} className={secondary}>Cancel</button>
              <button
                type="button" onClick={() => void toConfirm()}
                disabled={t.ready === 0 || Boolean(lookup) || (op === 'block' && blockMode === 'block' && !blockReason) || (op === 'offer' && !offerEnd)}
                className={primary}
              >
                {`Review changes (${count(t.ready)})`}<ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </>)}
            {step === 'confirm' && (<>
              <button type="button" onClick={() => { setStep('review'); resetCheck(); }} disabled={busy} className={secondary}>Back</button>
              <button type="button" onClick={() => void apply()} disabled={!canApply} className={op === 'block' && blockMode === 'block' ? primary.replace('bg-[#027864] hover:bg-[#02604F]', 'bg-red-600 hover:bg-red-700') : primary}>
                {applying ? <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />{`Applying… ${applying.done} of ${applying.total}`}</>
                  : applyError && check.state !== 'ok' ? 'Try again'
                    : <>{`Apply Changes (${plural(applyCount, 'product')})`}<ArrowRight className="w-4 h-4" aria-hidden="true" /></>}
              </button>
            </>)}
            {step === 'done' && <button type="button" autoFocus onClick={onClose} className={primary}>Done</button>}
          </div>
        </footer>
      </section>

      {askClose && (
        <ConfirmDialog title="Discard this bulk update?" confirmLabel="Close and discard" onClose={() => setAskClose(false)} onConfirm={() => { abort.current?.abort(); onClose(); }}>
          <p>Nothing has been changed yet. Close and discard the products and values in this table?</p>
        </ConfirmDialog>
      )}
    </div>
  );
};

const count = (n: number) => n.toLocaleString('en-US');

// ───────── Step 1 ─────────

/** Paste table: row height in px (the line height of both columns and the line numbers), and rows shown at once. */
const ROW_PX = 36;
const ROWS_SHOWN = 8;
/** A thin line under every row, scrolling with the text. */
const ROW_LINES: React.CSSProperties = {
  backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${ROW_PX - 1}px, #EEF2F1 ${ROW_PX - 1}px, #EEF2F1 ${ROW_PX}px)`,
  backgroundAttachment: 'local',
};

const lineMismatchText = (p: ParsedBarcodes) =>
  `${plural(p.barcodeLines, 'barcode line')} but ${plural(p.valueLines, 'value line')}: values are matched by line, so check the two columns start on the same row.`;

const PasteStep: React.FC<{
  uid: string; text: string; onText: (t: string) => void; onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  parsed: ParsedBarcodes | null; lookup: { done: number; total: number } | null; failed?: string; ticked: number; onUseTicked: () => void; op: BulkOp;
  values: string; onValues: (t: string) => void; onPasteValues: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  valuesRef: React.RefObject<HTMLTextAreaElement | null>;
}> = ({ uid, text, onText, onPaste, parsed, lookup, failed, ticked, onUseTicked, op, values, onValues, onPasteValues, valuesRef }) => {
  const barcodesRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const withValues = op !== 'block';
  // The columns and the line numbers scroll together, so line 12 of the barcodes sits next to line 12 of the values.
  const syncScroll = (from: HTMLElement) => {
    for (const el of [barcodesRef.current, valuesRef.current, gutterRef.current]) if (el && el !== from && el.scrollTop !== from.scrollTop) el.scrollTop = from.scrollTop;
  };
  const barcodeLines = text.split(/\r\n|\r|\n/);
  const valueLines = values.split(/\r\n|\r|\n/);
  const lineCount = Math.max(ROWS_SHOWN, barcodeLines.length, withValues ? valueLines.length : 0);
  /** A line with a barcode but no value, or a value but no barcode, once both columns hold something. */
  const unmatched = (i: number) => withValues && Boolean(text.trim()) && Boolean(values.trim()) && Boolean(barcodeLines[i]?.trim()) !== Boolean(valueLines[i]?.trim());
  const cell = 'block w-full min-w-0 resize-none border-0 bg-transparent px-4 font-mono text-sm text-gray-900 whitespace-pre overflow-x-hidden overflow-y-auto focus:outline-none focus:bg-[#F2FAF7]/60 disabled:opacity-60 placeholder:text-gray-400';
  const sample = op === 'stock' ? ['20', '8'] : ['25.00', '12.50'];
  const cols = withValues ? 'grid-cols-[3rem_minmax(0,1.4fr)_minmax(0,1fr)]' : 'grid-cols-[3rem_minmax(0,1fr)]';
  return (
    <div className="space-y-3">
      {withValues && (
        <p data-testid="paste-columns-hint" className="text-xs text-gray-600">
          {`Paste the barcode column first, then the ${VALUE_NAME[op]} column next to it, in the same order: the ${VALUE_NAME[op]} on each row goes to the barcode on that row. Leave it empty to keep today's values and type them in the next step.`}
        </p>
      )}
      <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white focus-within:border-[#027864] focus-within:ring-2 focus-within:ring-[#027864]/15">
        <div className={`grid ${cols} border-b border-gray-200 bg-[#F5F8F7] text-xs font-semibold uppercase tracking-wider text-gray-600`}>
          <span className="px-3 py-2.5 text-right">#</span>
          <label htmlFor={`${uid}-paste`} className="px-4 py-2.5 border-l border-gray-200">Barcode</label>
          {withValues && (
            <label htmlFor={`${uid}-values`} className="px-4 py-2.5 border-l border-gray-200">
              {VALUE_LABEL[op]} <span className="font-normal normal-case tracking-normal text-gray-400">optional</span>
            </label>
          )}
        </div>
        <div className={`grid ${cols}`} style={{ height: ROW_PX * ROWS_SHOWN }}>
          <div ref={gutterRef} aria-hidden="true" className="overflow-hidden bg-[#FAFCFB] font-mono text-xs text-gray-400 select-none" style={{ ...ROW_LINES, lineHeight: `${ROW_PX}px` }}>
            {Array.from({ length: lineCount }, (_, i) => (
              <div key={i} className={`px-3 text-right ${unmatched(i) ? 'bg-amber-50 font-semibold text-amber-700' : ''}`}>{i + 1}</div>
            ))}
          </div>
          <textarea
            ref={barcodesRef} id={`${uid}-paste`} aria-label="Barcodes" autoFocus value={text} onChange={e => onText(e.target.value)} onPaste={onPaste} disabled={Boolean(lookup)} spellCheck={false} wrap="off"
            onScroll={e => syncScroll(e.currentTarget)}
            placeholder="Paste barcodes here (one barcode per line)"
            className={`${cell} border-l border-gray-200`} style={{ ...ROW_LINES, lineHeight: `${ROW_PX}px` }}
          />
          {withValues && (
            <textarea
              ref={valuesRef} id={`${uid}-values`} aria-label={`${VALUE_LABEL[op]} (optional)`} value={values} onChange={e => onValues(e.target.value)} onPaste={onPasteValues} disabled={Boolean(lookup)} spellCheck={false} wrap="off"
              onScroll={e => syncScroll(e.currentTarget)}
              placeholder={`Then paste the ${VALUE_NAMES[op]}\n${sample[0]}\n${sample[1]}`}
              className={`${cell} border-l border-gray-200`} style={{ ...ROW_LINES, lineHeight: `${ROW_PX}px` }}
            />
          )}
        </div>
      </div>
      {lookup ? (
        <div role="status" className="space-y-1.5">
          <p className="flex items-center gap-2 text-xs text-gray-700"><Loader2 className="w-3.5 h-3.5 animate-spin text-[#027864]" aria-hidden="true" />{`Finding products… ${count(lookup.done)} of ${count(lookup.total)}`}</p>
          <div className="h-1.5 rounded-full bg-gray-100"><div className="h-1.5 rounded-full bg-[#027864] transition-all" style={{ width: `${lookup.total ? (lookup.done / lookup.total) * 100 : 0}%` }} /></div>
        </div>
      ) : parsed && (
        <>
          <p data-testid="paste-detected" className="text-xs text-gray-600">
            {`${plural(parsed.entries.length + parsed.overLimit, 'barcode')} detected`}
            {parsed.withValue > 0 && op !== 'block' && ` · ${plural(parsed.withValue, VALUE_NAME[op], VALUE_NAMES[op])} matched`}
            {parsed.duplicates > 0 && ` · ${plural(parsed.duplicates, 'duplicate')} removed`}
            {parsed.invalid.length > 0 && ` · ${plural(parsed.invalid.length, 'value')} not a barcode`}
          </p>
          {op !== 'block' && !values.trim() && <p data-testid="paste-values-next" className="text-xs font-semibold text-[#027864]">{`Now paste the ${VALUE_NAMES[op]} on the right, or press Find products to type them one by one.`}</p>}
          {parsed.valueLines > 0 && parsed.valueLines !== parsed.barcodeLines && <p role="alert" data-testid="paste-line-mismatch" className="text-xs text-amber-900">{lineMismatchText(parsed)}</p>}
        </>
      )}
      {failed && <p role="alert" className="text-xs text-red-700">{`We could not look up the barcodes: ${failed}`}</p>}
      {ticked > 0 && !lookup && (
        <p className="text-xs text-gray-600">
          {'Or '}
          <button type="button" onClick={onUseTicked} className="font-semibold text-[#027864] hover:underline">{`use the ${plural(ticked, 'row')} you ticked in the catalogue`}</button>
          {ticked > BULK_BARCODES_MAX ? ` (the first ${BULK_BARCODES_MAX})` : ''}.
        </p>
      )}
    </div>
  );
};


// ───────── Step 2 ─────────

const MatchSummary: React.FC<{ parsed: ParsedBarcodes | null; t: ReturnType<typeof tally>; fromTicked: boolean; onPasteAgain: () => void }> = ({ parsed, t, fromTicked, onPasteAgain }) => {
  const allFound = t.notFound === 0 && t.lookupErrors === 0;
  return (
    <div data-testid="match-summary" className={`rounded-2xl border px-4 py-3 ${allFound ? 'border-[#BFE8DA] bg-[#F2FAF7]' : 'border-amber-200 bg-amber-50'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          {allFound ? <CheckCircle2 className="w-7 h-7 shrink-0 text-[#027864]" aria-hidden="true" /> : <AlertTriangle className="w-7 h-7 shrink-0 text-amber-600" aria-hidden="true" />}
          <div>
            <p className="text-sm font-bold text-gray-900">
              {fromTicked ? `${plural(t.rows, 'ticked product')} loaded` : `${plural(parsed?.entries.length ?? t.rows, 'barcode')} detected from your clipboard`}
            </p>
            <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-700">
              <li data-testid="count-matched"><b>{count(t.found)}</b> matched</li>
              {!fromTicked && <li data-testid="count-not-found" className={t.notFound ? 'text-red-700' : ''}><b>{count(t.notFound)}</b> not found</li>}
              {parsed && <li data-testid="count-duplicates"><b>{count(parsed.duplicates)}</b> duplicates removed</li>}
              {parsed && parsed.invalid.length > 0 && <li data-testid="count-invalid" className="text-red-700"><b>{count(parsed.invalid.length)}</b> not a barcode</li>}
            </ul>
          </div>
        </div>
        <button type="button" onClick={onPasteAgain} className={small}><RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />{fromTicked ? 'Paste barcodes instead' : 'Paste Again'}</button>
      </div>
      {parsed && parsed.invalid.length > 0 && (
        <p className="mt-2 text-xs text-red-700">{`Not barcodes, left out: ${parsed.invalid.slice(0, 8).join(', ')}${parsed.invalid.length > 8 ? ` and ${count(parsed.invalid.length - 8)} more` : ''}.`}</p>
      )}
      {parsed && parsed.overLimit > 0 && (
        <p role="alert" className="mt-2 text-xs text-amber-900">{`At most ${count(BULK_BARCODES_MAX)} barcodes at once: ${plural(parsed.overLimit, 'barcode')} after the first ${count(BULK_BARCODES_MAX)} ${parsed.overLimit === 1 ? 'was' : 'were'} not loaded. Paste them in a second batch.`}</p>
      )}
      {parsed?.firstColumnOnly && <p className="mt-2 text-xs text-gray-600">Several columns were pasted: only the first column was read as barcodes.</p>}
      {parsed && parsed.withValue > 0 && <p data-testid="pasted-values" className="mt-2 text-xs text-gray-600">{`${plural(parsed.withValue, 'product')} got the value pasted on the same line: those rows start with it. Check them before applying.`}</p>}
      {parsed && parsed.valueLines > 0 && parsed.valueLines !== parsed.barcodeLines && <p role="alert" data-testid="line-mismatch" className="mt-2 text-xs text-amber-900">{lineMismatchText(parsed)}</p>}
      {parsed && parsed.conflicts > 0 && <p role="alert" className="mt-2 text-xs text-amber-900">{`${plural(parsed.conflicts, 'barcode')} ${parsed.conflicts === 1 ? 'was' : 'were'} pasted twice with different values: the first value was kept.`}</p>}
    </div>
  );
};

const OperationControls: React.FC<{
  op: BulkOp; uid: string; marketplaces: readonly string[]; marketsKnown: boolean;
  blockMode: BlockMode; onBlockMode: (m: BlockMode) => void; blockReason: ProductBlockReason | ''; onBlockReason: (r: ProductBlockReason) => void;
  offerStart: string; offerEnd: string; today: string; onOfferStart: (v: string) => void; onOfferEnd: (v: string) => void;
  warnText: string; onWarnText: (v: string) => void; warnError?: string;
}> = p => {
  if (p.op === 'price') {
    return (
      <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-gray-200 bg-[#FAFCFB] px-4 py-3">
        <label className="flex flex-col gap-1 text-xs font-semibold text-gray-700">Warn when a price changes by more than (%)
          <input
            value={p.warnText} onChange={e => p.onWarnText(e.target.value)} inputMode="decimal" placeholder="No warning"
            aria-invalid={Boolean(p.warnError)} aria-describedby={`${p.uid}-warn-hint`}
            className={`h-9 w-36 px-3 text-sm font-mono border rounded-xl bg-white ${p.warnError ? 'border-red-400' : 'border-gray-300'}`}
          />
        </label>
        <p id={`${p.uid}-warn-hint`} className={`flex-1 min-w-[14rem] text-xs ${p.warnError ? 'text-red-700' : 'text-gray-600'}`}>
          {p.warnError ?? 'Rows whose new price goes up or down by more than this are marked "Check". They are still applied. Starts from the store setting (Pricing page); a change here is for this update only. Empty: no warning.'}
        </p>
      </div>
      <Note testId="price-impact">
        {p.marketsKnown && p.marketplaces.length > 0
          ? `A new price is saved as the product's own price, so it applies on every marketplace you sell on: ${namesText(p.marketplaces)}.`
          : 'A new price is saved as the product\'s own price, so it applies on every marketplace you sell on.'}
        {' Your category, marketplace and default price rules are not changed.'}
      </Note>
      </div>
    );
  }
  if (p.op === 'stock') {
    return <Note testId="stock-impact">The new stock is the catalogue stock used for every marketplace file. Your ERP stock is kept; if a later ERP file changes it, Qorloop asks you which value to keep.</Note>;
  }
  if (p.op === 'offer') {
    return (
      <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-gray-200 bg-[#FAFCFB] px-4 py-3">
        <label className="flex flex-col gap-1 text-xs font-semibold text-gray-700">Offer starts
          <input type="date" value={p.offerStart} min={p.today} onChange={e => p.onOfferStart(e.target.value)} className="h-9 px-3 text-sm border border-gray-300 rounded-xl bg-white" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-gray-700">Offer ends
          <input type="date" required value={p.offerEnd} min={p.offerStart || p.today} onChange={e => p.onOfferEnd(e.target.value)} className="h-9 px-3 text-sm border border-gray-300 rounded-xl bg-white" />
        </label>
        <p className="flex-1 min-w-[14rem] text-xs text-gray-600">Every offer runs from the start of the first day to the end of the last day (Qatar time) and applies on every marketplace. The offer price must be below the normal price.</p>
      </div>
    );
  }
  return (
    <div className="space-y-3 rounded-2xl border border-gray-200 bg-[#FAFCFB] px-4 py-3">
      <div role="radiogroup" aria-label="Block or unblock" className="inline-flex rounded-xl border border-gray-300 bg-white p-1">
        {(['block', 'unblock'] as const).map(m => (
          <button
            key={m} type="button" role="radio" aria-checked={p.blockMode === m} onClick={() => p.onBlockMode(m)}
            className={`h-8 px-4 rounded-lg text-xs font-semibold ${p.blockMode === m ? (m === 'block' ? 'bg-red-600 text-white' : 'bg-[#027864] text-white') : 'text-gray-700 hover:bg-gray-50'}`}
          >
            {m === 'block' ? 'Block' : 'Unblock'}
          </button>
        ))}
      </div>
      {p.blockMode === 'block' ? (
        <>
          <fieldset>
            <legend className="text-xs font-semibold text-gray-700">Reason</legend>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {PRODUCT_BLOCK_REASONS.map(r => (
                <label key={r} className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs cursor-pointer ${p.blockReason === r ? 'border-[#027864] bg-[#F2F7F6] text-gray-900' : 'border-gray-200 bg-white'}`}>
                  <input type="radio" name={`${p.uid}-reason`} checked={p.blockReason === r} onChange={() => p.onBlockReason(r)} className="accent-[#027864]" />
                  {PRODUCT_BLOCK_REASON_LABELS[r]}
                </label>
              ))}
            </div>
          </fieldset>
          <p className="text-xs text-gray-600">{BLOCK_EXPLAINED}</p>
        </>
      ) : <p className="text-xs text-gray-600">{`Unblocked products come back in the catalogue, the Dashboard and Review. ${ENDED_OFFERS_NOT_RESTORED}`}</p>}
    </div>
  );
};

const Note: React.FC<{ testId: string; children: React.ReactNode }> = ({ testId, children }) => (
  <p data-testid={testId} className="flex items-start gap-2 rounded-2xl border border-[#BFE8DA] bg-[#F2FAF7] px-4 py-3 text-xs text-gray-700">
    <Info className="w-4 h-4 mt-0.5 shrink-0 text-[#027864]" aria-hidden="true" /><span>{children}</span>
  </p>
);

const STATE_TONE: Record<RowState['kind'], string> = {
  ready: 'bg-[#E3FAF3] text-[#02604F]',
  unchanged: 'bg-gray-100 text-gray-600',
  unselected: 'bg-gray-100 text-gray-500',
  empty: 'bg-gray-100 text-gray-600',
  invalid: 'bg-red-50 text-red-700',
  ineligible: 'bg-amber-50 text-amber-800',
  not_found: 'bg-red-50 text-red-700',
  lookup_error: 'bg-red-50 text-red-700',
};

/** The review's and the confirmation's warning: how many prices move by more than the chosen percent. */
const WarnBanner: React.FC<{ count: number; percent: number }> = ({ count: n, percent }) => (
  <p role="alert" data-testid="price-warning" className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
    <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" aria-hidden="true" />
    <span><b>{plural(n, 'product')}</b>{` ${n === 1 ? 'changes' : 'change'} price by more than ${percent}%. They are marked "Check": make sure each new price is right (a missing decimal point is a common slip).`}</span>
  </p>
);

const StatusBadge: React.FC<{ state: RowState }> = ({ state }) => {
  if (state.warning !== undefined) {
    return (
      <span data-testid="row-status" data-warning="true" className="inline-flex items-start gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold bg-amber-100 text-amber-900">
        <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />{state.message}
      </span>
    );
  }
  const IconFor = state.kind === 'ready' ? CheckCircle2 : state.kind === 'not_found' || state.kind === 'invalid' || state.kind === 'lookup_error' ? XCircle : state.kind === 'ineligible' ? AlertTriangle : null;
  return (
    <span data-testid="row-status" className={`inline-flex items-start gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${STATE_TONE[state.kind]}`}>
      {IconFor && <IconFor className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />}{state.message}
    </span>
  );
};

const ProductCell: React.FC<{ row: BulkRow }> = ({ row }) => {
  const p = productOf(row);
  return (
    <span className="flex items-center gap-3">
      <span aria-hidden="true" className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${p ? 'bg-[#F2F7F6] text-[#027864]' : 'bg-red-50 text-red-400'}`}><Package className="w-4 h-4" /></span>
      {p ? <span className="font-medium text-gray-900">{p.nameEn}</span> : <span className="font-semibold text-red-700">Product not found</span>}
    </span>
  );
};

const ProductTable: React.FC<{
  op: BulkOp; rows: readonly BulkRow[]; states: Map<string, RowState>; allSelected: boolean; anySelectable: boolean;
  onSelectAll: (on: boolean) => void; onRow: (key: string, patch: Partial<BulkRow>) => void;
}> = ({ op, rows, states, allSelected, anySelectable, onSelectAll, onRow }) => {
  const meta = OPS[op];
  const tableRef = useRef<HTMLTableElement>(null);
  /** Enter moves to the next value (Shift+Enter to the previous one), as in a sheet. */
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement) || !e.target.dataset.cell) return;
    e.preventDefault();
    const cells = [...(tableRef.current?.querySelectorAll<HTMLInputElement>('input[data-cell]:not(:disabled)') ?? [])];
    cells[cells.indexOf(e.target) + (e.shiftKey ? -1 : 1)]?.focus();
  };
  if (rows.length === 0) return <p role="status" className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-700">No products to show. Paste barcodes again.</p>;
  return (
    <div className="overflow-x-auto rounded-2xl border border-gray-200">
      <table ref={tableRef} onKeyDown={onKey} aria-label="Products to update" className="w-full min-w-[46rem] text-left text-sm">
        <thead className="bg-[#F5F8F7] text-xs font-semibold text-gray-600">
          <tr>
            <th className="pl-4 py-3 w-10">
              <input type="checkbox" aria-label="Select every product" checked={allSelected} disabled={!anySelectable} onChange={e => onSelectAll(e.target.checked)} className="w-4 h-4 accent-[#027864]" />
            </th>
            <th className="px-3 py-3">Barcode</th>
            <th className="px-3 py-3">Product</th>
            {op === 'offer' && <th className="px-3 py-3 text-right">Current price (QAR)</th>}
            <th className="px-3 py-3 text-right">{meta.current}</th>
            <th className="px-3 py-3">{meta.next}</th>
            <th className="px-3 py-3">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map(r => {
            const s = states.get(r.key)!;
            const p = productOf(r);
            const locked = lockedKinds.has(s.kind);
            const name = p?.nameEn ?? r.barcodeText;
            return (
              <tr key={r.key} data-testid="bulk-row" data-state={s.kind} className={s.kind === 'not_found' || s.kind === 'lookup_error' ? 'bg-red-50/40' : s.warning !== undefined ? 'bg-amber-50/70' : r.selected && !locked ? '' : 'bg-gray-50/60'}>
                <td className="pl-4 py-2.5">
                  <input
                    type="checkbox" aria-label={`Select ${name}`} checked={r.selected && !locked} disabled={locked || (op === 'block' && s.kind === 'unchanged')}
                    onChange={e => onRow(r.key, { selected: e.target.checked })} className="w-4 h-4 accent-[#027864]"
                  />
                </td>
                <td className="px-3 py-2.5 font-mono text-xs text-gray-900 whitespace-nowrap">{r.barcodeText}</td>
                <td className="px-3 py-2.5 min-w-[14rem]"><ProductCell row={r} /></td>
                {op === 'offer' && <td className="px-3 py-2.5 text-right font-mono text-gray-900 whitespace-nowrap" data-testid="current-price">{p ? normalPriceText(p) : '—'}</td>}
                <td className="px-3 py-2.5 text-right font-mono text-gray-700 whitespace-nowrap" data-testid="current-value">{p ? currentOf(op, p).text : '—'}</td>
                <td className="px-3 py-2.5">
                  {!p ? <span className="text-gray-400">—</span>
                    : op === 'block' ? (
                      <span className="text-xs font-semibold text-gray-800">{s.kind === 'ready' ? (p.isBlocked ? 'Not blocked' : 'Blocked') : currentOf(op, p).text}</span>
                    ) : (
                      <input
                        data-cell value={r.value} disabled={s.kind === 'ineligible' || !r.selected}
                        inputMode={op === 'stock' ? 'numeric' : 'decimal'} aria-label={`${meta.next} for ${p.nameEn}`} aria-invalid={s.kind === 'invalid'}
                        placeholder={op === 'offer' ? 'Offer price' : undefined}
                        onChange={e => onRow(r.key, { value: e.target.value })}
                        className={`h-9 w-32 px-3 rounded-xl border bg-white font-mono text-sm disabled:bg-gray-50 disabled:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#027864]/30 ${s.kind === 'invalid' ? 'border-red-400' : s.warning !== undefined ? 'border-amber-500' : 'border-gray-300'}`}
                      />
                    )}
                </td>
                <td className="px-3 py-2.5"><StatusBadge state={s} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

// ───────── Step 3 ─────────

const Stat: React.FC<{ label: string; value: number; testId: string; tone?: string }> = ({ label, value, testId, tone = 'text-gray-900' }) => (
  <div className="rounded-2xl border border-gray-200 bg-[#FAFCFB] p-4">
    <div className="text-xs text-gray-500">{label}</div>
    <div data-testid={testId} className={`mt-1 text-2xl font-bold ${tone}`}>{count(value)}</div>
  </div>
);

const EXCLUDED_KINDS: RowState['kind'][] = ['not_found', 'lookup_error', 'ineligible', 'invalid', 'empty', 'unchanged', 'unselected'];

const ConfirmStep: React.FC<{
  op: BulkOp; t: ReturnType<typeof tally>; rows: readonly BulkRow[]; states: Map<string, RowState>; ready: readonly ReadyRow[];
  check: { state: 'idle' | 'loading' | 'ok' | 'error'; offer?: BulkOfferPreview; block?: BlockPreview; error?: string };
  offerRejected: Map<string, string>; blockMode: BlockMode; blockReason: ProductBlockReason | ''; marketplaces: readonly string[];
  applying: { done: number; total: number } | null; applyError?: string; warnAbovePercent?: number;
}> = ({ op, t, rows, states, ready, check, offerRejected, blockMode, blockReason, marketplaces, applying, applyError, warnAbovePercent }) => {
  const excluded = rows.filter(r => EXCLUDED_KINDS.includes(states.get(r.key)!.kind));
  // Rows that cannot take the operation are shown unticked: they are not counted as selected.
  const selected = rows.filter(r => r.selected && productOf(r) && !lockedKinds.has(states.get(r.key)!.kind)).length;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Stat label="Products selected" value={selected} testId="review-selected" />
        <Stat label={op === 'block' ? 'Will change status' : 'Values that change'} value={t.ready - offerRejected.size} testId="review-changes" tone="text-[#027864]" />
        <Stat label="Left out of the update" value={t.excluded + offerRejected.size} testId="review-excluded" tone={t.excluded ? 'text-amber-700' : 'text-gray-900'} />
      </div>

      <section aria-label="Marketplace impact" className="rounded-2xl border border-[#BFE8DA] bg-[#F2FAF7] px-4 py-3 text-xs text-gray-700 space-y-1">
        <p className="font-semibold text-gray-900">Marketplace impact</p>
        {op === 'price' && <p data-testid="impact-text">{`Each new price becomes the product's own price and applies on every marketplace${marketplaces.length ? `: ${namesText(marketplaces)}` : ''}. A price that someone changed after you pasted is not overwritten; it is reported below.`}</p>}
        {op === 'stock' && <p data-testid="impact-text">The catalogue stock changes for every marketplace file. The ERP stock is kept as it is.</p>}
        {op === 'offer' && <p data-testid="impact-text">Offers apply on every marketplace for the dates you chose. A product with an offer gets the new one instead.</p>}
        {op === 'block' && <p data-testid="impact-text">{blockMode === 'block' ? `Blocked products leave the Dashboard, Review, comparisons and generated files. Reason: ${blockReason ? PRODUCT_BLOCK_REASON_LABELS[blockReason] : '—'}.` : 'Unblocked products come back in the Dashboard, Review, comparisons and generated files.'}</p>}
        {check.block && check.block.activeOffersToEnd > 0 && (
          <p data-testid="offers-to-end" className="font-semibold text-amber-800">{`${offersText(check.block.activeOffersToEnd)} on these products will end now. Unblocking does not bring them back.`}</p>
        )}
      </section>

      {check.state === 'loading' && <p role="status" className="flex items-center gap-2 text-xs text-gray-700"><Loader2 className="w-3.5 h-3.5 animate-spin text-[#027864]" aria-hidden="true" />Checking with the server…</p>}
      {check.state === 'error' && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">{`We could not check these changes: ${check.error} Nothing was changed.`}</p>}
      {check.block && check.block.alreadyBlocked + check.block.notFound > 0 && (
        <p className="text-xs text-gray-600">{`${count(check.block.alreadyBlocked)} already blocked, ${count(check.block.notFound)} not found.`}</p>
      )}
      {(t.invalid > 0 || offerRejected.size > 0) && (
        <p role="alert" data-testid="validation-errors" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          {[t.invalid > 0 && `${plural(t.invalid, 'row')} with an invalid value ${t.invalid === 1 ? 'is' : 'are'} left out. Go back to fix ${t.invalid === 1 ? 'it' : 'them'}.`,
            offerRejected.size > 0 && `${plural(offerRejected.size, 'row')} rejected by the server check ${offerRejected.size === 1 ? 'is' : 'are'} left out.`].filter(Boolean).join(' ')}
        </p>
      )}
      {op === 'price' && warnAbovePercent !== undefined && t.warned > 0 && <WarnBanner count={t.warned} percent={warnAbovePercent} />}
      {applying && <p role="status" className="text-xs text-gray-700">{`Applying… ${count(applying.done)} of ${count(applying.total)}. Keep this window open.`}</p>}
      {applyError && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">{applyError}</p>}

      <section aria-label="Changes">
        <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Changes</h3>
        <div className="mt-2 max-h-72 overflow-y-auto rounded-2xl border border-gray-200">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-[#F5F8F7] text-xs font-semibold text-gray-600">
              <tr><th className="px-4 py-2">Barcode</th><th className="px-3 py-2">Product</th><th className="px-3 py-2 text-right">Old</th><th className="px-3 py-2 text-right">New</th>{op === 'price' && <th className="px-3 py-2 text-right">Change</th>}</tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {ready.map(r => {
                const rejected = offerRejected.get(r.product.id);
                const warning = states.get(r.key)?.warning;
                const pct = op === 'price' ? pricePercentChange(r.product.marketplacePrice?.price, r.value!) : null;
                return (
                  <tr key={r.key} data-testid="change-row" data-warning={warning !== undefined || undefined} className={rejected ? 'opacity-60' : warning !== undefined ? 'bg-amber-50' : ''}>
                    <td className="px-4 py-2 font-mono text-xs">{r.product.barcode}</td>
                    <td className="px-3 py-2">{r.product.nameEn}{rejected && <span className="block text-xs text-red-700">{rejected}</span>}</td>
                    <td className="px-3 py-2 text-right font-mono text-gray-500">{currentOf(op, r.product).text}</td>
                    <td className="px-3 py-2 text-right font-mono font-semibold text-gray-900">
                      {op === 'block' ? (blockMode === 'block' ? 'Blocked' : 'Not blocked') : valueText(op, r.value!)}
                    </td>
                    {op === 'price' && (
                      <td className={`px-3 py-2 text-right font-mono whitespace-nowrap ${warning !== undefined ? 'font-bold text-amber-800' : 'text-gray-600'}`}>
                        {warning !== undefined && <AlertTriangle className="inline w-3.5 h-3.5 mr-1 -mt-0.5 text-amber-600" aria-label="Over the warning threshold" />}
                        {pct === null ? (warning ?? '—') : percentText(pct)}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {excluded.length > 0 && (
        <details className="rounded-2xl border border-gray-200 px-4 py-3">
          <summary className="cursor-pointer text-xs font-semibold text-gray-700">{`${plural(excluded.length, 'row')} left out of the update`}</summary>
          <ul data-testid="excluded-list" className="mt-2 divide-y divide-gray-100 text-xs">
            {excluded.map(r => (
              <li key={r.key} className="flex justify-between gap-3 py-1.5">
                <span><span className="font-mono">{r.barcodeText}</span>{productOf(r) ? ` · ${productOf(r)!.nameEn}` : ''}</span>
                <span className="text-gray-600">{states.get(r.key)!.message}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
};

// ───────── Done ─────────

const DoneStep: React.FC<{
  op: BulkOp; rows: readonly BulkRow[]; outcomes: Map<string, RowOutcome>; counts: { updated: number; unchanged: number; failed: number };
  blockSummary: BlockSummary | null; blockMode: BlockMode;
}> = ({ op, rows, outcomes, counts, blockSummary, blockMode }) => {
  const failed = rows.filter(r => outcomes.get(r.key)?.outcome === 'failed');
  const updated = blockSummary ? [] : rows.filter(r => outcomes.get(r.key)?.outcome === 'updated');
  const what = op === 'block' ? (blockMode === 'block' ? 'blocked' : 'unblocked') : 'updated';
  const allGood = counts.failed === 0 && counts.updated > 0;
  return (
    <div role="status" aria-label="Result" className="space-y-4">
      <div className="flex items-start gap-3">
        {allGood ? <CheckCircle2 className="w-8 h-8 shrink-0 text-[#027864]" aria-hidden="true" /> : <AlertTriangle className="w-8 h-8 shrink-0 text-amber-600" aria-hidden="true" />}
        <div>
          <p data-testid="done-title" className="text-lg font-bold text-gray-900">
            {counts.updated === 0 ? `No product was ${what}` : counts.failed > 0 ? `${plural(counts.updated, 'product')} ${what}, ${count(counts.failed)} failed` : `${plural(counts.updated, 'product')} ${what}`}
          </p>
          <p data-testid="done-counts" className="text-xs text-gray-600">
            {blockSummary
              ? `${count(blockSummary.changed)} ${what} · ${count(blockSummary.already)} already ${what === 'blocked' ? 'blocked' : 'not blocked'}${blockSummary.notFound ? ` · ${count(blockSummary.notFound)} no longer found` : ''}${blockSummary.offersEnded ? ` · ${offersText(blockSummary.offersEnded)} ended` : ''}`
              : `${count(counts.updated)} ${what} · ${count(counts.unchanged)} already had this value · ${count(counts.failed)} failed`}
          </p>
        </div>
      </div>
      {failed.length > 0 && (
        <section aria-label="Failed products" className="rounded-2xl border border-red-200">
          <h3 className="px-4 pt-3 text-xs font-bold uppercase tracking-wider text-red-700">Not updated</h3>
          <ul className="divide-y divide-red-100 px-4 py-1 text-xs">
            {failed.map(r => (
              <li key={r.key} data-testid="failed-row" className="flex flex-wrap justify-between gap-3 py-2">
                <span><span className="font-mono">{r.barcodeText}</span>{` · ${productOf(r)?.nameEn ?? ''}`}</span>
                <span className="text-red-700">{outcomes.get(r.key)!.message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {updated.length > 0 && (
        <details className="rounded-2xl border border-gray-200 px-4 py-3">
          <summary className="cursor-pointer text-xs font-semibold text-gray-700">{`${plural(updated.length, 'product')} ${what}`}</summary>
          <ul className="mt-2 divide-y divide-gray-100 text-xs">
            {updated.map(r => (
              <li key={r.key} className="flex justify-between gap-3 py-1.5">
                <span><span className="font-mono">{r.barcodeText}</span>{` · ${productOf(r)?.nameEn ?? ''}`}</span>
                {outcomes.get(r.key)!.message && <span className="text-gray-600">{outcomes.get(r.key)!.message}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {(op === 'price' || op === 'offer' || op === 'block') && counts.updated > 0 && (
        <p className="text-xs text-gray-500">The Dashboard and Review update after the next comparison, in a few seconds.</p>
      )}
    </div>
  );
};


