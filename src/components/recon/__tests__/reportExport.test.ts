import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import type { ReconRow, ReconRowsPage } from '../../../api/recon';
import { collectReportRows, reportWorkbook } from '../reportExport';

const row = (id: string, over: Partial<ReconRow> = {}): ReconRow => ({
  productId: id, barcode: `0628${id}`, sku: null, nameEn: `Product ${id}`, nameAr: null, productStatus: 'active', erpStock: 3, catalogueStock: 3,
  status: 'mismatch', stockIssue: 'available_but_out_of_stock', priceMismatch: false, priceMismatchVsErp: false, priceMismatchVsMarketplace: false,
  expectedPrice: 10, erpPrice: 9, marketplacePrice: 10, marketplacePriceSource: 'default', actualPrice: 12.5, erpAvailable: false, catalogueAvailable: false,
  actualAvailable: true, lastUpdated: '2026-12-07T06:55:00.000Z', ...over,
});
const sheetOf = (bytes: Uint8Array) => {
  const book = XLSX.read(bytes, { type: 'array' });
  return { name: book.SheetNames[0], rows: XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]], { header: 1 }) };
};

describe('report download', () => {
  it('reads every page with the filters on screen, not only the rows loaded', async () => {
    const read = vi.fn(async (q: { cursor?: string }): Promise<ReconRowsPage> =>
      q.cursor ? { reference: 'marketplace', items: [row('3')], nextCursor: null } : { reference: 'marketplace', items: [row('1'), row('2')], nextCursor: 'c1' });
    const progress = vi.fn();
    const rows = await collectReportRows(read, { marketplaceId: 'talabat', type: 'stock', status: 'missing_from_erp', reference: 'marketplace' }, new AbortController().signal, progress);
    expect(rows.map(r => r.productId)).toEqual(['1', '2', '3']);
    expect(read.mock.calls.map(c => c[0])).toEqual([
      { marketplaceId: 'talabat', type: 'stock', status: 'missing_from_erp', reference: 'marketplace', cursor: undefined, limit: 200 },
      { marketplaceId: 'talabat', type: 'stock', status: 'missing_from_erp', reference: 'marketplace', cursor: 'c1', limit: 200 },
    ]);
    expect(progress).toHaveBeenLastCalledWith(3);
  });

  it('stock issues: the report columns in words, barcodes kept as text, Qatar time', async () => {
    const { name, rows } = sheetOf(await reportWorkbook('stock', [row('1')], 'marketplace', 'Talabat'));
    expect(name).toBe('Stock issues');
    expect(rows[0]).toEqual(['Barcode', 'SKU', 'Product', 'Issue', 'Status', 'ERP stock', 'Catalogue stock', 'Catalogue availability', 'Availability on Talabat', 'Last updated (Qatar time)']);
    expect(rows[1]).toEqual(['06281', '', 'Product 1', 'Available but out of stock', 'Mismatch', 3, 3, 'Unavailable', 'Available', '2026-12-07 09:55']);
  });

  it('price issues: expected, marketplace price and the difference', async () => {
    const { name, rows } = sheetOf(await reportWorkbook('price', [row('1'), row('2', { actualPrice: null })], 'marketplace', 'Snoonu'));
    expect(name).toBe('Price issues');
    expect(rows[0]).toEqual(['Barcode', 'SKU', 'Product', 'Status', 'Expected price (QAR, your pricing)', 'Price on Snoonu (QAR)', 'Difference (QAR)', 'Price rule', 'Last updated (Qatar time)']);
    expect(rows[1].slice(3, 7)).toEqual(['Mismatch', 10, 12.5, 2.5]);
    expect(rows[2][5]).toBe('Not in the file');
  });
});
