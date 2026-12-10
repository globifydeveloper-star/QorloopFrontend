import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProductItem } from '../../../api/products';
import {
  BULK_BARCODES_MAX, fillSelected, initialValue, lookupBarcode, normalizeBarcode, parseBarcodes, rowState, tally, type BulkRow, type RowContext,
} from '../barcodeBulk';

const prod = (id: string, over: Partial<ProductItem> = {}): ProductItem => ({
  id, barcode: id, sku: null, nameEn: `Product ${id}`, nameAr: null, brand: null, erpCategory: null, categoryId: null, subcategoryId: null,
  erpPrice: 9, erpStock: 5, catalogueStock: 5, status: 'active', inLatestErpFile: true, updatedAt: '2026-11-01T00:00:00Z',
  marketplacePrice: { price: 30, source: 'default' }, normalPrice: 30, isBlocked: false, ...over,
});
const row = (p: ProductItem | null, value = '', selected = true): BulkRow => ({
  key: p?.barcode ?? 'x', barcodeText: p?.barcode ?? 'x', lookup: p ? { kind: 'found', product: p } : { kind: 'not_found' }, selected, value,
});
const CTX: RowContext = { hasMarketplace: true, today: '2026-12-07', offerStart: '2026-12-07', offerEnd: '2026-12-31', blockMode: 'block' };

describe('normalizeBarcode (the backend rule)', () => {
  it('trims, drops an Excel ".0", non-digits and leading zeros', () => {
    expect(normalizeBarcode(' 06686 ')).toBe('6686');
    expect(normalizeBarcode('6686.0')).toBe('6686');
    expect(normalizeBarcode('06281-000 123')).toBe('6281000123');
    expect(normalizeBarcode('000')).toBe('');
  });
});

describe('parseBarcodes', () => {
  it('reads one barcode per line, skipping empty rows and spaces, keeping the pasted order', () => {
    const p = parseBarcodes('6686\n\n  6538  \r\n6521\n');
    expect(p.entries.map(e => e.barcode)).toEqual(['6686', '6538', '6521']);
    expect(p).toMatchObject({ detected: 3, duplicates: 0, invalid: [], overLimit: 0, firstColumnOnly: false });
  });

  it('removes duplicates, also when they are written differently (leading zero, Excel ".0")', () => {
    const p = parseBarcodes('6686\n6538\n06686\n6686.0\n6538');
    expect(p.entries.map(e => e.text)).toEqual(['6686', '6538']);
    expect(p.duplicates).toBe(3);
  });

  it('reads a single Excel row (tab-separated), commas and semicolons', () => {
    expect(parseBarcodes('6686\t6538\t6521').entries.map(e => e.barcode)).toEqual(['6686', '6538', '6521']);
    expect(parseBarcodes('6686, 6538;6521').entries.map(e => e.barcode)).toEqual(['6686', '6538', '6521']);
  });

  it('with several columns of several rows, reads only the first column (no name or price becomes a barcode)', () => {
    const p = parseBarcodes('6686\tRoyal Canin 400g\t30.00\n6538\tCat Harness\t121.00\n');
    expect(p.entries.map(e => e.barcode)).toEqual(['6686', '6538']);
    expect(p.firstColumnOnly).toBe(true);
    expect(p.invalid).toEqual([]);
  });

  it('lists what is not a barcode instead of dropping it silently (a header, letters)', () => {
    const p = parseBarcodes('Barcode\n6686\nABC12\n0000');
    expect(p.entries.map(e => e.barcode)).toEqual(['6686']);
    expect(p.invalid).toEqual(['Barcode', 'ABC12', '0000']);
    expect(p.detected).toBe(4);
  });

  it(`loads at most ${BULK_BARCODES_MAX} and counts the rest`, () => {
    const p = parseBarcodes(Array.from({ length: BULK_BARCODES_MAX + 3 }, (_, i) => String(1000 + i)).join('\n'));
    expect(p.entries).toHaveLength(BULK_BARCODES_MAX);
    expect(p.overLimit).toBe(3);
  });
});

describe('parseBarcodes with values (price, stock, offer)', () => {
  const W = { withValues: true };

  it('reads "barcode ⇥ value" rows copied from Excel', () => {
    const p = parseBarcodes('6686\t30.00\n6538\t121.5\n', W);
    expect(p.entries).toEqual([{ text: '6686', barcode: '6686', value: '30.00' }, { text: '6538', barcode: '6538', value: '121.5' }]);
    expect(p).toMatchObject({ withValue: 2, firstColumnOnly: false, invalid: [] });
  });

  it('takes the first number after the barcode, skipping a name column', () => {
    const p = parseBarcodes('6686\tRoyal Canin 400g\t30.00\n6538\tCat Harness\t1,250.00\n', W);
    expect(p.entries.map(e => e.value)).toEqual(['30.00', '1250.00']);
  });

  it('reads "barcode, value" and "barcode value" typed per line, and a currency before the value', () => {
    expect(parseBarcodes('6686, 30\n6538 12.5\n6521;QAR 9', W).entries.map(e => [e.barcode, e.value]))
      .toEqual([['6686', '30'], ['6538', '12.5'], ['6521', '9']]);
  });

  it('mixes rows with and without a value; a header row is listed as not a barcode', () => {
    const p = parseBarcodes('Barcode\tPrice\n6686\t30\n6538\n', W);
    expect(p.entries).toEqual([{ text: '6686', barcode: '6686', value: '30' }, { text: '6538', barcode: '6538' }]);
    expect(p.invalid).toEqual(['Barcode']);
    expect(p.withValue).toBe(1);
  });

  it('keeps the first value of a barcode pasted twice and counts a different second value', () => {
    const p = parseBarcodes('6686\t30\n06686\t35\n6538\t9\n6538\t9.00', W);
    expect(p.entries.map(e => e.value)).toEqual(['30', '9']);
    expect(p).toMatchObject({ duplicates: 2, conflicts: 1 });
  });

  it('still reads a single column, or a single Excel row of barcodes, as barcodes only', () => {
    expect(parseBarcodes('6686\n6538', W).entries.map(e => e.value)).toEqual([undefined, undefined]);
    expect(parseBarcodes('6686\t6538\t6521', W).entries.map(e => e.barcode)).toEqual(['6686', '6538', '6521']);
  });
});

describe('initialValue with a pasted value', () => {
  it('starts the row with the pasted value, except for block', () => {
    expect(initialValue('price', prod('1'), '25')).toBe('25');
    expect(initialValue('stock', prod('1'))).toBe('5');
    expect(initialValue('stock', prod('1'), '12')).toBe('12');
    expect(initialValue('block', prod('1'), '25')).toBe('');
    expect(initialValue('price', undefined, '25')).toBe('');
  });
});

describe('lookupBarcode', () => {
  afterEach(() => vi.unstubAllGlobals());
  const page = (items: ProductItem[], nextCursor: string | null = null) =>
    new Response(JSON.stringify({ data: { items, nextCursor, counts: { all: items.length, active: 0, inactive: 0, new: 0, missing: 0 } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  it('asks for the store\'s products with blocked ones included, and takes only an exact match (the search is a prefix)', async () => {
    const fetchMock = vi.fn(async () => page([prod('66861'), prod('6686')]));
    vi.stubGlobal('fetch', fetchMock);
    const r = await lookupBarcode('6686');
    expect(r).toMatchObject({ kind: 'found', product: { id: '6686' } });
    const url = new URL(String((fetchMock.mock.calls[0] as unknown[])[0]), 'http://x');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: '6686', tab: 'all', blocked: 'include', limit: '200' });
  });

  it('a prefix-only match is "not found"; a further page is read before saying so', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page([prod('66861')], 'next'))
      .mockResolvedValueOnce(page([prod('66862')]));
    vi.stubGlobal('fetch', fetchMock);
    expect(await lookupBarcode('6686')).toEqual({ kind: 'not_found' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('rowState', () => {
  it('price: unchanged, ready, invalid and empty values', () => {
    const p = prod('6686');
    expect(rowState('price', row(p, '30.00'), CTX)).toMatchObject({ kind: 'unchanged', message: 'No change' });
    expect(rowState('price', row(p, '32.5'), CTX)).toMatchObject({ kind: 'ready', value: 32.5 });
    expect(rowState('price', row(p, 'abc'), CTX)).toMatchObject({ kind: 'invalid', message: 'Enter a number' });
    expect(rowState('price', row(p, '0'), CTX).kind).toBe('invalid');
    expect(rowState('price', row(p, '1.2345'), CTX)).toMatchObject({ kind: 'invalid', message: 'Use at most 3 decimal places' });
    expect(rowState('price', row(p, ' '), CTX)).toMatchObject({ kind: 'empty', message: 'Enter a new price' });
    expect(rowState('price', row(p, '40', false), CTX)).toMatchObject({ kind: 'unselected' });
  });

  it('price: an inactive, new, blocked or offer-priced product is not eligible; a missing barcode is "Product not found"', () => {
    expect(rowState('price', row(prod('1', { status: 'inactive' }), '5'), CTX)).toMatchObject({ kind: 'ineligible', message: 'Product is inactive: activate it first.' });
    expect(rowState('price', row(prod('1', { status: 'new' }), '5'), CTX)).toMatchObject({ kind: 'ineligible' });
    expect(rowState('price', row(prod('1', { isBlocked: true }), '5'), CTX)).toMatchObject({ kind: 'ineligible', message: 'Product is blocked. Unblock it first.' });
    expect(rowState('price', row(prod('1', { marketplacePrice: { price: 20, source: 'offer' } }), '5'), CTX).message).toMatch(/offer is running/);
    expect(rowState('price', row(prod('1'), '5'), { ...CTX, hasMarketplace: false }).kind).toBe('ineligible');
    expect(rowState('price', row(null), CTX)).toEqual({ kind: 'not_found', message: 'Product not found' });
  });

  it('stock: whole numbers of 0 or more only; any status, but not blocked', () => {
    const p = prod('1', { status: 'inactive', catalogueStock: 5 });
    expect(rowState('stock', row(p, '5'), CTX).kind).toBe('unchanged');
    expect(rowState('stock', row(p, '0'), CTX)).toMatchObject({ kind: 'ready', value: 0 });
    expect(rowState('stock', row(p, '-3'), CTX)).toMatchObject({ kind: 'invalid', message: 'Enter a whole number of 0 or more' });
    expect(rowState('stock', row(p, '1.5'), CTX).kind).toBe('invalid');
    expect(rowState('stock', row(prod('2', { isBlocked: true }), '3'), CTX).kind).toBe('ineligible');
  });

  it('offer: the Bulk offer checks (below the normal price, an end date)', () => {
    const p = prod('1', { normalPrice: 30 });
    expect(rowState('offer', row(p, '25'), CTX)).toMatchObject({ kind: 'ready', value: 25 });
    expect(rowState('offer', row(p, '30'), CTX).message).toMatch(/below the normal price/);
    expect(rowState('offer', row(p, '25'), { ...CTX, offerEnd: '' })).toMatchObject({ kind: 'invalid', message: 'Enter an end date' });
    expect(rowState('offer', row(p, ''), CTX)).toMatchObject({ kind: 'empty', message: 'Enter a promo price' });
  });

  it('block / unblock: a product already in that state is "No change"', () => {
    expect(rowState('block', row(prod('1')), CTX)).toMatchObject({ kind: 'ready', message: 'Will be blocked' });
    expect(rowState('block', row(prod('1', { isBlocked: true })), CTX)).toMatchObject({ kind: 'unchanged', message: 'Already blocked' });
    expect(rowState('block', row(prod('1', { isBlocked: true })), { ...CTX, blockMode: 'unblock' })).toMatchObject({ kind: 'ready', message: 'Will be unblocked' });
  });
});

describe('tally and fillSelected', () => {
  it('counts found, not found and excluded rows', () => {
    const rows = [row(prod('1'), '35'), row(prod('2'), '30'), row(null), row(prod('3', { status: 'inactive' }), '9')];
    expect(tally(rows.map(r => rowState('price', r, CTX)))).toMatchObject({ rows: 4, found: 3, notFound: 1, ready: 1, unchanged: 1, ineligible: 1, excluded: 3 });
  });

  it('"Set every selected row" fills only selected rows that can take the operation', () => {
    const rows = [row(prod('1'), '30'), row(prod('2'), '30', false), row(prod('3', { status: 'inactive' }), '30'), row(null)];
    expect(fillSelected('price', rows, ' 45 ', CTX).map(r => r.value)).toEqual(['45', '30', '30', '']);
  });
});
