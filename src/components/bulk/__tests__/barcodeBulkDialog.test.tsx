// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ProductDetail, ProductItem } from '../../../api/products';

const perms = new Set<string>();
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => ({ can: (p: string) => perms.has(p) }) }));
const app = { showToast: vi.fn(), openUploadModal: vi.fn(), navigate: vi.fn() };
vi.mock('../../../context/AppContext', () => ({ useApp: () => app }));

import { CatalogueView } from '../../views/CatalogueView';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown) => json(200, { data });
const fail = (status: number, message: string) => json(status, { error: { code: 'E', message } });
const method = (i?: RequestInit) => i?.method ?? 'GET';
const params = (u: string) => Object.fromEntries(new URL(u, 'http://x').searchParams);
const bodyOf = (c: unknown[]) => JSON.parse(String((c[1] as RequestInit).body));

const prod = (id: string, barcode: string, over: Partial<ProductItem> = {}): ProductItem => ({
  id, barcode, sku: null, nameEn: `Product ${id}`, nameAr: null, brand: null, erpCategory: null, categoryId: null, subcategoryId: null,
  erpPrice: 9, erpStock: 50, catalogueStock: 50, catalogueStockSource: 'erp', status: 'active', inLatestErpFile: true, updatedAt: '2026-11-01T00:00:00Z',
  marketplacePrice: { price: 30, source: 'default' }, normalPrice: 30, offer: null, isBlocked: false, ...over,
});
// 66861 starts with 6686: the search finds both, only the exact one may match.
const CATALOGUE = [
  prod('a', '6686', { nameEn: 'Royal Canin Cat Food 400g' }),
  prod('b', '6538', { nameEn: 'Breathable Cat Harness', marketplacePrice: { price: 121, source: 'default' }, normalPrice: 121, catalogueStock: 20 }),
  prod('c', '66861', { nameEn: 'Other Product' }),
  prod('d', '6521', { nameEn: 'Inactive Toy', status: 'inactive' }),
];
const SUMMARY = {
  reference: 'marketplace', computedAt: null,
  marketplaces: ['talabat', 'snoonu'].map(marketplaceId => ({ marketplaceId, hasData: true, stock: 0, price: 0, total: 0, listed: 0, notListed: 0, noData: 0, missingFromErp: 0, newCount: 0, lastUploadAt: null, stale: false })),
};
const detail = (p: ProductItem, over: Partial<ProductDetail> = {}): ProductDetail => ({
  ...p, size: null, erpActive: true, createdAt: p.updatedAt, category: null, subcategory: null, listings: [],
  arabicNameMissing: true, categoryMissing: true,
  pricing: { order: [], productRule: null, offer: null, chain: [], marketplaces: [] }, ...over,
});
const inline = (id: string, value: number) => ({
  productId: id, marketplaceId: 'talabat', erpPrice: 9, previous: { price: 30, source: 'default' }, resolved: { price: value, source: 'product' },
  rule: { mode: 'fixed', value, updatedAt: '2026-12-07T00:00:00Z' }, chain: [], marketplaces: [], changed: true,
});

type Handler = (url: string, init: RequestInit) => Response | Promise<Response> | undefined;
let handler: Handler;
let fetchMock: ReturnType<typeof vi.fn>;
const calls = (pred: (u: string, m: string) => boolean) => fetchMock.mock.calls.filter(([u, i]) => pred(String(u), method(i as RequestInit)));
const isLookup = (u: string, m: string) => m === 'GET' && u.startsWith('/api/products?') && params(u).blocked === 'include';

beforeEach(() => {
  vi.stubEnv('VITE_REAL_CATALOGUE', 'true');
  vi.stubEnv('VITE_REAL_PRICING', 'true');
  perms.clear();
  ['products.view', 'pricing.view', 'pricing.edit', 'catalogue.stock_edit', 'products.block'].forEach(p => perms.add(p));
  app.showToast.mockClear();
  handler = () => undefined;
  fetchMock = vi.fn(async (u: string, i: RequestInit = {}) => {
    const url = String(u);
    const r = await handler(url, i);
    if (r) return r;
    if (method(i) === 'GET' && url.startsWith('/api/products?')) {
      const q = params(url).q ?? '';
      const items = CATALOGUE.filter(p => !q || p.barcode.startsWith(q) || p.nameEn.toLowerCase().includes(q.toLowerCase()));
      return ok({ items, nextCursor: null, counts: { all: items.length, active: items.length, inactive: 0, new: 0, missing: 0, blocked: 0 } });
    }
    if (url === '/api/recon/summary') return ok(SUMMARY);
    if (url === '/api/categories') return ok([]);
    return fail(404, 'not mocked');
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function renderCatalogue() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const spy = vi.spyOn(qc, 'invalidateQueries');
  render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={['/catalogue']}><CatalogueView /></MemoryRouter></QueryClientProvider>);
  return spy;
}
async function open(item: string, title: string) {
  renderCatalogue();
  await screen.findByText('Royal Canin Cat Food 400g');
  fireEvent.click(screen.getByRole('button', { name: 'Bulk actions' }));
  fireEvent.click(screen.getByRole('button', { name: item }));
  return within(screen.getByRole('dialog', { name: title }));
}
const pasteBarcodes = (d: ReturnType<typeof within>, text: string) =>
  fireEvent.paste(d.getByRole('textbox', { name: 'Barcodes' }), { clipboardData: { getData: () => text } });
const valuesBox = (d: ReturnType<typeof within>) => d.queryByRole('textbox', { name: /\(optional\)/ });
const pasteValues = (d: ReturnType<typeof within>, text: string) =>
  fireEvent.paste(valuesBox(d)!, { clipboardData: { getData: () => text } });
/** Barcodes only: block / unblock looks them up at once; price, stock and offer wait for the values, so Find products. */
const paste = (d: ReturnType<typeof within>, text: string) => {
  pasteBarcodes(d, text);
  if (valuesBox(d)) fireEvent.click(d.getByRole('button', { name: /Find products/ }));
};
const rowOf = (d: ReturnType<typeof within>, text: string) => within(d.getAllByText(text)[0].closest('tr')!);

describe('barcode bulk update: paste and match', () => {
  it('a paste is looked up at once: exact matches in pasted order, duplicates removed, unmatched barcodes shown as "Product not found"', async () => {
    const d = await open('Bulk price change…', 'Bulk price change');
    expect(d.getByRole('textbox', { name: 'Barcodes' }).getAttribute('placeholder')).toContain('Paste barcodes here (one barcode per line)');
    paste(d, '6538\n\n 6686 \n6538\n9999\nBarcode');

    expect(await d.findByTestId('match-summary')).toBeTruthy();
    expect(d.getByTestId('count-matched').textContent).toBe('2 matched');
    expect(d.getByTestId('count-not-found').textContent).toBe('1 not found');
    expect(d.getByTestId('count-duplicates').textContent).toBe('1 duplicates removed');
    expect(d.getByTestId('count-invalid').textContent).toBe('1 not a barcode');
    // One lookup per unique barcode, for this store's products with blocked ones included.
    expect(calls(isLookup).map(([u]) => params(String(u)).q).sort()).toEqual(['6538', '6686', '9999']);

    const rows = d.getAllByTestId('bulk-row');
    expect(rows.map(r => r.querySelector('td:nth-child(2)')!.textContent)).toEqual(['6538', '6686', '9999']);
    // 6686 matched itself, not 66861 which starts with it.
    expect(within(rows[1]).getByText('Royal Canin Cat Food 400g')).toBeTruthy();
    expect(within(rows[2]).getAllByText('Product not found')).toHaveLength(2);
    expect((within(rows[2]).getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
    // Untouched values start at today's price: no change, nothing to review yet.
    expect(within(rows[0]).getByTestId('row-status').textContent).toBe('No change');
    expect((d.getByRole('button', { name: 'Review changes (0)' }) as HTMLButtonElement).disabled).toBe(true);
    expect(d.getByTestId('price-impact').textContent).toContain('every marketplace you sell on: Talabat and Snoonu');
  });

  it('barcodes first, then the price column pasted on its own: matched line by line, each row starts at its own price', async () => {
    const d = await open('Bulk price change…', 'Bulk price change');
    pasteBarcodes(d, 'Barcode\n6538\n6686\n');
    // Nothing is looked up yet: the price column is next.
    expect(calls(isLookup)).toHaveLength(0);
    expect(document.activeElement).toBe(valuesBox(d));
    expect(d.getByTestId('paste-values-next').textContent).toContain('Now paste the new prices');
    pasteValues(d, 'Price\n77.77\n88.5\n');

    expect(await d.findByTestId('match-summary')).toBeTruthy();
    expect(d.getByTestId('pasted-values').textContent).toContain('2 products got the value pasted on the same line');
    expect(d.queryByTestId('line-mismatch')).toBeNull();
    const rows = d.getAllByTestId('bulk-row');
    expect(rows.map(r => (r.querySelector('input[data-cell]') as HTMLInputElement).value)).toEqual(['77.77', '88.5']);
    expect(rows.map(r => within(r).getByTestId('row-status').textContent)).toEqual(['Check: −35.73%', 'Check: +195%']); // both move by more than the default 20 %
    expect((d.getByRole('button', { name: 'Review changes (2)' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('warns when the two columns have a different number of lines', async () => {
    const d = await open('Bulk price change…', 'Bulk price change');
    pasteBarcodes(d, '6538\n6686');
    pasteValues(d, '77.77');
    expect((await d.findByTestId('line-mismatch')).textContent).toContain('2 barcode lines but 1 value line');
    const rows = d.getAllByTestId('bulk-row');
    expect((rows[1].querySelector('input[data-cell]') as HTMLInputElement).value).not.toBe('77.77');
  });

  it('block / unblock has no values column', async () => {
    const d = await open('Block or unblock…', 'Block or unblock products');
    expect(d.queryByTestId('paste-columns-hint')).toBeNull();
    expect(valuesBox(d)).toBeNull();
    expect(d.getByRole('textbox', { name: 'Barcodes' }).getAttribute('placeholder')).toBe('Paste barcodes here (one barcode per line)');
  });

  it('"Paste Again" goes back to the barcodes; the rows ticked in the catalogue can be used instead of pasting', async () => {
    renderCatalogue();
    fireEvent.click(await screen.findByLabelText('Tick Breathable Cat Harness'));
    fireEvent.click(screen.getByRole('button', { name: 'Bulk actions' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bulk stock update…' }));
    const d = within(screen.getByRole('dialog', { name: 'Bulk stock update' }));
    fireEvent.click(d.getByRole('button', { name: 'use the 1 row you ticked in the catalogue' }));
    expect(d.getByText('1 ticked product loaded')).toBeTruthy();
    expect(rowOf(d, 'Breathable Cat Harness').getByTestId('current-value').textContent).toBe('20');
    expect(calls(isLookup)).toHaveLength(0);
    fireEvent.click(d.getByRole('button', { name: 'Paste barcodes instead' }));
    expect(d.getByRole('textbox', { name: 'Barcodes' })).toBeTruthy();
  });
});

describe('barcode bulk update: price', () => {
  it('edit → review (counts, old and new, marketplace impact) → apply sends a fixed price with the rule version read just before', async () => {
    handler = (u, i) => {
      if (method(i) === 'GET' && u === '/api/products/b') return ok(detail(CATALOGUE[1]));
      if (method(i) === 'PUT' && u === '/api/pricing/products/b') return ok(inline('b', 125));
      return undefined;
    };
    const spy = renderCatalogue();
    await screen.findByText('Royal Canin Cat Food 400g');
    fireEvent.click(screen.getByRole('button', { name: 'Bulk actions' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bulk price change…' }));
    const d = within(screen.getByRole('dialog', { name: 'Bulk price change' }));
    paste(d, '6686\n6538\n6521\n0000777');
    await d.findByTestId('match-summary');
    expect(rowOf(d, 'Inactive Toy').getByTestId('row-status').textContent).toBe('Product is inactive: activate it first.');

    const input = d.getByRole('textbox', { name: 'New price (QAR) for Breathable Cat Harness' });
    fireEvent.change(input, { target: { value: '12x' } });
    expect(rowOf(d, 'Breathable Cat Harness').getByTestId('row-status').textContent).toBe('Enter a number');
    fireEvent.change(input, { target: { value: '125' } });
    expect(rowOf(d, 'Breathable Cat Harness').getByTestId('row-status').textContent).toBe('Ready');
    fireEvent.click(d.getByRole('button', { name: 'Review changes (1)' }));

    expect(d.getByTestId('review-selected').textContent).toBe('2');
    expect(d.getByTestId('review-changes').textContent).toBe('1');
    expect(d.getByTestId('review-excluded').textContent).toBe('3');
    expect(d.getByTestId('impact-text').textContent).toContain('Talabat and Snoonu');
    const change = within(d.getByTestId('change-row'));
    expect(change.getByText('121.00')).toBeTruthy();
    expect(change.getByText('125.00')).toBeTruthy();
    expect(d.getByTestId('excluded-list').textContent).toContain('Product not found');

    fireEvent.click(d.getByRole('button', { name: 'Apply Changes (1 product)' }));
    expect((await d.findByTestId('done-title')).textContent).toBe('1 product updated');
    const put = calls((u, m) => m === 'PUT' && u === '/api/pricing/products/b');
    expect(put).toHaveLength(1);
    expect(bodyOf(put[0])).toEqual({ marketplaceId: 'talabat', mode: 'fixed', value: 125, expectedRuleUpdatedAt: null });
    expect(app.showToast).toHaveBeenCalledWith('1 product updated', 'success');
    const keys = spy.mock.calls.map(c => JSON.stringify((c[0] as { queryKey?: unknown }).queryKey));
    expect(keys).toEqual(expect.arrayContaining(['["products"]', '["activity"]']));
  });

  it('a partial failure is reported row by row: a price changed by someone else is not overwritten', async () => {
    handler = (u, i) => {
      if (method(i) === 'GET' && u === '/api/products/a') return ok(detail(CATALOGUE[0]));
      if (method(i) === 'GET' && u === '/api/products/b') return ok(detail(CATALOGUE[1], { marketplacePrice: { price: 119, source: 'product' } }));
      if (method(i) === 'PUT' && u === '/api/pricing/products/a') return ok(inline('a', 32));
      return undefined;
    };
    const d = await open('Bulk price change…', 'Bulk price change');
    paste(d, '6686\n6538');
    await d.findByTestId('match-summary');
    fireEvent.change(d.getByRole('textbox', { name: 'Set every selected row to' }), { target: { value: '32' } });
    fireEvent.click(d.getByRole('button', { name: 'Apply to selected' }));
    fireEvent.click(d.getByRole('button', { name: 'Review changes (2)' }));
    fireEvent.click(d.getByRole('button', { name: 'Apply Changes (2 products)' }));

    expect((await d.findByTestId('done-title')).textContent).toBe('1 product updated, 1 failed');
    const failed = within(d.getByTestId('failed-row'));
    expect(failed.getByText(/6538/)).toBeTruthy();
    expect(failed.getByText(/price changed to 119\.00 QAR since you loaded it/)).toBeTruthy();
    expect(calls((u, m) => m === 'PUT' && u === '/api/pricing/products/b')).toHaveLength(0);
    expect(app.showToast).toHaveBeenCalledWith('1 product updated, 1 failed', 'warning');
  });
});

describe('barcode bulk update: price-change warning', () => {
  it('rows over the chosen percent are marked "Check" as you type, counted, and repeated before applying; they are still applied', async () => {
    handler = (u, i) => {
      if (method(i) === 'GET' && u === '/api/products/a') return ok(detail(CATALOGUE[0]));
      if (method(i) === 'PUT' && u === '/api/pricing/products/a') return ok(inline('a', 500));
      return undefined;
    };
    const d = await open('Bulk price change…', 'Bulk price change');
    paste(d, '6686\n6538');
    await d.findByTestId('match-summary');
    const warnField = d.getByRole('textbox', { name: 'Warn when a price changes by more than (%)' }) as HTMLInputElement;
    expect(warnField.value).toBe('20');

    // 30.00 -> 500 is +1,566.67 %: flagged; 121.00 -> 125 is +3.31 %: not.
    fireEvent.change(d.getByRole('textbox', { name: 'New price (QAR) for Royal Canin Cat Food 400g' }), { target: { value: '500' } });
    fireEvent.change(d.getByRole('textbox', { name: 'New price (QAR) for Breathable Cat Harness' }), { target: { value: '125' } });
    const status = (name: string) => rowOf(d, name).getByTestId('row-status');
    expect(status('Royal Canin Cat Food 400g').textContent).toBe('Check: +1,566.67%');
    expect(status('Royal Canin Cat Food 400g').getAttribute('data-warning')).toBe('true');
    expect(status('Breathable Cat Harness').textContent).toBe('Ready');
    expect(d.getByTestId('price-warning').textContent).toContain('1 product changes price by more than 20%.');

    // A higher threshold clears the flag; an invalid one flags nothing and says why; empty is no warning.
    fireEvent.change(warnField, { target: { value: '2000' } });
    expect(d.getByText('Enter a percent above 0 and at most 1,000, or leave it empty for no warning')).toBeTruthy();
    expect(status('Royal Canin Cat Food 400g').textContent).toBe('Ready');
    fireEvent.change(warnField, { target: { value: '' } });
    expect(d.queryByTestId('price-warning')).toBeNull();
    fireEvent.change(warnField, { target: { value: '3' } });
    expect(status('Breathable Cat Harness').textContent).toBe('Check: +3.31%');
    expect(d.getByTestId('price-warning').textContent).toContain('2 products change price by more than 3%.');
    fireEvent.change(warnField, { target: { value: '50' } });

    // Apply step: the warning again, the flagged row marked with its percent; still applied.
    fireEvent.click(d.getByRole('button', { name: 'Review changes (2)' }));
    expect(d.getByTestId('price-warning').textContent).toContain('1 product changes price by more than 50%.');
    const changes = d.getAllByTestId('change-row');
    expect(changes.map(r => [r.getAttribute('data-warning'), r.querySelector('td:last-child')!.textContent])).toEqual([['true', '+1,566.67%'], [null, '+3.31%']]);
    expect(d.getByRole('button', { name: 'Apply Changes (2 products)' })).toBeTruthy();
  });
});

describe('barcode bulk update: the store setting', () => {
  it('the warning starts from the store setting (Pricing page); a store with it off flags nothing', async () => {
    let storeWarn: number | null = 1000;
    handler = (u, i) => (method(i) === 'GET' && u === '/api/pricing/settings' ? ok({ bulkWarnPercent: storeWarn }) : undefined);
    let d = await open('Bulk price change…', 'Bulk price change');
    paste(d, '6686');
    await d.findByTestId('match-summary');
    const warnField = () => d.getByRole('textbox', { name: 'Warn when a price changes by more than (%)' }) as HTMLInputElement;
    await waitFor(() => expect(warnField().value).toBe('1000'));
    fireEvent.change(d.getByRole('textbox', { name: 'New price (QAR) for Royal Canin Cat Food 400g' }), { target: { value: '500' } });
    expect(rowOf(d, 'Royal Canin Cat Food 400g').getByTestId('row-status').textContent).toBe('Check: +1,566.67%');

    cleanup();
    storeWarn = null;
    d = await open('Bulk price change…', 'Bulk price change');
    paste(d, '6686');
    await d.findByTestId('match-summary');
    await waitFor(() => expect(warnField().value).toBe(''));
    fireEvent.change(d.getByRole('textbox', { name: 'New price (QAR) for Royal Canin Cat Food 400g' }), { target: { value: '500' } });
    expect(rowOf(d, 'Royal Canin Cat Food 400g').getByTestId('row-status').textContent).toBe('Ready');
    expect(d.queryByTestId('price-warning')).toBeNull();
  });
});

describe('barcode bulk update: stock', () => {
  it('only whole numbers of 0 or more; sends the stock last shown, and a 409 is a failed row, not a success', async () => {
    handler = (u, i) => {
      if (method(i) === 'PUT' && u === '/api/products/a/stock') return ok({ productId: 'a', erpStock: 50, catalogueStock: 60, source: 'owner', conflict: null, edit: null, changed: true });
      if (method(i) === 'PUT' && u === '/api/products/b/stock') return fail(409, 'Conflict');
      return undefined;
    };
    const d = await open('Bulk stock update…', 'Bulk stock update');
    paste(d, '6686\n6538');
    await d.findByTestId('match-summary');
    const a = d.getByRole('textbox', { name: 'New stock for Royal Canin Cat Food 400g' });
    fireEvent.change(a, { target: { value: '-4' } });
    expect(rowOf(d, 'Royal Canin Cat Food 400g').getByTestId('row-status').textContent).toBe('Enter a whole number of 0 or more');
    fireEvent.change(a, { target: { value: '60' } });
    fireEvent.change(d.getByRole('textbox', { name: 'New stock for Breathable Cat Harness' }), { target: { value: '0' } });
    fireEvent.click(d.getByRole('button', { name: 'Review changes (2)' }));
    fireEvent.click(d.getByRole('button', { name: 'Apply Changes (2 products)' }));

    expect((await d.findByTestId('done-title')).textContent).toBe('1 product updated, 1 failed');
    expect(bodyOf(calls((u, m) => m === 'PUT' && u === '/api/products/a/stock')[0])).toEqual({ stock: 60, expected: { erpStock: 50, catalogueStock: 50 } });
    expect(within(d.getByTestId('failed-row')).getByText(/changed this stock meanwhile/)).toBeTruthy();
  });
});

describe('barcode bulk update: offer', () => {
  it('needs an end date; the server check leaves rejected rows out; apply sends the checked items once with a key', async () => {
    handler = (u, i) => {
      if (method(i) === 'POST' && u === '/api/pricing/offers/bulk/preview') {
        return ok({ willChange: 1, unchanged: 0, rejected: 1, previewToken: 't'.repeat(64), rows: [
          { productId: 'a', outcome: 'set', warnings: [] },
          { productId: 'b', outcome: 'rejected', reason: 'price_not_below_normal', warnings: [] },
        ] });
      }
      if (method(i) === 'POST' && u === '/api/pricing/offers/bulk/apply') {
        return ok({ willChange: 1, unchanged: 0, rejected: 0, replayed: false, rows: [{ productId: 'a', outcome: 'set', warnings: [] }] });
      }
      return undefined;
    };
    const d = await open('Bulk offer…', 'Bulk offer');
    paste(d, '6686\n6538');
    await d.findByTestId('match-summary');
    // Each row shows today's normal price next to its current offer, the price an offer must be below.
    expect(d.getByRole('columnheader', { name: 'Current price (QAR)' })).toBeTruthy();
    expect(rowOf(d, 'Breathable Cat Harness').getByTestId('current-price').textContent).toBe('121.00');
    fireEvent.change(d.getByRole('textbox', { name: 'Offer price (QAR) for Royal Canin Cat Food 400g' }), { target: { value: '25' } });
    fireEvent.change(d.getByRole('textbox', { name: 'Offer price (QAR) for Breathable Cat Harness' }), { target: { value: '100' } });
    expect(rowOf(d, 'Royal Canin Cat Food 400g').getByTestId('row-status').textContent).toBe('Enter an end date');
    fireEvent.change(d.getByLabelText('Offer ends'), { target: { value: '2099-12-31' } });
    fireEvent.click(d.getByRole('button', { name: 'Review changes (2)' }));

    expect(await d.findByRole('button', { name: 'Apply Changes (1 product)' })).toBeTruthy();
    expect(d.getByTestId('validation-errors').textContent).toContain('1 row rejected by the server check');
    expect(d.getByText('Promo price is not below the normal price')).toBeTruthy();
    fireEvent.click(d.getByRole('button', { name: 'Apply Changes (1 product)' }));
    expect((await d.findByTestId('done-title')).textContent).toBe('1 product updated');
    const apply = bodyOf(calls((u, m) => m === 'POST' && u === '/api/pricing/offers/bulk/apply')[0]);
    expect(apply.items).toEqual([{ productId: 'a', price: 25, validFrom: expect.stringMatching(/T00:00:00\.000\+03:00$/), validUntil: '2099-12-31T23:59:59.999+03:00' }]);
    expect(apply.idempotencyKey).toEqual(expect.any(String));
    expect(apply.previewToken).toBe('t'.repeat(64));
  });
});

describe('barcode bulk update: closing', () => {
  it('asks before discarding loaded products; closes at once before anything was pasted', async () => {
    let d = await open('Bulk price change…', 'Bulk price change');
    fireEvent.click(d.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Bulk price change' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Bulk actions' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bulk price change…' }));
    d = within(screen.getByRole('dialog', { name: 'Bulk price change' }));
    paste(d, '6686');
    await d.findByTestId('match-summary');
    fireEvent.click(d.getByRole('button', { name: 'Cancel' }));
    const ask = within(screen.getByRole('dialog', { name: 'Discard this bulk update?' }));
    fireEvent.click(ask.getByRole('button', { name: 'Close and discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Bulk price change' })).toBeNull());
    expect(calls((u, m) => m !== 'GET')).toHaveLength(0);
  });
});
