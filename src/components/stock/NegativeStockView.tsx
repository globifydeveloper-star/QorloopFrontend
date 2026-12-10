import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { qatarDateTime } from '../../lib/format';
import { pathFor } from '../../routes/paths';
import { EmptyState, ErrorState, LoadingState, friendlyError } from '../common/States';
import { NoAccessPage } from '../auth/SystemPages';
import { count } from '../pricing/priceChange';
import { STOCK_PAGE_SIZE, stockApi } from '../../api/stock';
import { negativeStockKey } from './queries';

/**
 * Negative inventory (GET /api/catalogue/stock/negative): products whose latest ERP stock was below 0, furthest below 0
 * first. The product's ERP stock is stored as 0; the list shows what the ERP reported next to the catalogue stock.
 * Read-only: the stock itself is edited on the product page.
 */
export const NegativeStockView: React.FC = () => {
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: negativeStockKey(page),
    queryFn: ({ signal }) => stockApi.negative(page, STOCK_PAGE_SIZE, signal),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const data = q.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const rows = data?.rows ?? [];

  // The server said no (the navigation hides the link without products.view; the server still decides).
  if (q.isError && !data && friendlyError(q.error).kind === 'forbidden') return <NoAccessPage />;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      <div>
        <div className="flex items-center gap-1.5 text-xs text-gray-500 mb-1">
          <Link to={pathFor('catalogue')} className="text-blue-600 hover:underline">Catalogue</Link>
          <span>/</span>
          <span className="text-gray-700">Negative inventory</span>
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">Negative inventory</h1>
        <p className="text-xs text-gray-500 mt-0.5">
          Products the ERP shows below 0 in its latest file, furthest below 0 first. Times are Qatar time.
        </p>
      </div>

      <div role="note" className="flex items-start gap-2 p-3 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900">
        <Info className="w-4 h-4 shrink-0 text-blue-600" aria-hidden />
        <span>Qorloop stores the ERP stock of these products as 0. The ERP stock column shows what the ERP reported, so you can correct it in your ERP.</span>
      </div>

      <div className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden">
        {q.isPending ? (
          <LoadingState label="Loading negative inventory…" rows={6} />
        ) : q.isError && !data ? (
          <ErrorState error={q.error} title="We could not load the negative inventory" onRetry={() => void q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="No negative inventory" hint="The latest ERP file has no product with a stock below 0." />
        ) : (
          <div className="overflow-x-auto" aria-busy={q.isFetching}>
            <table className={`w-full text-left text-xs ${q.isPlaceholderData ? 'opacity-60' : ''}`}>
              <thead className="bg-[#F2F7F6] text-gray-500 uppercase font-semibold text-[0.6875rem] tracking-wider border-b border-gray-100">
                <tr>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3 text-right">ERP stock</th>
                  <th className="px-4 py-3 text-right">Catalogue stock</th>
                  <th className="px-4 py-3">Last updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-gray-700">
                {rows.map(r => (
                  <tr key={r.productId} data-testid="negative-row" className="hover:bg-gray-50">
                    <td className="px-4 py-3 min-w-[12.5rem]">
                      <Link to={pathFor('product-detail', r.productId)} className="font-semibold text-gray-900 hover:text-[#027864] hover:underline">{r.nameEn}</Link>
                      {r.nameAr && <div dir="rtl" lang="ar" className="text-[0.75rem] text-gray-500 text-left">{r.nameAr}</div>}
                      <div className="font-mono text-[0.75rem] text-gray-500">{r.barcode}</div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-amber-700" data-testid="erp-negative-stock">{count(r.erpNegativeStock)}</td>
                    <td className="px-4 py-3 text-right font-mono" data-testid="catalogue-stock">
                      {count(r.catalogueStock)}
                      {r.source === 'owner' && <div data-testid="set-by-owner" className="text-[0.75rem] text-gray-500 font-sans">Set by owner</div>}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap" data-testid="updated-at">{qatarDateTime(r.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.total > 0 && (
          <div className="p-3 border-t border-gray-100 text-xs text-gray-500 flex items-center justify-between">
            <span data-testid="negative-total">{count(data.total)} {data.total === 1 ? 'product' : 'products'} below 0</span>
            <span className="flex items-center gap-2">
              <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="px-2 py-1 border rounded disabled:opacity-40">Previous</button>
              <span>Page {page} of {pages}</span>
              <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} className="px-2 py-1 border rounded disabled:opacity-40">Next</button>
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
