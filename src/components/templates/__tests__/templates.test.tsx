// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { TemplatesView } from '../../views/TemplatesView';
import { mappingChanges } from '../RealTemplatesView';
import type { TemplateSourceEntry } from '../../../api/templates';

const perms = new Set<string>();
const navigate = vi.fn();
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => ({ can: (p: string) => perms.has(p) }) }));
vi.mock('../../../context/AppContext', () => ({ useApp: () => ({ showToast: vi.fn(), navigate }) }));
vi.mock('../../../demo', () => ({ useDemo: () => { throw new Error('Real Templates must not use demo state'); }, ERP_FIELDS: [], MARKETPLACE_FIELDS: [] }));

const ERP_HEADERS = ['Barcode', 'Item Name', 'Sale Price', 'Qty', 'Cost', 'Retail Price'];
const erp = (version: number, price = 'Sale Price'): TemplateSourceEntry => ({
  source: 'erp', label: 'ERP', status: 'set_up', reason: null, outgoing: null,
  fields: [
    { key: 'barcode', label: 'Barcode', required: true }, { key: 'nameEn', label: 'Name (English)', required: true },
    { key: 'price', label: 'Price', required: true }, { key: 'stock', label: 'Stock', required: true }, { key: 'cost', label: 'Cost', required: false },
  ],
  layouts: [{
    name: 'Shop ERP', version, builtIn: false, editable: true, savedAt: '2026-11-01T10:00:00Z', lastUsedAt: '2026-11-02T10:00:00Z', usedByUploads: 2,
    mapping: { barcode: 'Barcode', nameEn: 'Item Name', price, stock: 'Qty', cost: 'Cost' },
    mapped: ['barcode', 'nameEn', 'price', 'stock', 'cost'], missingRequired: [], headers: ERP_HEADERS,
  }],
});
const rafeeq: TemplateSourceEntry = {
  source: 'rafeeq', label: 'Rafeeq', status: 'not_set_up', fields: [], layouts: [],
  reason: 'No saved layout yet. Qorloop does not know the Rafeeq file format; upload a Rafeeq file and save its column mapping to set it up.',
  outgoing: { status: 'not_ready', reason: 'No Rafeeq file has been applied yet. Apply one to generate Rafeeq files.', basedOn: null, columns: null },
};
const talabat: TemplateSourceEntry = {
  source: 'talabat', label: 'Talabat', status: 'set_up', reason: null, fields: [], layouts: [],
  outgoing: {
    status: 'ready', reason: null,
    basedOn: { fileName: 'talabat.xlsx', appliedAt: '2026-11-03T10:00:00Z', layout: { name: 'Talabat export', version: 1, current: true } },
    columns: { matchBy: { field: 'marketplaceProductId', header: 'sku' }, price: 'price', availability: 'active' },
  },
};

const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
let current: TemplateSourceEntry;
let reply: Response | null;
let fetchMock: ReturnType<typeof vi.fn>;
let clients: QueryClient[] = [];
const puts = () => fetchMock.mock.calls.filter(([, i]) => i?.method === 'PUT').map(([u, i]) => [u, JSON.parse(i.body)]);

beforeEach(() => {
  vi.stubEnv('VITE_REAL_UPLOADS', 'true');
  perms.clear(); ['uploads.view', 'settings.view', 'settings.edit'].forEach(p => perms.add(p));
  current = erp(1); reply = null;
  fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === '/api/templates/erp' && init.method === 'PUT') {
      if (reply) return reply;
      current = erp(2, JSON.parse(String(init.body)).fields.price);
      return ok(current);
    }
    if (url === '/api/templates') return ok({ items: [current, talabat, rafeeq] });
    throw new Error(`Unexpected API request ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); clients.forEach(q => q.clear()); clients = []; vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const mount = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(qc);
  render(<QueryClientProvider client={qc}><MemoryRouter><TemplatesView /></MemoryRouter></QueryClientProvider>);
};

describe('mappingChanges', () => {
  it('keeps only changed fields and sends an emptied field as null', () => {
    expect(mappingChanges({ price: 'Sale Price', cost: 'Cost', stock: 'Qty' }, { price: 'Retail Price', cost: '', stock: 'Qty' }))
      .toEqual({ price: 'Retail Price', cost: null });
  });
});

describe('real Templates screen', () => {
  it('shows saved layouts, not-set-up sources and outgoing columns from /api/templates', async () => {
    mount();
    const erpRow = await screen.findByTestId('source-erp');
    expect(within(erpRow).getByText('Shop ERP')).toBeTruthy();
    expect(within(erpRow).getByText('Sale Price')).toBeTruthy();
    const raf = screen.getByTestId('source-rafeeq');
    expect(within(raf).getByText(/does not know the Rafeeq file format/)).toBeTruthy();
    fireEvent.click(within(raf).getByRole('button', { name: /Upload a Rafeeq file/ }));
    expect(navigate).toHaveBeenCalledWith('uploads');
    const out = screen.getByTestId('outgoing-talabat');
    expect(within(out).getByText('talabat.xlsx')).toBeTruthy();
    expect(within(out).getByText('Ready')).toBeTruthy();
    expect(within(screen.getByTestId('outgoing-rafeeq')).getByText(/No Rafeeq file has been applied yet/)).toBeTruthy();
  });

  it('an Owner/Admin edits a mapping: only the changed field is sent with the expected version', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit mapping' }));
    const form = screen.getByRole('form', { name: 'Edit ERP mapping' });
    fireEvent.change(within(form).getByLabelText('Price *'), { target: { value: 'Retail Price' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save mapping' }));
    expect(await screen.findByText(/Saved as version 2/)).toBeTruthy();
    expect(puts()).toEqual([['/api/templates/erp', { name: 'Shop ERP', expectedVersion: 1, fields: { price: 'Retail Price' } }]]);
    expect(screen.getByText('Retail Price')).toBeTruthy();
  });

  it('shows the server\'s field errors under the field', async () => {
    reply = new Response(JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Invalid', details: [{ path: 'fields.price', message: 'Column "Retail Price" is not in the last ERP file' }] } }), { status: 400 });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit mapping' }));
    fireEvent.change(screen.getByLabelText('Price *'), { target: { value: 'Retail Price' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save mapping' }));
    expect(await screen.findByText('Column "Retail Price" is not in the last ERP file')).toBeTruthy();
  });

  it('a stale version reloads and says so', async () => {
    reply = new Response(JSON.stringify({ error: { code: 'CONFLICT', message: 'Stale' } }), { status: 409 });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit mapping' }));
    fireEvent.change(screen.getByLabelText('Price *'), { target: { value: 'Retail Price' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save mapping' }));
    expect(await screen.findByText(/Someone else changed this mapping/)).toBeTruthy();
    await waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => u === '/api/templates').length).toBe(2));
  });

  it('roles without settings.edit can read but not edit', async () => {
    perms.delete('settings.edit');
    mount();
    expect(await screen.findByText('Shop ERP')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit mapping' })).toBeNull();
    expect(screen.getByRole('note').textContent).toMatch(/view these mappings but not change them/);
  });
});
