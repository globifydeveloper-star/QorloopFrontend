import React from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { activeOffersApi } from '../../api/activeOffers';
import { pathFor } from '../../routes/paths';
import { money2, qatarDateTime } from '../../lib/format';

/**
 * A current offer overrides the regular price on every enabled marketplace. Shown as a plain side panel next to the
 * marketplace cards on the Dashboard, so it informs without competing with them.
 */
export const ActiveOffersDashboard: React.FC = () => {
  const offers = useInfiniteQuery({
    queryKey: ['pricing', 'active-offers'],
    queryFn: ({ pageParam, signal }) => activeOffersApi.list(pageParam, 20, signal),
    initialPageParam: 1,
    getNextPageParam: last => last.page * last.limit < last.total ? last.page + 1 : undefined,
    refetchInterval: 60_000,
    retry: false,
  });
  const first = offers.data?.pages[0];
  const rows = offers.data?.pages.flatMap(p => p.items) ?? [];

  return (
    <section aria-label="Offers running now" className="bg-white border border-gray-200 rounded-2xl p-5">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-base font-bold text-gray-900">Offers running now</h2>
        {first && <span className="shrink-0 text-sm text-gray-500">{first.total} running</span>}
      </div>
      <p className="mt-1 text-sm text-gray-500">An offer price applies on every marketplace where the product is listed.</p>

      {offers.isPending ? <p role="status" className="mt-4 text-sm text-gray-500">Loading offers…</p>
        : offers.isError && !first ? (
          <p role="alert" className="mt-4 text-sm text-red-700">We could not load the offers. <button type="button" onClick={() => void offers.refetch()} className="font-semibold underline">Try again</button></p>
        ) : first?.total === 0 ? (
          <p className="mt-4 text-sm text-gray-500">No offers are running now.</p>
        ) : (
          <>
            <ul className="mt-3 divide-y divide-gray-100">
              {rows.map(o => (
                <li key={o.productId} className="py-3 text-sm">
                  <Link to={pathFor('product-detail', o.productId)} className="font-semibold text-gray-900 hover:text-[#027864] hover:underline">{o.nameEn}</Link>
                  <span className="block font-mono text-xs text-gray-500">{o.barcode}</span>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-2 text-gray-700">
                    <span className="sr-only">ERP price (QAR)</span><span className="font-mono text-gray-400 line-through">{money2(o.erpPrice)}</span>
                    <span className="sr-only">Offer price (QAR)</span><span className="font-mono font-semibold text-gray-900">{money2(o.price)}</span>
                    <span className="text-xs text-gray-500">QAR</span>
                  </div>
                  <div className="mt-0.5 text-xs text-gray-500">
                    <span>{o.validFrom ? qatarDateTime(o.validFrom) : 'No start date'}</span>
                    {' – '}
                    <span>{o.validUntil ? qatarDateTime(o.validUntil) : 'No end date'}</span>
                  </div>
                </li>
              ))}
            </ul>
            {offers.isFetchNextPageError && <p role="alert" className="mt-3 text-sm text-red-700">We could not load more offers. <button type="button" onClick={() => void offers.fetchNextPage()} className="font-semibold underline">Try again</button></p>}
            {offers.hasNextPage && <button type="button" disabled={offers.isFetchingNextPage} onClick={() => void offers.fetchNextPage()} className="mt-3 rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 disabled:opacity-50">{offers.isFetchingNextPage ? 'Loading…' : `Show more (${rows.length} of ${first?.total ?? 0})`}</button>}
          </>
        )}
    </section>
  );
};
