import type { ReconReference, ReconRow, ReconRowsPage, ReconRowsQuery } from '../../api/recon';
import { PRICE_SOURCE_LABELS, RECON_STATUS_META, STOCK_ISSUE_META, ownSide } from './shared';

export type ReportExportKind = 'stock' | 'price';

/**
 * Every row of the report as it is filtered on screen (marketplace, stock or price, status, compare against), not only
 * the pages loaded: GET /api/recon/rows page by page (200 a page), in the report's order.
 */
export async function collectReportRows(
  read: (q: ReconRowsQuery, signal?: AbortSignal) => Promise<ReconRowsPage>,
  filter: Omit<ReconRowsQuery, 'cursor' | 'limit'>,
  signal: AbortSignal,
  progress: (loaded: number) => void,
): Promise<ReconRow[]> {
  const rows: ReconRow[] = [];
  const ids = new Set<string>(), cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await read({ ...filter, cursor, limit: 200 }, signal);
    for (const r of page.items) {
      if (ids.has(r.productId)) throw new Error('The report changed while downloading. Please try again.');
      ids.add(r.productId);
      rows.push(r);
    }
    progress(rows.length);
    cursor = page.nextCursor ?? undefined;
    if (cursor && cursors.has(cursor)) throw new Error('The download could not load the next page. Please try again.');
    if (cursor) cursors.add(cursor);
  } while (cursor);
  signal.throwIfAborted();
  return rows;
}

const availability = (v: boolean | null) => (v === null ? 'Not listed' : v ? 'Available' : 'Unavailable');

/** The report's columns as an Excel sheet. Barcodes stay text (leading zeros kept); times are Qatar time as on screen. */
export async function reportWorkbook(kind: ReportExportKind, rows: readonly ReconRow[], reference: ReconReference, marketplace: string): Promise<Uint8Array> {
  const XLSX = await import('xlsx');
  const own = reference === 'erp' ? 'ERP' : 'Catalogue';
  const qatar = (iso: string) => new Date(Date.parse(iso) + 3 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
  const headers = kind === 'stock'
    ? ['Barcode', 'SKU', 'Product', 'Issue', 'Status', 'ERP stock', 'Catalogue stock', `${own} availability`, `Availability on ${marketplace}`, 'Last updated (Qatar time)']
    : ['Barcode', 'SKU', 'Product', 'Status', `Expected price (QAR, ${reference === 'erp' ? 'ERP price' : 'your pricing'})`, `Price on ${marketplace} (QAR)`, 'Difference (QAR)', 'Price rule', 'Last updated (Qatar time)'];
  const data = rows.map(r => {
    const base = [r.barcode, r.sku ?? '', r.nameEn];
    const status = RECON_STATUS_META[r.status]?.label ?? r.status;
    if (kind === 'stock') {
      return [...base, r.stockIssue ? STOCK_ISSUE_META[r.stockIssue].label : '', status, r.erpStock, r.catalogueStock ?? r.erpStock,
        availability(ownSide(r, reference).available), availability(r.actualAvailable), qatar(r.lastUpdated)];
    }
    const diff = r.actualPrice !== null && r.expectedPrice !== null ? Math.round((r.actualPrice - r.expectedPrice) * 1000) / 1000 : null;
    return [...base, status, r.expectedPrice, r.actualPrice ?? 'Not in the file', diff,
      reference === 'erp' ? 'ERP price' : r.marketplacePriceSource ? PRICE_SOURCE_LABELS[r.marketplacePriceSource] : '', qatar(r.lastUpdated)];
  });
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...data]);
  sheet['!cols'] = headers.map(h => ({ wch: h === 'Product' ? 40 : h.length > 20 ? 26 : 18 }));
  sheet['!autofilter'] = { ref: sheet['!ref']! };
  for (let row = 1; row <= data.length; row++) {
    for (let col = 0; col < headers.length; col++) {
      const cell = sheet[XLSX.utils.encode_cell({ r: row, c: col })];
      if (cell?.t === 's') { cell.z = '@'; delete cell.f; }
      else if (cell?.t === 'n') cell.z = headers[col].includes('QAR') ? '0.000' : '0';
    }
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, kind === 'stock' ? 'Stock issues' : 'Price issues');
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }));
}
