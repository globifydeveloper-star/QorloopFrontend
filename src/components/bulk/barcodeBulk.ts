import { productsApi, type ProductItem } from '../../api/products';
import { readStock } from '../stock/stockLogic';
import { PRICE, count, priceText, readNumber } from '../pricing/priceChange';
import { normalPriceOf, rowProblems, type OfferRow } from '../pricing/offerTable';
import { movesMoreThan, percentText } from '../pricing/bulkChange';

/**
 * Pure helpers of the barcode bulk update ("Copy → Paste → Review → Edit → Apply"): barcodes pasted from an ERP sheet
 * read and cleaned, looked up in the store's own catalogue, and one row per barcode checked before anything is sent.
 * Every bulk operation (price, stock, offer, block / unblock) uses the same rows; only the value column differs.
 */

export type BulkOp = 'price' | 'stock' | 'offer' | 'block';

/**
 * Barcodes one paste may hold: the per-request id limit every bulk API shares (bulk price, stock, offers, block: 500).
 * More are reported, never silently dropped.
 */
export const BULK_BARCODES_MAX = 500;
/** Barcodes looked up at once. */
export const LOOKUP_CONCURRENCY = 6;
/** Pages of 200 read for one barcode before giving up (a short code can prefix many longer ones). */
const LOOKUP_PAGES_MAX = 5;
const LOOKUP_PAGE_SIZE = 200;
/** Longest barcode accepted (GTIN-14 plus room for internal codes); longer text is not a barcode. */
const BARCODE_DIGITS_MAX = 30;

/**
 * The backend's barcode normalisation (core barcode.ts, business rules 5.5): trim, drop a trailing ".0" (Excel numbers),
 * drop non-digits and leading zeros. '' when nothing usable is left. Matching uses it on both sides.
 */
export function normalizeBarcode(raw: string): string {
  return raw.trim().replace(/\.0+$/, '').replace(/[^0-9]/g, '').replace(/^0+/, '');
}

export interface PastedBarcode {
  /** As pasted, trimmed (shown in the table). */
  text: string;
  /** Normalised: what is matched and de-duplicated. */
  barcode: string;
  /** The new value pasted on the same line of the values column (price, stock or offer price); undefined when none. */
  value?: string;
}

export interface ParsedBarcodes {
  /** Unique valid barcodes in pasted order, at most BULK_BARCODES_MAX. */
  entries: PastedBarcode[];
  /** Non-empty values found in the paste. */
  detected: number;
  /** Repeats of a barcode already in the list, removed. */
  duplicates: number;
  /** Values that are not barcodes (letters, a header such as "Barcode"), as pasted. */
  invalid: string[];
  /** Unique valid barcodes beyond BULK_BARCODES_MAX, not loaded. */
  overLimit: number;
  /** Several columns were copied: only the first one was read. */
  firstColumnOnly: boolean;
  /** Barcodes that got a value from the pasted values column. */
  withValue: number;
  /** A barcode pasted again with a different value: the first value is kept. */
  conflicts: number;
  /** Lines in each pasted column (values: 0 when none pasted); they are matched line by line. */
  barcodeLines: number;
  valueLines: number;
}

/**
 * A pasted cell read as a number for the value column: "25", "25.50", "1,250.00", "QAR 30" (currency and spaces
 * dropped). undefined when the cell is not a number (a product name, a header).
 */
export function readPastedValue(cell: string): string | undefined {
  const t = cell.trim().replace(/^(qar|qr)\.?\s*/i, '').replace(/\s*(qar|qr)\.?$/i, '').replace(/\s/g, '');
  if (/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return t.replace(/,/g, '');
  if (/^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(t)) return t;
  return undefined;
}

/** Lines of a pasted column, trailing empty lines dropped; empty lines inside are kept so the lines stay aligned. */
function columnLines(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines;
}

/**
 * The cells of one pasted column, in order: one per line (the first cell of a line copied with several columns, '' for
 * an empty line), or, when a single line was pasted (an Excel row), each cell of it.
 */
function columnCells(text: string, split: RegExp): string[] {
  const lines = columnLines(text);
  if (lines.length === 1) return lines[0].split(split).map(c => c.trim()).filter(Boolean);
  return lines.map(l => l.split('\t').map(c => c.trim()).find(Boolean) ?? '');
}

/**
 * Barcodes from pasted text: Excel cells (one column or one row), lines, or values separated by commas, semicolons,
 * spaces or tabs. When several rows of several columns are pasted, only the first filled cell of each row is read
 * (the barcode column), so a copied name or price column never turns into barcodes. Empty values are skipped,
 * spaces trimmed, repeats removed and text that is not a barcode listed.
 *
 * values (price, stock, offer): a second column pasted on its own, matched to the barcodes line by line: the value on
 * line 3 goes to the barcode on line 3. A value that is not a number is kept as typed, so its row shows it as invalid;
 * an empty line leaves that barcode at today's value.
 */
export function parseBarcodes(text: string, values = ''): ParsedBarcodes {
  const lines = text.split(/\r\n|\r|\n/).filter(l => l.trim());
  const cellsOf = (l: string) => l.split('\t').map(c => c.trim()).filter(Boolean);
  const firstColumnOnly = lines.length > 1 && lines.some(l => cellsOf(l).length > 1);
  const withValues = values.trim() !== '';

  let rows: { cell: string; value?: string }[];
  let barcodeLines: number;
  let valueLines = 0;
  if (withValues) {
    // Line by line, so each value lands on the barcode pasted on the same line.
    const barcodes = columnCells(text, /[\t,;]+|\s+/);
    const vals = columnCells(values, /[\t;]+|\s+/);
    barcodeLines = barcodes.length;
    valueLines = vals.length;
    rows = barcodes.map((cell, i) => {
      const v = vals[i]?.trim();
      return { cell, value: v ? readPastedValue(v) ?? v : undefined };
    }).filter(r => r.cell);
  } else {
    rows = (firstColumnOnly
      ? lines.map(l => cellsOf(l)[0]).filter((c): c is string => Boolean(c))
      : text.split(/[\s,;]+/).map(t => t.trim()).filter(Boolean)
    ).map(cell => ({ cell }));
    barcodeLines = rows.length;
  }

  const seen = new Map<string, string | undefined>();
  const entries: PastedBarcode[] = [];
  const invalid: string[] = [];
  let duplicates = 0;
  let conflicts = 0;
  let overLimit = 0;
  for (const { cell: t, value } of rows) {
    // The backend reads a search as a barcode only when it holds digits, spaces, dashes and dots ("06281 000.0").
    const barcode = /^[\d\s.-]+$/.test(t) ? normalizeBarcode(t) : '';
    if (!barcode || barcode.length > BARCODE_DIGITS_MAX) { invalid.push(t); continue; }
    if (seen.has(barcode)) {
      duplicates++;
      const kept = seen.get(barcode);
      if (value !== undefined && kept !== undefined && value !== kept && Number(value) !== Number(kept)) conflicts++;
      continue;
    }
    seen.set(barcode, value);
    if (entries.length >= BULK_BARCODES_MAX) { overLimit++; continue; }
    entries.push(value === undefined ? { text: t, barcode } : { text: t, barcode, value });
  }
  const withValue = entries.filter(e => e.value !== undefined).length;
  return { entries, detected: rows.length, duplicates, invalid, overLimit, firstColumnOnly, withValue, conflicts, barcodeLines, valueLines };
}

// ───────── Lookup in the catalogue ─────────

export type LookupResult = { kind: 'found'; product: ProductItem } | { kind: 'not_found' } | { kind: 'error'; message: string };

/**
 * One barcode in the store's catalogue (GET /api/products: the signed-in store only, blocked products included so they
 * can be named). The search matches a barcode prefix and English names, so only an exact normalised match counts.
 */
export async function lookupBarcode(barcode: string, signal?: AbortSignal): Promise<LookupResult> {
  let cursor: string | undefined;
  for (let page = 0; page < LOOKUP_PAGES_MAX; page++) {
    const p = await productsApi.list({ q: barcode, tab: 'all', blocked: 'include', limit: LOOKUP_PAGE_SIZE, cursor }, signal);
    const hit = p.items.find(i => normalizeBarcode(i.barcode) === barcode);
    if (hit) return { kind: 'found', product: hit };
    if (!p.nextCursor) return { kind: 'not_found' };
    cursor = p.nextCursor;
  }
  return { kind: 'error', message: 'Too many products start with this barcode to check it. Search for it in the catalogue instead.' };
}

/** Every barcode, a few at a time; onProgress after each. A failed lookup is reported on its row, not thrown. */
export async function lookupBarcodes(
  barcodes: readonly string[], opts: { signal?: AbortSignal; onProgress?: (done: number) => void; errorText: (e: unknown) => string },
): Promise<Map<string, LookupResult>> {
  const out = new Map<string, LookupResult>();
  let next = 0;
  const worker = async () => {
    while (next < barcodes.length) {
      const b = barcodes[next++];
      try {
        out.set(b, await lookupBarcode(b, opts.signal));
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        out.set(b, { kind: 'error', message: opts.errorText(e) });
      }
      opts.onProgress?.(out.size);
    }
  };
  await Promise.all(Array.from({ length: Math.min(LOOKUP_CONCURRENCY, barcodes.length) }, worker));
  return out;
}

// ───────── Rows ─────────

export interface BulkRow {
  /** Normalised barcode (unique in the table). */
  key: string;
  /** As pasted. */
  barcodeText: string;
  lookup: LookupResult;
  selected: boolean;
  /** The new value as typed (price, stock or promo price); unused for block / unblock. */
  value: string;
  /** The value pasted next to the barcode, if any: the row starts with it instead of today's value. */
  pasted?: string;
}

export type BlockMode = 'block' | 'unblock';

/** What the rows are checked against besides their own value. */
export interface RowContext {
  /** Price: a marketplace the price can be set on; without one no price can be changed. */
  hasMarketplace?: boolean;
  /** Offer: the dates every row gets (Qatar calendar days) and today. */
  offerStart?: string;
  offerEnd?: string;
  today?: string;
  blockMode?: BlockMode;
  /** Price: flag a ready row whose new price moves by more than this percent of today's price (undefined = no flag). */
  warnAbovePercent?: number;
}

const filsOf = (n: number) => Math.round(n * 1000);
export const productOf = (r: BulkRow): ProductItem | undefined => (r.lookup.kind === 'found' ? r.lookup.product : undefined);
export const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

/** The current catalogue stock: the owner value while an edit exists, else the ERP stock (older backends send none). */
export const currentStock = (p: ProductItem): number => p.catalogueStock ?? p.erpStock;

/** Why this product cannot take the operation at all, in plain words; undefined = it can. */
export function ineligibleReason(op: BulkOp, p: ProductItem, ctx: RowContext): string | undefined {
  if (op === 'block') return undefined;
  if (p.isBlocked) return 'Product is blocked. Unblock it first.';
  if (op === 'stock') return undefined;
  if (p.status !== 'active') return p.status === 'new' ? 'New product: activate it first.' : 'Product is inactive: activate it first.';
  if (op === 'price') {
    if (!ctx.hasMarketplace) return 'No marketplace is enabled to price it on.';
    if (!p.marketplacePrice) return 'Its price is not available here.';
    if (p.marketplacePrice.source === 'offer') return 'An offer is running. Change the offer, or wait until it ends.';
  }
  return undefined;
}

/** The value the "Current" column shows, and the number a new value is compared with (null when none). */
export function currentOf(op: BulkOp, p: ProductItem): { text: string; value: number | null } {
  switch (op) {
    case 'price': return p.marketplacePrice ? { text: priceText(p.marketplacePrice.price), value: p.marketplacePrice.price } : { text: '—', value: null };
    case 'stock': return { text: count(currentStock(p)), value: currentStock(p) };
    case 'offer': return { text: p.offer ? `${priceText(p.offer.price)}` : p.offer === null ? 'No offer' : '—', value: p.offer ? p.offer.price : null };
    case 'block': return { text: p.isBlocked ? 'Blocked' : 'Not blocked', value: null };
  }
}

/** Bulk offer's "Current price" column: the normal price (without an offer), which the offer price must be below. */
export function normalPriceText(p: ProductItem): string {
  const n = normalPriceOf(p);
  return n === null ? '—' : priceText(n);
}

/** The value a row starts with: today's price or stock (so a row nobody edits is "No change"), else empty. */
export function initialValue(op: BulkOp, p: ProductItem | undefined, pasted?: string): string {
  if (!p) return '';
  if (op !== 'block' && pasted !== undefined) return pasted;
  if (op === 'price' && p.marketplacePrice) return priceText(p.marketplacePrice.price);
  if (op === 'stock') return String(currentStock(p));
  return '';
}

/** Offer rows reuse the Bulk offer table's checks (offerTable.ts), with the shared dates. */
export function offerRowOf(p: ProductItem, value: string, ctx: RowContext): OfferRow {
  return {
    id: p.id, nameEn: p.nameEn, barcode: p.barcode, status: p.status, normalPrice: normalPriceOf(p), offer: p.offer,
    price: value, start: ctx.offerStart ?? '', end: ctx.offerEnd ?? '',
  };
}

export type RowStateKind = 'not_found' | 'lookup_error' | 'ineligible' | 'unselected' | 'empty' | 'invalid' | 'unchanged' | 'ready';
export interface RowState {
  kind: RowStateKind;
  message: string;
  /** The value to send (ready rows only). */
  value?: number;
  /**
   * Price, ready rows: the change as a percent of today's price ("+1,011.11%"), set only when it is over the warning
   * threshold. The row is still sent; the screen asks the user to check it.
   */
  warning?: string;
}

/** The change in percent of today's price, 2 decimals; null without a price above 0 today. */
export function pricePercentChange(from: number | undefined, to: number): number | null {
  if (from === undefined || !(filsOf(from) > 0)) return null;
  return Math.round(((filsOf(to) - filsOf(from)) / filsOf(from)) * 10_000) / 100;
}

const EMPTY: Record<Exclude<BulkOp, 'block'>, string> = { price: 'Enter a new price', stock: 'Enter a new stock', offer: 'Enter a promo price' };

/** Where a row stands: only "ready" rows are sent. */
export function rowState(op: BulkOp, r: BulkRow, ctx: RowContext): RowState {
  if (r.lookup.kind === 'not_found') return { kind: 'not_found', message: 'Product not found' };
  if (r.lookup.kind === 'error') return { kind: 'lookup_error', message: r.lookup.message };
  const p = r.lookup.product;
  const why = ineligibleReason(op, p, ctx);
  if (why) return { kind: 'ineligible', message: why };

  if (op === 'block') {
    const blocking = (ctx.blockMode ?? 'block') === 'block';
    if (Boolean(p.isBlocked) === blocking) return { kind: 'unchanged', message: blocking ? 'Already blocked' : 'Not blocked' };
    if (!r.selected) return { kind: 'unselected', message: 'Not selected' };
    return { kind: 'ready', message: blocking ? 'Will be blocked' : 'Will be unblocked' };
  }

  const t = r.value.trim();
  if (!r.selected) return { kind: 'unselected', message: 'Not selected' };
  if (!t) return { kind: 'empty', message: EMPTY[op] };

  if (op === 'price') {
    const read = readNumber(t, PRICE);
    if (read.error !== undefined) return { kind: 'invalid', message: read.error };
    if (p.marketplacePrice && filsOf(read.value) === filsOf(p.marketplacePrice.price)) return { kind: 'unchanged', message: 'No change' };
    const value = filsOf(read.value) / 1000;
    const from = p.marketplacePrice?.price;
    if (ctx.warnAbovePercent !== undefined && from !== undefined && movesMoreThan({ oldPrice: from, newPrice: value }, ctx.warnAbovePercent)) {
      const pct = pricePercentChange(from, value);
      const warning = pct === null ? 'from 0' : percentText(pct);
      return { kind: 'ready', message: `Check: ${warning}`, value, warning };
    }
    return { kind: 'ready', message: 'Ready', value };
  }
  if (op === 'stock') {
    const read = readStock(t);
    if (read.error !== undefined) return { kind: 'invalid', message: read.error };
    if (read.value === currentStock(p)) return { kind: 'unchanged', message: 'No change' };
    return { kind: 'ready', message: 'Ready', value: read.value };
  }
  // offer: the Bulk offer table's checks, minus "not active" (handled above).
  const problems = rowProblems(offerRowOf(p, t, ctx), ctx.today ?? '').filter(m => m !== 'Product is not active');
  if (problems.length) return { kind: 'invalid', message: problems[0] };
  return { kind: 'ready', message: 'Ready', value: filsOf(Number(t)) / 1000 };
}

/** Counts for the summary and the review step. */
export function tally(states: readonly RowState[]) {
  const by = (k: RowStateKind) => states.filter(s => s.kind === k).length;
  const ready = by('ready');
  return {
    rows: states.length,
    found: states.length - by('not_found') - by('lookup_error'),
    notFound: by('not_found'),
    lookupErrors: by('lookup_error'),
    ineligible: by('ineligible'),
    unselected: by('unselected'),
    empty: by('empty'),
    invalid: by('invalid'),
    unchanged: by('unchanged'),
    ready,
    /** Ready rows over the price-change warning threshold (still sent). */
    warned: states.filter(s => s.kind === 'ready' && s.warning !== undefined).length,
    /** Everything that will not be sent. */
    excluded: states.length - ready,
  };
}

/** The value typed in "Set all selected to" copied into every selected row that can take it. */
export function fillSelected(op: BulkOp, rows: readonly BulkRow[], value: string, ctx: RowContext): BulkRow[] {
  const v = value.trim();
  if (!v) return [...rows];
  return rows.map(r => {
    const p = productOf(r);
    return r.selected && p && !ineligibleReason(op, p, ctx) ? { ...r, value: v } : r;
  });
}

/** Text of a value as the review shows it. */
export function valueText(op: BulkOp, value: number): string {
  return op === 'stock' ? count(value) : priceText(value);
}

