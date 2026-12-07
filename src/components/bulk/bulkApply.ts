import { productsApi, type ProductBlockReason, type ProductItem } from '../../api/products';
import { pricingApi, type BulkOfferItem, type PricingMarketplaceId } from '../../api/pricing';
import { stockApi } from '../../api/stock';
import { ApiError, STEP_UP_CANCELLED, isStepUpRequired } from '../../api/client';
import { changeErrors, isStale, priceText } from '../pricing/priceChange';
import { stockErrors } from '../stock/stockLogic';
import { endOfQatarDay, readBulkOfferPreview, readBulkOfferResult, rejectText, startOfQatarDay } from '../pricing/offerTable';
import { catalogueErrorText } from '../catalogue/shared';
import { newIdempotencyKey } from '../pricing/bulkChange';
import { currentStock, type BlockMode } from './barcodeBulk';

/**
 * Sending the ready rows of a barcode bulk update with the APIs the rest of the app already uses, so every business
 * rule, permission, tenant check and activity entry stays the backend's:
 *   price  PUT /api/pricing/products/:id (the inline price edit: a fixed product price on every marketplace), one per row
 *   stock  PUT /api/products/:id/stock (the catalogue stock edit, with the values last shown), one per row
 *   offer  POST /api/pricing/offers/bulk/preview and /apply (one call, an outcome per row)
 *   block  POST /api/products/block/preview and /block, or /unblock (one call)
 * Row calls run a few at a time; each row gets its own outcome, so a partial failure is never reported as success.
 */

export type RowOutcome = { outcome: 'updated' | 'unchanged' | 'failed'; message?: string };
export interface ReadyRow { key: string; product: ProductItem; value?: number }

/** Row calls in flight at once. */
export const APPLY_CONCURRENCY = 4;

/** Runs `one` over every row, a few at a time, reporting each outcome as it lands. Never throws. */
export async function eachRow(
  rows: readonly ReadyRow[], one: (r: ReadyRow) => Promise<RowOutcome>, onRow: (key: string, o: RowOutcome) => void,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < rows.length) {
      const r = rows[next++];
      let o: RowOutcome;
      try { o = await one(r); } catch (e) { o = { outcome: 'failed', message: catalogueErrorText(e) }; }
      onRow(r.key, o);
    }
  };
  await Promise.all(Array.from({ length: Math.min(APPLY_CONCURRENCY, rows.length) }, worker));
}

const fils = (n: number) => Math.round(n * 1000);
const CHANGED_PRICE = (now: number) => `Its price changed to ${priceText(now)} QAR since you loaded it. Paste the barcode again to see it.`;

/**
 * One new price: the product is read again first, so a price someone else changed since the paste is refused instead of
 * overwritten, and the product rule version read then is sent (a change in between answers 409).
 */
export async function applyPrice(r: ReadyRow, marketplaceId: PricingMarketplaceId): Promise<RowOutcome> {
  const shown = r.product.marketplacePrice?.price;
  let d;
  try { d = await productsApi.get(r.product.id); } catch (e) { return { outcome: 'failed', message: changeErrors(e).general ?? 'Could not read the product.' }; }
  if (d.isBlocked) return { outcome: 'failed', message: 'Product was blocked meanwhile.' };
  if (d.status !== 'active') return { outcome: 'failed', message: 'Product is no longer active.' };
  if (d.marketplacePrice?.source === 'offer') return { outcome: 'failed', message: 'An offer started meanwhile; the price was not changed.' };
  if (d.marketplacePrice && shown !== undefined && fils(d.marketplacePrice.price) !== fils(shown)) {
    return { outcome: 'failed', message: CHANGED_PRICE(d.marketplacePrice.price) };
  }
  try {
    const res = await pricingApi.setInlinePrice(r.product.id, {
      marketplaceId, mode: 'fixed', value: r.value!, expectedRuleUpdatedAt: d.pricing ? d.pricing.productRule?.updatedAt ?? null : undefined,
    });
    if (!res.changed) return { outcome: 'unchanged', message: 'It already had this price.' };
    return { outcome: 'updated', message: fils(res.resolved.price) !== fils(r.value!) ? `Now ${priceText(res.resolved.price)} QAR after your pricing rules.` : undefined };
  } catch (e) {
    if (isStale(e)) return { outcome: 'failed', message: 'Someone changed this price meanwhile. Paste the barcode again to see the newest price.' };
    const err = changeErrors(e, ['value', 'marketplaceId']);
    return { outcome: 'failed', message: err.fields.value ?? err.fields.marketplaceId ?? err.general ?? 'Could not save.' };
  }
}

/** One new catalogue stock, sent with the stock last shown: 409 when either value moved. */
export async function applyStock(r: ReadyRow): Promise<RowOutcome> {
  try {
    const res = await stockApi.set(r.product.id, { stock: r.value!, expected: { erpStock: r.product.erpStock, catalogueStock: currentStock(r.product) } });
    return res.changed ? { outcome: 'updated' } : { outcome: 'unchanged', message: 'It already had this stock.' };
  } catch (e) {
    const err = stockErrors(e);
    if (err.stale) return { outcome: 'failed', message: 'Someone changed this stock meanwhile. Paste the barcode again to see the newest stock.' };
    return { outcome: 'failed', message: err.fields.stock ?? err.general ?? 'Could not save.' };
  }
}

// ───────── Offers: one call for every row ─────────

export function offerItems(rows: readonly ReadyRow[], start: string, end: string): BulkOfferItem[] {
  return rows.map(r => ({ productId: r.product.id, price: r.value!, ...(start ? { validFrom: startOfQatarDay(start) } : {}), validUntil: endOfQatarDay(end) }));
}

/** Plain words for an error of a whole bulk call (offers, block). */
export function bulkErrorText(e: unknown, what: 'offers' | 'block'): string {
  if (e instanceof ApiError) {
    if (isStepUpRequired(e)) return STEP_UP_CANCELLED;
    if (e.status === 404 && what === 'offers') return 'Bulk offers are not available on this server yet. Nothing was changed.';
    if (e.status === 404) return 'This server cannot block products yet. Nothing was changed.';
    if (e.status === 403) return what === 'offers' ? 'You do not have permission to set offers.' : 'You do not have permission to block or unblock products.';
    if (e.status === 409) return 'Some products changed since the check. Go back, then review again.';
  }
  return changeErrors(e).general ?? catalogueErrorText(e);
}

export async function previewOffers(items: BulkOfferItem[]) {
  return readBulkOfferPreview(await pricingApi.bulkOfferPreview({ items }));
}

/** Rejected rows of an offer preview, by product id. */
export const offerRejections = (p: ReturnType<typeof readBulkOfferPreview>) =>
  new Map(p.rows.filter(r => r.outcome === 'rejected').map(r => [r.productId, rejectText(r)]));

/**
 * Applies the offers once (the key is kept by the caller for every retry of the same review, so a lost answer is
 * replayed, never applied twice) and gives each row its outcome from the answer.
 */
export async function applyOffers(
  rows: readonly ReadyRow[], items: BulkOfferItem[], idempotencyKey: string, previewToken: string | undefined,
): Promise<{ outcomes: Map<string, RowOutcome>; replayed: boolean }> {
  const res = readBulkOfferResult(await pricingApi.bulkOfferApply({ items, idempotencyKey, ...(previewToken ? { previewToken } : {}) }));
  const byId = new Map(res.rows.map(x => [x.productId, x]));
  const outcomes = new Map<string, RowOutcome>();
  for (const r of rows) {
    const x = byId.get(r.product.id);
    if (x) outcomes.set(r.key, x.outcome === 'set' ? { outcome: 'updated' } : x.outcome === 'unchanged' ? { outcome: 'unchanged', message: 'It already had this offer.' } : { outcome: 'failed', message: rejectText(x) });
    // The answer has no row for it: say so rather than guess.
    else outcomes.set(r.key, res.rejected === 0 ? { outcome: 'updated' } : { outcome: 'failed', message: 'The server did not confirm this row. Check the product page.' });
  }
  return { outcomes, replayed: res.replayed };
}

// ───────── Block / unblock: one call for every row ─────────

/** The block and unblock answers have counts, not rows: the result screen shows them as they are. */
export interface BlockSummary { changed: number; already: number; notFound: number; offersEnded: number }

export const blockPreview = (rows: readonly ReadyRow[], reason: ProductBlockReason) =>
  productsApi.blockPreview({ productIds: rows.map(r => r.product.id), reason });

export async function applyBlock(
  mode: BlockMode, rows: readonly ReadyRow[], reason: ProductBlockReason | undefined, previewToken: string | undefined,
): Promise<{ outcomes: Map<string, RowOutcome>; summary: BlockSummary }> {
  const productIds = rows.map(r => r.product.id);
  // One call for every row: it succeeds or fails as a whole. Its answer has counts only (notFound is reported as a total).
  const all = (o: RowOutcome) => new Map(rows.map(r => [r.key, o]));
  if (mode === 'block') {
    const res = await productsApi.block({ productIds, reason: reason!, previewToken: previewToken! });
    return { outcomes: all({ outcome: 'updated' }), summary: { changed: res.blocked, already: res.alreadyBlocked, notFound: res.notFound, offersEnded: res.offersEnded } };
  }
  const res = await productsApi.unblock({ productIds });
  return { outcomes: all({ outcome: 'updated' }), summary: { changed: res.unblocked, already: res.notBlocked, notFound: res.notFound, offersEnded: 0 } };
}

export { newIdempotencyKey };
