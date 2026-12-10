// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ReviewRow, UploadDetail, UploadStatus, UploadSummary } from '../../../api/types';
import { ONBOARDING_KEY } from '../../../api/onboarding';
import { NETWORK_MESSAGE } from '../../../api/network';

const perms = new Set<string>();
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => ({ can: (p: string) => perms.has(p) }) }));
const app = { isUploadModalOpen: true, closeUploadModal: vi.fn(), uploadModalPreselectedSource: 'talabat', showToast: vi.fn(), openUploadModal: vi.fn(), navigate: vi.fn() };
vi.mock('../../../context/AppContext', () => ({ useApp: () => app }));
// Real mode must never read or write the local demo store (in particular never its applyReview).
vi.mock('../../../demo', async orig => ({
  ...(await orig<typeof import('../../../demo')>()),
  useDemo: () => { throw new Error('demo store used in real mode'); },
}));

import { UploadReviewView } from '../../views/UploadReviewView';
import { barcodeOf } from '../RealUploadReviewView';
import { UploadsHistoryView } from '../../views/UploadsHistoryView';
import { ColumnMappingView } from '../../views/ColumnMappingView';
import { UploadModal } from '../../modals/UploadModal';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const rec = (status: UploadStatus, over: Partial<UploadDetail> = {}): UploadDetail => ({
  id: 'up_1', source: 'talabat', fileName: 'talabat.xlsx', size: 4096, contains: 'full', status,
  step: null, progress: null, summary: null, errorMessage: null, uploadedById: 'usr_1',
  createdAt: '2026-10-30T08:00:00.000Z', updatedAt: '2026-10-30T08:00:00.000Z', appliedAt: null, ...over,
});
const summary: UploadSummary = {
  rowsRead: 120, matched: 110, newProducts: 4, rowsWithErrors: 2, priceChanges: 3, stockChanges: 5,
  missingFromFile: 6, unmatched: 1, contains: 'full', firstImport: false, missingSample: [],
};
const row = (rowNumber: number, changeType: ReviewRow['changeType'], change: ReviewRow['parsed']['change'], data: Record<string, unknown> = { barcode: `62810${rowNumber}` }): ReviewRow =>
  ({ rowNumber, changeType, matchProductId: changeType === 'new' || changeType === 'unmatched' ? null : `prd_${rowNumber}`, parsed: { data, change } });
const ROWS: Record<string, ReviewRow[]> = {
  price: [row(4, 'price', { price: { old: 10, new: 12.5 } })],
  stock: [row(5, 'stock', { stock: { old: 3, new: 0 } })],
  availability: [row(6, 'availability', { availability: { old: true, new: false } })],
  new: [row(7, 'new', {}, { barcode: '999', name: 'New crisps' })],
  unmatched: [row(8, 'unmatched', {}, { barcode: '000' })],
  all: [row(9, 'price_stock', { price: { old: 1, new: 2 }, stock: { old: 4, new: 8 } })],
};

type Handler = (url: string, init: RequestInit) => Response | undefined;
let handler: Handler;
let fetchMock: ReturnType<typeof vi.fn>;
const calls = (pred: (url: string, method: string) => boolean) =>
  fetchMock.mock.calls.filter(([u, i]) => pred(String(u), (i as RequestInit).method ?? 'GET'));

const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; };
let lastClient: QueryClient;
function renderAt(path: string, ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  lastClient = qc;
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path="*" element={<>{ui}<Where /></>} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubEnv('VITE_REAL_UPLOADS', 'true');
  perms.clear();
  ['uploads.view', 'uploads.upload', 'uploads.map', 'uploads.discard'].forEach(p => perms.add(p));
  fetchMock = vi.fn((u: string, i: RequestInit = {}) => Promise.resolve(handler(String(u), i) ?? json(404, { error: { code: 'NOT_FOUND', message: 'nope' } })));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('review page (real mode)', () => {
  let errorsTotal = 1;
  beforeEach(() => {
    errorsTotal = 1;
    handler = url => {
      if (url === '/api/uploads/up_1') return json(200, { data: rec('needs_review', { summary }) });
      if (url.startsWith('/api/uploads/up_1/review')) {
        const tab = new URL(url, 'http://x').searchParams.get('tab')!;
        return json(200, { data: { upload: rec('needs_review'), tab, page: 1, pageSize: 50, total: ROWS[tab].length, errorCount: 2, rows: ROWS[tab] } });
      }
      if (url.startsWith('/api/uploads/up_1/errors')) {
        const page = Number(new URL(url, 'http://x').searchParams.get('page'));
        return json(200, { data: { page, total: errorsTotal, errors: [{ row: 9 + page, column: 'Price', value: 'abc', reason: 'Not a number' }] } });
      }
      if (url === '/api/uploads/up_1/discard') return json(200, { data: rec('discarded') });
      return undefined;
    };
  });

  it('blocks ticked matched products from the review, through the catalogue block dialog', async () => {
    perms.add('products.block');
    const base = handler;
    handler = (url, init) => url === '/api/products/block/preview' && init.method === 'POST'
      ? json(200, { data: { previewToken: 'tok', toBlock: 1, alreadyBlocked: 0, activeOffersToEnd: 0, offersNote: null } })
      : base(url, init);
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    const tick = await screen.findByRole('checkbox', { name: 'Tick row 4' });
    const blockButton = screen.getByRole('button', { name: 'Block ticked products' }) as HTMLButtonElement;
    expect(blockButton.disabled).toBe(true);
    fireEvent.click(tick);
    expect(screen.getByTestId('review-ticked').textContent).toBe('1 product ticked');
    fireEvent.click(blockButton);
    const dialog = within(await screen.findByRole('dialog', { name: 'Block "628104"' }));
    fireEvent.click(dialog.getByRole('radio', { name: 'Old product' }));
    await waitFor(() => expect(calls(u => u === '/api/products/block/preview')).toHaveLength(1));
    expect(JSON.parse(String((calls(u => u === '/api/products/block/preview')[0][1] as RequestInit).body))).toEqual({ productIds: ['prd_4'], reason: 'old' });

    // New products and unmatched rows are not in the catalogue: no ticks there.
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('tab', { name: /New products/ }));
    await screen.findByText(/New crisps/);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Block ticked products' })).toBeNull();
  });

  describe('block from a row error', () => {
    const dup = { row: 21, column: 'UPC', value: '9501030517113', reason: 'Duplicate barcode in this file; kept row 8' };
    const product = { id: 'prd_8', barcode: '09501030517113', nameEn: 'Pedigree Dentastix', isBlocked: false };
    let found: object[];
    beforeEach(() => {
      perms.add('products.block'); perms.add('products.view');
      found = [product];
      const base = handler;
      handler = (url, init) => {
        if (url.startsWith('/api/uploads/up_1/errors')) return json(200, { data: { page: 1, total: 2, errors: [dup, { row: 9, column: 'Price', value: 'abc', reason: 'Not a number' }] } });
        if (url.startsWith('/api/products?')) return json(200, { data: { items: found, nextCursor: null, counts: { all: found.length, active: 0, inactive: 0, new: 0, missing: 0 } } });
        if (url === '/api/products/block/preview') return json(200, { data: { previewToken: 'tok', toBlock: 1, alreadyBlocked: 0, activeOffersToEnd: 0, offersNote: null } });
        return base(url, init);
      };
    });

    it('ticks barcode errors and blocks them with one button; a non-barcode error has no tick', async () => {
      renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
      const tick = await screen.findByRole('checkbox', { name: 'Tick row 21' });
      expect(screen.queryByRole('checkbox', { name: 'Tick row 9' })).toBeNull();
      const toolbar = within(screen.getAllByRole('toolbar', { name: 'Block products' }).at(-1)!);
      expect((toolbar.getByRole('button', { name: 'Block ticked products' }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(tick);
      expect(screen.getByTestId('errors-ticked').textContent).toBe('1 product ticked');
      fireEvent.click(toolbar.getByRole('button', { name: 'Block ticked products' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Block "Pedigree Dentastix"' }));
      const search = new URL(calls(u => u.startsWith('/api/products?'))[0][0] as string, 'http://x').searchParams;
      expect(search.get('q')).toBe('9501030517113');
      expect(search.get('blocked')).toBe('include');
      fireEvent.click(dialog.getByRole('radio', { name: 'Seasonal' }));
      await waitFor(() => expect(calls(u => u === '/api/products/block/preview')).toHaveLength(1));
      expect(JSON.parse(String((calls(u => u === '/api/products/block/preview')[0][1] as RequestInit).body))).toEqual({ productIds: ['prd_8'], reason: 'seasonal' });
    });

    it('names barcodes that are not in the catalogue, or already blocked, and opens no dialog for them', async () => {
      found = [];
      renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Tick row 21' }));
      fireEvent.click(within(screen.getAllByRole('toolbar', { name: 'Block products' }).at(-1)!).getByRole('button', { name: 'Block ticked products' }));
      expect((await screen.findByTestId('errors-block-note')).textContent).toBe('Barcode not in your catalogue: 9501030517113.');
      expect(screen.queryByRole('dialog')).toBeNull();
      cleanup();
      found = [{ ...product, isBlocked: true }];
      renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Tick row 21' }));
      fireEvent.click(within(screen.getAllByRole('toolbar', { name: 'Block products' }).at(-1)!).getByRole('button', { name: 'Block ticked products' }));
      expect((await screen.findByTestId('errors-block-note')).textContent).toBe('1 product already blocked.');
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('has no ticks without products.block', async () => {
      perms.delete('products.block');
      renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
      await screen.findByText('Duplicate barcode in this file; kept row 8');
      expect(screen.queryByRole('checkbox', { name: 'Tick row 21' })).toBeNull();
    });

    it('reads a value as a barcode only when it is one', () => {
      expect(barcodeOf('9501030517113')).toBe('9501030517113');
      expect(barcodeOf('09501030517113')).toBe('9501030517113');
      expect(barcodeOf('6281-0001.0')).toBe('62810001');
      for (const v of ['abc', '12.5', '100', '', null, 'SKU-123456789']) expect(barcodeOf(v)).toBeUndefined();
    });
  });

  it('offers no block ticks without products.block', async () => {
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    await screen.findByText(/62810/);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Block ticked products' })).toBeNull();
  });

  it('shows the same six summary counts for every upload, in order (a marketplace file here)', async () => {
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    await screen.findByText('Rows read');
    const block = within(screen.getByRole('heading', { name: 'Summary' }).parentElement!);
    const value = (label: string) => block.getByText(label).nextElementSibling?.textContent;
    const labels = ['Rows read', 'New products', 'Negative inventory', 'Stock changes', 'Cost changes', 'Rows with errors'];
    expect(block.getAllByText(new RegExp(`^(${labels.join('|')})$`)).map(e => e.textContent)).toEqual(labels);
    expect(value('Rows read')).toBe('120');
    expect(value('New products')).toBe('4');
    // Not counted by the server for this upload: reads 0.
    expect(value('Negative inventory')).toBe('0');
    expect(value('Stock changes')).toBe('5');
    expect(value('Cost changes')).toBe('0');
    expect(value('Rows with errors')).toBe('2');
    for (const gone of ['Matched to catalogue', 'Price changes', 'Missing from file', 'Unmatched rows']) expect(block.queryByText(gone)).toBeNull();
  });

  it('shows an ERP file with the same six counts', async () => {
    const erp = { ...summary, nameChanges: 7, costChanges: 8, stockConflicts: 0, negativeStockClamped: 9 };
    handler = url => {
      if (url === '/api/uploads/up_1') return json(200, { data: rec('applied', { source: 'erp', fileName: 'erp.xlsx', summary: erp }) });
      return json(200, { data: { page: 1, total: 0, errors: [] } });
    };
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    await screen.findByText('Rows read');
    const block = within(screen.getByRole('heading', { name: 'Summary' }).parentElement!);
    const value = (label: string) => block.getByText(label).nextElementSibling?.textContent;
    expect(value('Rows read')).toBe('120');
    expect(value('New products')).toBe('4');
    expect(value('Negative inventory')).toBe('9');
    expect(value('Stock changes')).toBe('5');
    expect(value('Cost changes')).toBe('8');
    expect(value('Rows with errors')).toBe('2');
    for (const gone of ['Matched to catalogue', 'Price changes', 'Name changes', 'Missing from file', 'Unmatched rows']) expect(block.queryByText(gone)).toBeNull();
    expect(screen.queryByTestId('price-precision')).toBeNull();
  });

  it('renders old -> new values per backend tab', async () => {
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    expect((await screen.findByTestId('change-price')).textContent).toBe('10.00→12.50');
    expect(screen.getAllByRole('tab').map(t => t.textContent?.replace(/ \(\d+\)$/, ''))).toEqual(
      ['Price changes', 'Stock changes', 'Availability changes', 'New products', 'Unmatched rows', 'All rows']);
    expect(calls(u => u.includes('/review'))[0][0]).toBe('/api/uploads/up_1/review?tab=price&page=1&pageSize=50');
    expect(screen.getByText('prd_4')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Stock changes/ }));
    expect((await screen.findByTestId('change-stock')).textContent).toBe('3→0');
    fireEvent.click(screen.getByRole('tab', { name: /Availability changes/ }));
    expect((await screen.findByTestId('change-availability')).textContent).toBe('Available→Unavailable');
    fireEvent.click(screen.getByRole('tab', { name: /New products/ }));
    expect(await screen.findByText('barcode: 999 · name: New crisps')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /All rows/ }));
    expect(await screen.findByText('Price and stock')).toBeTruthy();
    expect(screen.getByTestId('change-price').textContent).toBe('1.00→2.00');
    expect(screen.getByTestId('change-stock').textContent).toBe('4→8');
  });

  it('clicking a summary tile opens its rows: the matching review tab, or the row errors', async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) { scrolled.push(this); });
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    await screen.findByTestId('change-price');
    const selected = () => screen.getAllByRole('tab').find(t => t.getAttribute('aria-selected') === 'true')?.textContent?.replace(/ \(\d+\)$/, '');

    fireEvent.click(screen.getByTestId('tile-newProducts'));
    expect(await screen.findByText('barcode: 999 · name: New crisps')).toBeTruthy();
    expect(selected()).toBe('New products');
    expect(screen.getByTestId('tile-newProducts').getAttribute('aria-pressed')).toBe('true');
    expect(calls(u => u.includes('tab=new'))).toHaveLength(1);

    fireEvent.click(screen.getByTestId('tile-stockChanges'));
    expect((await screen.findByTestId('change-stock')).textContent).toBe('3→0');
    fireEvent.click(screen.getByTestId('tile-rowsRead'));
    expect(await screen.findByText('Price and stock')).toBeTruthy();
    expect(selected()).toBe('All rows');

    // A marketplace file has no negative stock or cost rows: those tiles are plain counts.
    expect(screen.getByTestId('tile-negativeStockClamped').tagName).toBe('DIV');
    expect(screen.getByTestId('tile-costChanges').tagName).toBe('DIV');

    fireEvent.click(screen.getByTestId('tile-rowsWithErrors'));
    expect(scrolled.at(-1)?.textContent).toContain('Row errors');
    // @ts-expect-error jsdom has none; put it back
    delete Element.prototype.scrollIntoView;
  });

  it('an ERP file has Negative inventory and Cost changes tabs, opened from their tiles', async () => {
    const erp = { ...summary, costChanges: 2, negativeStockClamped: 1 };
    const erpRows: Record<string, ReviewRow[]> = {
      ...ROWS,
      negative: [row(11, 'stock', {}, { barcode: '6281011', stock: 0, negativeStockClamped: true })],
      cost: [row(12, 'none', { cost: { old: 1.5, new: 2.125 } })],
    };
    let costRows = erpRows.cost;
    handler = url => {
      if (url === '/api/uploads/up_1') return json(200, { data: rec('needs_review', { source: 'erp', fileName: 'erp.xlsx', summary: erp }) });
      if (url.startsWith('/api/uploads/up_1/review')) {
        const tab = new URL(url, 'http://x').searchParams.get('tab')!;
        const rows = tab === 'cost' ? costRows : erpRows[tab];
        return json(200, { data: { upload: rec('needs_review'), tab, page: 1, pageSize: 50, total: rows.length, errorCount: 0, rows } });
      }
      if (url.startsWith('/api/uploads/up_1/errors')) return json(200, { data: { page: 1, total: 0, errors: [] } });
      return undefined;
    };
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    await screen.findByTestId('change-price');
    expect(screen.getAllByRole('tab').map(t => t.textContent?.replace(/ \(\d+\)$/, ''))).toEqual(
      ['Price changes', 'Stock changes', 'Negative inventory', 'Cost changes', 'New products', 'All rows']);

    fireEvent.click(screen.getByTestId('tile-negativeStockClamped'));
    expect(await screen.findByText(/had a negative stock in the file/)).toBeTruthy();
    expect(calls(u => u.includes('tab=negative'))).toHaveLength(1);

    fireEvent.click(screen.getByTestId('tile-costChanges'));
    expect((await screen.findByTestId('change-cost')).textContent).toBe('1.50→2.125');

    // An upload checked before each cost change was kept: the count is there but the rows are not.
    costRows = [];
    lastClient.clear();
    cleanup();
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    await screen.findByTestId('change-price');
    fireEvent.click(screen.getByTestId('tile-costChanges'));
    expect(await screen.findByTestId('cost-older-upload')).toBeTruthy();
  });

  it('shows row errors and pages them at the fixed 200 per page', async () => {
    errorsTotal = 450;
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    expect(await screen.findByText('Not a number')).toBeTruthy();
    expect(screen.getByText('Row errors (450)')).toBeTruthy();
    expect(screen.getByText('Page 1 of 3')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Next' }).at(-1)!);
    await waitFor(() => expect(calls(u => u === '/api/uploads/up_1/errors?page=2')).toHaveLength(1));
    expect(await screen.findByText('Page 2 of 3')).toBeTruthy();
  });

  it('discards only after confirmation', async () => {
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Discard upload' }));
    const dialog = screen.getByRole('dialog', { name: 'Discard this upload?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls(u => u.endsWith('/discard'))).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Discard upload' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(calls((u, m) => u === '/api/uploads/up_1/discard' && m === 'POST')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('hides Discard without uploads.discard', async () => {
    perms.delete('uploads.discard');
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    await screen.findByText('Rows read');
    expect(screen.queryByRole('button', { name: /Discard/ })).toBeNull();
  });
});

describe('confirm and apply (real mode)', () => {
  /** What GET /api/uploads/up_1 answers; the test moves it along as the backend would. */
  let detail: UploadDetail;
  let applyReply: () => Response | Promise<Response>;
  let afterApply: UploadDetail[];
  beforeEach(() => {
    perms.add('uploads.apply');
    detail = rec('needs_review', { summary });
    afterApply = [];
    applyReply = () => json(200, { data: rec('applying', { summary, step: 'Writing prices', progress: 30 }) });
    handler = url => {
      if (url === '/api/uploads/up_1') {
        if (calls(u => u.endsWith('/apply')).length > 0 && afterApply.length) detail = afterApply.length > 1 ? afterApply.shift()! : afterApply[0];
        return json(200, { data: detail });
      }
      if (url.startsWith('/api/uploads/up_1/review')) return json(200, { data: { upload: detail, tab: 'price', page: 1, pageSize: 50, total: 0, errorCount: 0, rows: [] } });
      if (url.startsWith('/api/uploads/up_1/errors')) return json(200, { data: { page: 1, total: 0, errors: [] } });
      return undefined;
    };
    fetchMock.mockImplementation((u: string, i: RequestInit = {}) =>
      String(u) === '/api/uploads/up_1/apply' && i.method === 'POST'
        ? Promise.resolve(applyReply())
        : Promise.resolve(handler(String(u), i) ?? json(404, { error: { code: 'NOT_FOUND', message: 'nope' } })));
  });
  const applies = () => calls((u, m) => u === '/api/uploads/up_1/apply' && m === 'POST');
  const open = async () => {
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    return screen.findByRole('button', { name: 'Confirm and apply' });
  };

  it('is hidden without uploads.apply', async () => {
    perms.delete('uploads.apply');
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    await screen.findByText('Rows read');
    expect(screen.queryByRole('button', { name: 'Confirm and apply' })).toBeNull();
    expect(screen.queryByText(/Not available yet/)).toBeNull();
  });

  it('asks first, listing the counts about to be applied and that it cannot be undone', async () => {
    fireEvent.click(await open());
    const dialog = within(screen.getByRole('dialog', { name: 'Apply these changes?' }));
    const count = (label: string) => dialog.getByText(label).nextElementSibling?.textContent;
    expect(count('New products')).toBe('4');
    expect(count('Price changes')).toBe('3');
    expect(count('Stock changes')).toBe('5');
    expect(count('Missing from file')).toBe('6');
    expect(dialog.getByText('This cannot be undone.')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(applies()).toHaveLength(0);
  });

  it('POSTs apply with the CSRF header, shows progress while applying, then returns to the Dashboard', async () => {
    vi.stubEnv('VITE_REAL_ONBOARDING', 'true');
    document.cookie = 'qorloop.csrf=tok; path=/';
    afterApply = [rec('applying', { summary, step: 'Writing prices', progress: 60 }), rec('applied', { summary, appliedAt: '2026-10-30T09:00:00.000Z' })];
    fireEvent.click(await open());
    lastClient.setQueryData(ONBOARDING_KEY, { steps: [], percent: 0, nextStepId: null, complete: false, marketplaces: [] });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(applies()).toHaveLength(1));
    expect((applies()[0][1] as RequestInit).headers).toMatchObject({ 'X-CSRF-Token': 'tok' });
    expect(await screen.findByText('Writing prices')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm and apply' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard upload' })).toBeNull();
    const getsBefore = calls(u => u === '/api/uploads/up_1').length;

    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'), { timeout: 3500 });
    expect(calls(u => u === '/api/uploads/up_1').length).toBeGreaterThan(getsBefore);
    expect(app.showToast).toHaveBeenCalledWith('Changes from talabat.xlsx were applied to the catalogue.');
    expect(lastClient.getQueryState(ONBOARDING_KEY)?.isInvalidated).toBe(true);
    expect(applies()).toHaveLength(1);
    document.cookie = 'qorloop.csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    // Without pricing.edit the comparison is not started.
    expect(calls(u => u === '/api/recon/recompute')).toHaveLength(0);
  }, 10_000);

  it('runs the comparison once the applied upload lands, for a user who can run it', async () => {
    perms.add('pricing.edit');
    try {
      afterApply = [rec('applied', { summary, appliedAt: '2026-10-30T09:00:00.000Z' })];
      fireEvent.click(await open());
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply changes' }));
      await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'), { timeout: 3500 });
      await waitFor(() => expect(calls((u, m) => u === '/api/recon/recompute' && m === 'POST')).toHaveLength(1));
      expect(app.showToast).toHaveBeenCalledWith('Changes from talabat.xlsx were applied to the catalogue. Running the comparison…');
    } finally {
      perms.delete('pricing.edit');
    }
  }, 10_000);

  it('a failed (rolled back) apply shows the backend message and Retry, which asks again and re-sends', async () => {
    afterApply = [rec('needs_review', { summary, errorMessage: 'Price for row 12 is below cost.' })];
    fireEvent.click(await open());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply changes' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The changes could not be applied');
    expect(alert.textContent).toContain('Price for row 12 is below cost.');
    expect(alert.textContent).toContain('rolled back');
    expect(screen.getByTestId('where').textContent).toBe('/uploads/review?upload=up_1');

    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(applies()).toHaveLength(2));
  });

  it('a rejected POST (e.g. 409) shows its message in the dialog and can be sent again', async () => {
    applyReply = () => json(409, { error: { code: 'INVALID_STATE', message: 'Upload is not awaiting review' } });
    fireEvent.click(await open());
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Apply changes' }));
    expect((await dialog.findByRole('alert')).textContent).toBe('Upload is not awaiting review');
    fireEvent.click(dialog.getByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(applies()).toHaveLength(2));
  });

  it('a double click sends one request', async () => {
    let finish!: (r: Response) => void;
    applyReply = () => new Promise<Response>(r => { finish = r; });
    fireEvent.click(await open());
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply changes' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect((await screen.findByRole('button', { name: 'Working…' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Working…' }));
    expect(applies()).toHaveLength(1);
    finish(json(200, { data: rec('applying', { summary }) }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(applies()).toHaveLength(1);
  });

  it('an applied upload is a read-only summary', async () => {
    detail = rec('applied', { summary, appliedAt: '2026-10-30T09:00:00.000Z' });
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    expect(await screen.findByText(/These changes were applied to the catalogue on /)).toBeTruthy();
    expect(screen.getByText('Rows read')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm and apply' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard upload' })).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(calls(u => u.includes('/review') || u.includes('/errors'))).toHaveLength(0);
    // Opening an applied upload does not bounce to the Dashboard.
    expect(screen.getByTestId('where').textContent).toBe('/uploads/review?upload=up_1');
    fireEvent.click(screen.getByRole('button', { name: 'Back to uploads' }));
    expect(screen.getByTestId('where').textContent).toBe('/uploads');
  });
});

describe('discard availability by status', () => {
  const cases: [UploadStatus, boolean][] = [
    ['uploading', true], ['needs_mapping', true], ['needs_review', true], ['rejected', true], ['failed', true],
    ['processing', false], ['discarded', false], ['applying', false], ['applied', false],
  ];
  it.each(cases)('%s -> discard shown: %s', async (status, shown) => {
    handler = url => {
      if (url === '/api/uploads/up_1') return json(200, { data: rec(status, status === 'needs_review' ? { summary } : {}) });
      if (url.includes('/review')) return json(200, { data: { upload: rec(status), tab: 'price', page: 1, pageSize: 50, total: 0, errorCount: 0, rows: [] } });
      if (url.includes('/errors')) return json(200, { data: { page: 1, total: 0, errors: [] } });
      return undefined;
    };
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    await screen.findByRole('heading', { name: 'talabat.xlsx' });
    expect(Boolean(screen.queryByRole('button', { name: 'Discard upload' }))).toBe(shown);
  });
});

describe('rejected / failed', () => {
  it.each([
    ['rejected', 'Qorloop could not accept this file', 'Fix the file and upload it again.'],
    ['failed', 'Something went wrong while reading this file', 'Please upload it again.'],
  ] as const)('%s shows a human message around errorMessage', async (status, title, next) => {
    handler = url => {
      if (url === '/api/uploads/up_1') return json(200, { data: rec(status, { errorMessage: 'The file has no header row.' }) });
      if (url.includes('/errors')) return json(200, { data: { page: 1, total: 0, errors: [] } });
      return undefined;
    };
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(title);
    expect(alert.textContent).toContain('The file has no header row.');
    expect(alert.textContent).toContain(next);
  });
});

describe('download errors (.xlsx)', () => {
  const NAME = 'Download errors (.xlsx)';
  let xlsxReply: () => Response | Promise<Response>;
  let detail: UploadDetail;
  let errorsTotal: number;
  let clicked: { href: string; download: string }[];
  beforeEach(() => {
    detail = rec('needs_review', { summary });
    errorsTotal = 2;
    xlsxReply = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Disposition': 'attachment; filename="talabat-errors.xlsx"' } });
    handler = url => {
      if (url === '/api/uploads/up_1') return json(200, { data: detail });
      if (url.startsWith('/api/uploads/up_1/review')) return json(200, { data: { upload: detail, tab: 'price', page: 1, pageSize: 50, total: 0, errorCount: 0, rows: [] } });
      if (url.startsWith('/api/uploads/up_1/errors?')) return json(200, { data: { page: 1, total: errorsTotal, errors: errorsTotal ? [{ row: 3, column: 'Price', value: 'x', reason: 'Not a number' }] : [] } });
      return undefined;
    };
    // fetch is wired through handler, except the xlsx which may be deferred.
    fetchMock.mockImplementation((u: string, i: RequestInit = {}) =>
      String(u) === '/api/uploads/up_1/errors.xlsx' ? Promise.resolve(xlsxReply()) : Promise.resolve(handler(String(u), i) ?? json(404, { error: { code: 'NOT_FOUND', message: 'nope' } })));
    clicked = [];
    // jsdom has no object URLs.
    URL.createObjectURL = vi.fn(() => 'blob:qorloop/1');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push({ href: this.href, download: this.download }); });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (URL as Partial<typeof URL>).createObjectURL;
    delete (URL as Partial<typeof URL>).revokeObjectURL;
  });
  const open = async () => {
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    await screen.findByText(/Row errors \(/);
  };

  it('is hidden at zero errors', async () => {
    detail = rec('needs_review', { summary: { ...summary, rowsWithErrors: 0 } });
    errorsTotal = 0;
    await open();
    expect(screen.queryByRole('button', { name: NAME })).toBeNull();
  });

  it('is shown for a rejected upload whose message mentions invalid rows, and hidden without uploads.view', async () => {
    detail = rec('rejected', { errorMessage: 'The file has 12 invalid rows.' });
    errorsTotal = 0;
    await open();
    expect(screen.getByRole('button', { name: NAME })).toBeTruthy();
    cleanup();
    perms.delete('uploads.view');
    await open();
    expect(screen.queryByRole('button', { name: NAME })).toBeNull();
  });

  it('downloads through a temporary object URL and an <a download> with the server file name, then revokes it', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: NAME }));
    await waitFor(() => expect(clicked).toEqual([{ href: 'blob:qorloop/1', download: 'talabat-errors.xlsx' }]));
    expect((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBeInstanceOf(Blob);
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:qorloop/1'));
    expect(document.querySelector('a[download]')).toBeNull();
    expect(calls(u => u === '/api/uploads/up_1/errors.xlsx')[0][1]).toMatchObject({ credentials: 'include' });
  });

  it('is disabled and says "Preparing…" while the file is being prepared', async () => {
    let finish!: (r: Response) => void;
    xlsxReply = () => new Promise<Response>(r => { finish = r; });
    await open();
    fireEvent.click(screen.getByRole('button', { name: NAME }));
    const busy = await screen.findByRole('button', { name: 'Preparing…' }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    finish(new Response(new Uint8Array([1]), { status: 200 }));
    expect(((await screen.findByRole('button', { name: NAME })) as HTMLButtonElement).disabled).toBe(false);
    expect(clicked[0].download).toBe('row-errors.xlsx');
  });

  it('a 401 takes the session-expired path', async () => {
    const { onSessionExpired } = await import('../../../api/client');
    const expired = vi.fn();
    const off = onSessionExpired(expired);
    xlsxReply = () => json(401, { error: { code: 'UNAUTHENTICATED', message: 'Session expired or invalid' } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    fireEvent.click(screen.getByRole('button', { name: NAME }));
    await waitFor(() => expect(expired).toHaveBeenCalledTimes(1));
    expect(clicked).toHaveLength(0);
    off();
  });

  it('a 404 shows the missing-file message with its Request ID and logs the original error', async () => {
    xlsxReply = () => json(404, { error: { code: 'NOT_FOUND', message: 'Upload not found' }, requestId: 'req-404' });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    fireEvent.click(screen.getByRole('button', { name: NAME }));
    expect((await screen.findByText(/Could not download the errors/)).textContent).toBe('Could not download the errors: the errors file for this upload was not found.');
    expect(screen.getByText('Request ID: req-404')).toBeTruthy();
    expect(log).toHaveBeenCalledWith('[uploads] downloading the errors file failed', expect.objectContaining({ status: 404 }));
    expect(clicked).toHaveLength(0);
  });

  it('notes the 5,000 cap only when more than 5,000 errors are shown', async () => {
    errorsTotal = 5000;
    await open();
    expect(screen.queryByText('The file lists up to 5,000 errors')).toBeNull();
    cleanup();
    errorsTotal = 5001;
    await open();
    expect(screen.getByText('The file lists up to 5,000 errors')).toBeTruthy();
  });

  describe('on an applied upload', () => {
    const applied = (rowsWithErrors: number) => rec('applied', { summary: { ...summary, rowsWithErrors }, appliedAt: '2026-10-30T09:00:00.000Z' });
    const tile = () => screen.getByText('Rows with errors').parentElement!;
    const openApplied = async () => {
      renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
      await screen.findByText(/These changes were applied to the catalogue/);
    };
    beforeEach(() => { detail = applied(28); });

    it('offers the download on the "Rows with errors" tile and saves the server file, without loading the error list', async () => {
      await openApplied();
      expect(tile().textContent).toContain('28');
      fireEvent.click(within(tile()).getByRole('button', { name: NAME }));
      await waitFor(() => expect(clicked).toEqual([{ href: 'blob:qorloop/1', download: 'talabat-errors.xlsx' }]));
      expect(calls(u => u === '/api/uploads/up_1/errors.xlsx')).toHaveLength(1);
      expect(calls(u => u.startsWith('/api/uploads/up_1/errors?') || u.includes('/review'))).toHaveLength(0);
      expect(screen.queryByRole('button', { name: 'Confirm and apply' })).toBeNull();
    });

    it('is hidden at zero errors, without uploads.view, and on a discarded upload', async () => {
      detail = applied(0);
      await openApplied();
      expect(screen.queryByRole('button', { name: NAME })).toBeNull();
      cleanup();
      detail = applied(28);
      perms.delete('uploads.view');
      await openApplied();
      expect(screen.queryByRole('button', { name: NAME })).toBeNull();
      cleanup();
      perms.add('uploads.view');
      detail = rec('discarded', { summary: { ...summary, rowsWithErrors: 28 } });
      renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
      await screen.findByText(/This upload was discarded/);
      expect(screen.queryByRole('button', { name: NAME })).toBeNull();
    });

    it('says "Preparing…" while loading and a double click sends one request', async () => {
      let finish!: (r: Response) => void;
      xlsxReply = () => new Promise<Response>(r => { finish = r; });
      await openApplied();
      const button = within(tile()).getByRole('button', { name: NAME });
      fireEvent.click(button);
      fireEvent.click(button);
      expect(((await within(tile()).findByRole('button', { name: 'Preparing…' })) as HTMLButtonElement).disabled).toBe(true);
      expect(calls(u => u.endsWith('/errors.xlsx'))).toHaveLength(1);
      finish(new Response(new Uint8Array([1]), { status: 200 }));
      expect(((await within(tile()).findByRole('button', { name: NAME })) as HTMLButtonElement).disabled).toBe(false);
      expect(clicked).toEqual([{ href: 'blob:qorloop/1', download: 'row-errors.xlsx' }]);
    });

    it('a server failure shows a friendly message with the Request ID (not the raw error), and a retry can succeed', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      xlsxReply = () => json(500, { error: { code: 'INTERNAL', message: 'TypeError: cannot read rows' }, requestId: 'req-500-abc' });
      await openApplied();
      fireEvent.click(within(tile()).getByRole('button', { name: NAME }));
      const alert = await within(tile()).findByRole('alert');
      expect(alert.textContent).toContain('Could not download the errors: Qorloop could not prepare the file. Please try again. If this continues, share the Request ID with support.');
      expect(alert.textContent).not.toContain('cannot read rows');
      expect(within(alert).getByText('Request ID: req-500-abc')).toBeTruthy();
      expect(within(alert).getByRole('button', { name: 'Copy' })).toBeTruthy();
      expect(clicked).toHaveLength(0);

      xlsxReply = () => new Response(new Uint8Array([1]), { status: 200, headers: { 'Content-Disposition': 'attachment; filename="talabat-errors.xlsx"' } });
      fireEvent.click(within(tile()).getByRole('button', { name: NAME }));
      await waitFor(() => expect(clicked).toHaveLength(1));
      expect(within(tile()).queryByRole('alert')).toBeNull();
    });

    it.each([
      ['a 404', () => json(404, { error: { code: 'NOT_FOUND', message: 'Upload not found' }, requestId: 'req-404' }), 'the errors file for this upload was not found.', 'req-404'],
      ['an empty file', () => new Response(new Uint8Array(0), { status: 200, headers: { 'X-Request-ID': 'req-empty' } }), 'the server sent an empty file. Please try again.', 'req-empty'],
    ] as const)('%s is reported as a missing file with its Request ID, and nothing is saved', async (_, reply, message, requestId) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      xlsxReply = reply;
      await openApplied();
      fireEvent.click(within(tile()).getByRole('button', { name: NAME }));
      const alert = await within(tile()).findByRole('alert');
      expect(alert.textContent).toContain(`Could not download the errors: ${message}`);
      expect(within(alert).getByText(`Request ID: ${requestId}`)).toBeTruthy();
      expect(clicked).toHaveLength(0);
      expect(URL.createObjectURL).not.toHaveBeenCalled();
    });

    it('a network failure shows the shared connection message and no Request ID', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      xlsxReply = () => Promise.reject(new TypeError('Failed to fetch'));
      await openApplied();
      fireEvent.click(within(tile()).getByRole('button', { name: NAME }));
      const alert = await within(tile()).findByRole('alert');
      expect(alert.textContent).toBe(NETWORK_MESSAGE);
      expect(within(alert).queryByText(/Request ID/)).toBeNull();
    });
  });

  describe('from the uploads list', () => {
    beforeEach(() => {
      const list = [
        rec('applied', { summary: { ...summary, rowsWithErrors: 28 }, appliedAt: '2026-10-30T09:00:00.000Z' }),
        rec('applied', { id: 'up_2', fileName: 'clean.xlsx', summary: { ...summary, rowsWithErrors: 0 }, appliedAt: '2026-10-30T09:00:00.000Z' }),
        rec('needs_review', { id: 'up_3', fileName: 'pending.xlsx', summary }),
      ];
      const base = handler;
      handler = (url, init) => (url === '/api/uploads' ? json(200, { data: list }) : base(url, init));
    });
    const LABEL = `${NAME} for talabat.xlsx`;

    it('appears only on applied rows with errors, next to Details, and downloads that upload', async () => {
      renderAt('/uploads', <UploadsHistoryView />);
      const button = await screen.findByRole('button', { name: LABEL });
      expect(screen.getAllByRole('button', { name: /Download errors/ })).toHaveLength(1);
      expect(within(button.closest('td')!).getByRole('link', { name: 'Details' })).toBeTruthy();
      fireEvent.click(button);
      await waitFor(() => expect(clicked).toEqual([{ href: 'blob:qorloop/1', download: 'talabat-errors.xlsx' }]));
      expect(calls(u => u.endsWith('/errors.xlsx')).map(([u]) => u)).toEqual(['/api/uploads/up_1/errors.xlsx']);
    });

    it('shows loading and a failure (with Request ID) in that row only', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      let finish!: (r: Response) => void;
      xlsxReply = () => new Promise<Response>(r => { finish = r; });
      renderAt('/uploads', <UploadsHistoryView />);
      fireEvent.click(await screen.findByRole('button', { name: LABEL }));
      const busy = await screen.findByRole('button', { name: 'Preparing… for talabat.xlsx' }) as HTMLButtonElement;
      expect(busy.disabled).toBe(true);
      finish(json(503, { error: { code: 'UNAVAILABLE', message: 'Storage is down' }, requestId: 'req-503' }));
      const cellAlert = await within(busy.closest('td')!).findByRole('alert');
      expect(cellAlert.textContent).toContain('Qorloop could not prepare the file.');
      expect(within(cellAlert).getByText('Request ID: req-503')).toBeTruthy();
      expect(screen.getAllByRole('alert')).toHaveLength(1);
    });

    it('is hidden without uploads.view', async () => {
      perms.delete('uploads.view');
      renderAt('/uploads', <UploadsHistoryView />);
      await screen.findByRole('link', { name: 'Review' });
      expect(screen.queryByRole('button', { name: /Download errors/ })).toBeNull();
    });
  });
});

describe('status polling', () => {
  it('polls every 2 s while processing (showing step/progress) and stops once settled', async () => {
    let n = 0;
    handler = url => {
      if (url === '/api/uploads/up_1') {
        n++;
        return json(200, { data: n === 1 ? rec('processing', { step: 'Reading rows', progress: 40 }) : rec('rejected', { errorMessage: 'The file has no header row.' }) });
      }
      if (url.includes('/errors')) return json(200, { data: { page: 1, total: 0, errors: [] } });
      return undefined;
    };
    renderAt('/uploads/review?upload=up_1', <UploadReviewView />);
    expect(await screen.findByText('Reading rows')).toBeTruthy();
    expect(screen.getByText('40%')).toBeTruthy();
    expect(await screen.findByText('The file has no header row.', {}, { timeout: 3500 })).toBeTruthy();
    const after = n;
    await new Promise(r => setTimeout(r, 2300));
    expect(n).toBe(after);
  }, 10_000);
});

describe('column mapping (real mode)', () => {
  const mappingUpload = (confidence: number, missingRequired: string[] = []) => rec('needs_mapping', {
    headers: ['EAN', 'Selling Price', 'Qty'],
    mappingSuggestion: { fields: { barcode: 'EAN', price: 'Selling Price', ghost: 'Not a column' }, missingRequired, confidence },
    fields: [
      { key: 'barcode', label: 'Barcode', required: true },
      { key: 'price', label: 'Price', required: true },
      { key: 'stock', label: 'Stock', required: true },
    ],
  });

  it('pre-selects suggestion.fields, hints missingRequired, and posts the mapping', async () => {
    handler = (url, init) => {
      if (url === '/api/uploads/up_1') return json(200, { data: mappingUpload(0.9, ['stock']) });
      if (url === '/api/uploads/up_1/mapping' && init.method === 'POST') return json(200, { data: rec('processing') });
      return undefined;
    };
    renderAt('/uploads/mapping?upload=up_1', <ColumnMappingView />);
    const barcode = await screen.findByText('Barcode');
    expect((within(barcode.closest('tr')!).getByRole('combobox') as HTMLSelectElement).value).toBe('EAN');
    expect((within(screen.getByText('Price').closest('tr')!).getByRole('combobox') as HTMLSelectElement).value).toBe('Selling Price');
    const stockRow = screen.getByText('Stock').closest('tr')!;
    expect(within(stockRow).getByText(/Not found in this file automatically/)).toBeTruthy();
    expect(screen.queryByText(/Check this mapping/)).toBeNull();

    const save = screen.getByRole('button', { name: 'Save and continue' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true); // a required field is still unmapped
    fireEvent.change(within(stockRow).getByRole('combobox'), { target: { value: 'Qty' } });
    expect(within(stockRow).queryByText(/Not found in this file automatically/)).toBeNull();
    fireEvent.click(save);

    await waitFor(() => expect(calls(u => u.endsWith('/mapping'))).toHaveLength(1));
    const body = JSON.parse(String((calls(u => u.endsWith('/mapping'))[0][1] as RequestInit).body));
    // the layout is saved by default under a pre-filled name, so the source shows as set up under Templates
    expect(body).toEqual({ fields: { barcode: 'EAN', price: 'Selling Price', stock: 'Qty' }, saveAs: 'Talabat export' });
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/uploads/review?upload=up_1'));
  });

  it('clearing the mapping name maps this file only (no saveAs) and says so', async () => {
    handler = (url, init) => {
      if (url === '/api/uploads/up_1') return json(200, { data: mappingUpload(0.9) });
      if (url === '/api/uploads/up_1/mapping' && init.method === 'POST') return json(200, { data: rec('processing') });
      return undefined;
    };
    renderAt('/uploads/mapping?upload=up_1', <ColumnMappingView />);
    const name = await screen.findByDisplayValue('Talabat export');
    fireEvent.change(name, { target: { value: '  ' } });
    expect(screen.getByText(/this mapping is used for this file only and is not saved/)).toBeTruthy();
    fireEvent.change(within(screen.getByText('Stock').closest('tr')!).getByRole('combobox'), { target: { value: 'Qty' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() => expect(calls(u => u.endsWith('/mapping'))).toHaveLength(1));
    expect(JSON.parse(String((calls(u => u.endsWith('/mapping'))[0][1] as RequestInit).body))).toEqual({ fields: { barcode: 'EAN', price: 'Selling Price', stock: 'Qty' } });
  });

  it('asks the user to check a low-confidence suggestion', async () => {
    handler = url => (url === '/api/uploads/up_1' ? json(200, { data: mappingUpload(0.3) }) : undefined);
    renderAt('/uploads/mapping?upload=up_1', <ColumnMappingView />);
    expect(await screen.findByText(/Check this mapping/)).toBeTruthy();
  });

  it('an upload that no longer needs mapping goes straight to its review page', async () => {
    handler = url => (url === '/api/uploads/up_1' ? json(200, { data: rec('needs_review', { summary }) }) : undefined);
    renderAt('/uploads/mapping?upload=up_1', <ColumnMappingView />);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/uploads/review?upload=up_1'));
  });
});

describe('history (real mode)', () => {
  beforeEach(() => {
    handler = url => (url === '/api/uploads'
      ? json(200, { data: [rec('needs_mapping'), rec('needs_review', { id: 'up_2' }), rec('failed', { id: 'up_3', errorMessage: 'Storage timed out.' })] })
      : undefined);
  });

  it('lists uploads from the API, links each to its next step, and explains failures', async () => {
    renderAt('/uploads', <UploadsHistoryView />);
    expect((await screen.findByRole('link', { name: 'Map columns' })).getAttribute('href')).toBe('/uploads/mapping?upload=up_1');
    expect(screen.getByRole('link', { name: 'Review' }).getAttribute('href')).toBe('/uploads/review?upload=up_2');
    expect(screen.getByText('Storage timed out.')).toBeTruthy();
    // Upload from here: the same dialog as the Dashboard's "Upload file".
    fireEvent.click(screen.getByRole('button', { name: 'Upload file' }));
    expect(app.openUploadModal).toHaveBeenCalledTimes(1);
  });

  it('shows an applied upload as Applied, with Details and no Discard', async () => {
    handler = url => (url === '/api/uploads' ? json(200, { data: [rec('applied', { appliedAt: '2026-10-30T09:00:00.000Z' })] }) : undefined);
    renderAt('/uploads', <UploadsHistoryView />);
    expect((await screen.findByRole('link', { name: 'Details' })).getAttribute('href')).toBe('/uploads/review?upload=up_1');
    expect(screen.getByText('Applied')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Discard/ })).toBeNull();
  });

  it('hides Upload without uploads.upload and Map columns without uploads.map', async () => {
    perms.delete('uploads.upload');
    perms.delete('uploads.map');
    renderAt('/uploads', <UploadsHistoryView />);
    await screen.findByRole('link', { name: 'Review' });
    expect(screen.queryByRole('button', { name: /Upload file/ })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Map columns' })).toBeNull();
  });
});

describe('upload modal (real mode)', () => {
  it('is not rendered without uploads.upload', () => {
    perms.delete('uploads.upload');
    renderAt('/', <UploadModal />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('create -> PUT -> complete -> poll, then opens mapping when the backend asks for it', async () => {
    class OkXHR {
      upload = { onprogress: null as null | ((e: object) => void) };
      status = 0; responseText = ''; withCredentials = false;
      onload: null | (() => void) = null; onloadend: null | (() => void) = null; onerror = null; onabort = null;
      static sent: { url: string; headers: Record<string, string> }[] = [];
      private url = ''; private headers: Record<string, string> = {};
      open(_m: string, u: string) { this.url = u; }
      setRequestHeader(k: string, v: string) { this.headers[k] = v; }
      send() { OkXHR.sent.push({ url: this.url, headers: this.headers }); queueMicrotask(() => { this.status = 200; this.onload?.(); this.onloadend?.(); }); }
    }
    vi.stubGlobal('XMLHttpRequest', OkXHR);
    handler = (url, init) => {
      if (url === '/api/uploads' && init.method === 'POST') return json(201, { data: {
        ...rec('uploading'), uploadUrl: 'https://bucket.example/k?sig=1', uploadMethod: 'PUT',
        uploadHeaders: { 'Content-Type': 'text/csv', 'x-amz-server-side-encryption': 'AES256' }, uploadUrlExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      } });
      if (url === '/api/uploads/up_1/complete') return new Response(null, { status: 204 });
      if (url === '/api/uploads/up_1') return json(200, { data: rec('needs_mapping', { headers: [], fields: [], mappingSuggestion: { fields: {}, missingRequired: [], confidence: 0 } }) });
      return undefined;
    };
    renderAt('/', <UploadModal />);
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keeta' }));
    fireEvent.change(screen.getByTestId('upload-input'), { target: { files: [new File(['a,b\n1,2'], 'k.csv', { type: 'text/csv' })] } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Upload' }));

    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/uploads/mapping?upload=up_1'));
    expect(JSON.parse(String((calls((u, m) => u === '/api/uploads' && m === 'POST')[0][1] as RequestInit).body)))
      .toEqual({ source: 'keeta', fileName: 'k.csv', size: 7, contains: 'full' });
    expect(OkXHR.sent).toEqual([{ url: 'https://bucket.example/k?sig=1', headers: { 'Content-Type': 'text/csv', 'x-amz-server-side-encryption': 'AES256' } }]);
    expect(calls(u => u === '/api/uploads/up_1/complete')).toHaveLength(1);
    expect(app.closeUploadModal).toHaveBeenCalled();
  });

  describe('the first ERP file', () => {
    class OkXHR {
      upload = { onprogress: null as null | ((e: object) => void) };
      status = 0; responseText = ''; withCredentials = false;
      onload: null | (() => void) = null; onloadend: null | (() => void) = null; onerror = null; onabort = null;
      open() {}
      setRequestHeader() {}
      send() { queueMicrotask(() => { this.status = 200; this.onload?.(); this.onloadend?.(); }); }
    }
    const erp = (status: UploadStatus, firstImport: boolean) => rec(status, { source: 'erp', fileName: 'erp.csv', summary: { ...summary, firstImport } });
    let firstImport: boolean;
    let applied: boolean;
    let applyStatus: number;
    beforeEach(() => {
      vi.stubGlobal('XMLHttpRequest', OkXHR);
      perms.add('uploads.apply');
      app.uploadModalPreselectedSource = 'erp';
      app.closeUploadModal.mockClear(); app.showToast.mockClear();
      firstImport = true; applied = false; applyStatus = 200;
      handler = (url, init) => {
        if (url === '/api/uploads' && init.method === 'POST') return json(201, { data: {
          ...rec('uploading'), source: 'erp', uploadUrl: 'https://bucket.example/k?sig=1', uploadMethod: 'PUT', uploadHeaders: {}, uploadUrlExpiresAt: new Date(Date.now() + 600_000).toISOString(),
        } });
        if (url === '/api/uploads/up_1/complete') return new Response(null, { status: 204 });
        if (url === '/api/uploads/up_1/apply' && init.method === 'POST') {
          if (applyStatus !== 200) return json(applyStatus, { error: { code: 'CONFLICT', message: 'Another apply is running' } });
          applied = true; return json(200, { data: erp('applying', firstImport) });
        }
        if (url === '/api/uploads/up_1') return json(200, { data: erp(applied ? 'applied' : 'needs_review', firstImport) });
        return undefined;
      };
    });
    afterEach(() => { app.uploadModalPreselectedSource = 'talabat'; });
    const upload = () => {
      renderAt('/uploads', <UploadModal />);
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).queryByRole('button', { name: 'Talabat' })).toBeNull();
      fireEvent.change(screen.getByTestId('upload-input'), { target: { files: [new File(['a,b\n1,2'], 'erp.csv', { type: 'text/csv' })] } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Upload' }));
    };
    const applies = () => calls((u, m) => u === '/api/uploads/up_1/apply' && m === 'POST');

    it('is applied without a review and opens the Dashboard', async () => {
      upload();
      await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'));
      expect(applies()).toHaveLength(1);
      expect(JSON.parse(String((calls((u, m) => u === '/api/uploads' && m === 'POST')[0][1] as RequestInit).body)).source).toBe('erp');
      expect(app.closeUploadModal).toHaveBeenCalled();
      expect(app.showToast).toHaveBeenCalledWith('Your ERP file was uploaded. Your products are now in Qorloop.', 'success');
    });
    it('a later ERP file goes to its review page instead', async () => {
      firstImport = false;
      upload();
      await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/uploads/review?upload=up_1'));
      expect(applies()).toHaveLength(0);
    });
    it('without uploads.apply it goes to the review page', async () => {
      perms.delete('uploads.apply');
      upload();
      await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/uploads/review?upload=up_1'));
      expect(applies()).toHaveLength(0);
    });
    it('a refused apply opens the review page and says why', async () => {
      applyStatus = 409;
      upload();
      await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/uploads/review?upload=up_1'));
      expect(applies()).toHaveLength(1);
      expect(app.showToast).toHaveBeenCalledWith(expect.stringContaining('Your ERP file was read but could not be applied'), 'error');
    });
  });

  describe('says which step failed (and logs it)', () => {
    let putStatus = 200;
    class StatusXHR {
      upload = { onprogress: null }; status = 0; responseText = ''; withCredentials = false;
      onload: null | (() => void) = null; onloadend: null | (() => void) = null; onerror = null; onabort = null;
      open() {} setRequestHeader() {}
      send() { queueMicrotask(() => { this.status = putStatus; this.onload?.(); this.onloadend?.(); }); }
    }
    const created = () => json(201, { data: {
      ...rec('uploading'), uploadUrl: 'http://127.0.0.1:8333/qorloop-uploads/k?sig=1', uploadMethod: 'PUT',
      uploadHeaders: { 'Content-Type': 'text/csv', 'x-amz-server-side-encryption': 'AES256' }, uploadUrlExpiresAt: new Date(Date.now() + 600_000).toISOString(),
    } });
    let logged: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { putStatus = 200; vi.stubGlobal('XMLHttpRequest', StatusXHR); logged = vi.spyOn(console, 'error').mockImplementation(() => undefined); });
    afterEach(() => logged.mockRestore());

    const submit = async () => {
      renderAt('/', <UploadModal />);
      fireEvent.change(screen.getByTestId('upload-input'), { target: { files: [new File(['a,b'], 'a.csv', { type: 'text/csv' })] } });
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Upload' }));
      return (await screen.findByRole('alert')).textContent ?? '';
    };

    it('create failed', async () => {
      handler = (url, init) => (url === '/api/uploads' && init.method === 'POST' ? json(503, { error: { code: 'UNAVAILABLE', message: 'Storage is not configured' } }) : undefined);
      expect(await submit()).toBe('Could not start the upload: Storage is not configured');
      expect(logged).toHaveBeenCalledWith('[uploads] upload failed at step "create"', expect.anything());
    });

    it('storage upload failed, with its HTTP status', async () => {
      putStatus = 500;
      handler = (url, init) => (url === '/api/uploads' && init.method === 'POST' ? created() : undefined);
      expect(await submit()).toBe('Storage upload failed (HTTP 500). Please try again.');
      expect(calls(u => u.endsWith('/complete'))).toHaveLength(0);
      expect(logged).toHaveBeenCalledWith('[uploads] upload failed at step "storage"', expect.anything());
    });

    it('complete failed, with the API message, and Retry calls complete again', async () => {
      let completes = 0;
      handler = (url, init) => {
        if (url === '/api/uploads' && init.method === 'POST') return created();
        if (url === '/api/uploads/up_1/complete') {
          completes++;
          return completes === 1 ? json(409, { error: { code: 'INVALID_STATE', message: 'Upload object not found in storage' } }) : json(200, { data: rec('processing') });
        }
        if (url === '/api/uploads/up_1') return json(200, { data: rec('needs_review') });
        return undefined;
      };
      expect(await submit()).toContain('The file was uploaded, but the server could not start processing it: Upload object not found in storage');
      expect(logged).toHaveBeenCalledWith('[uploads] upload failed at step "complete"', expect.anything());
      expect((within(screen.getByRole('dialog')).getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/uploads/review?upload=up_1'));
      expect(completes).toBe(2);
      expect(calls((u, m) => u === '/api/uploads' && m === 'POST')).toHaveLength(1); // no second upload record
    });
  });

  it('rejects a file over 25 MB before calling the API', () => {
    renderAt('/', <UploadModal />);
    const big = new File(['x'], 'big.xlsx');
    Object.defineProperty(big, 'size', { value: 26 * 1024 * 1024 });
    fireEvent.change(screen.getByTestId('upload-input'), { target: { files: [big] } });
    expect(screen.getByRole('alert').textContent).toMatch(/larger than 25 MB/);
    expect((within(screen.getByRole('dialog')).getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('flag off', () => {
  it('keeps the demo views (they read the demo store)', () => {
    vi.stubEnv('VITE_REAL_UPLOADS', '');
    expect(() => renderAt('/uploads', <UploadsHistoryView />)).toThrow('demo store used in real mode');
  });
});
