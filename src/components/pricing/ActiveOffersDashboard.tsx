import React, { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { BadgePercent, ChevronRight } from 'lucide-react';
import { activeOffersApi } from '../../api/activeOffers';
import { pathFor } from '../../routes/paths';
import { money2, qatarDateTime } from '../../lib/format';

/**
 * A current offer overrides the regular price on every enabled marketplace. Shown on the Dashboard as a card like the
 * Negative inventory card (icon, title, count) and the same size; clicking it opens the running offers in a scrolling
 * list inside it, and clicking again closes them.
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
  const [open, setOpen] = useState(false);
  const openable = Boolean(first && first.total > 0);

  return (
    <section aria-label="Offers running now" className="bg-white border border-[#BDEBDD] rounded-2xl shadow-xs p-4">
      {/* The header is the toggle: same size as the Negative inventory card, it opens and closes the list of offers. */}
      <button type="button" disabled={!openable} aria-expanded={openable ? open : undefined} aria-controls={openable ? 'active-offers-list' : undefined}
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-3 text-left rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#027864] disabled:cursor-default">
        <span className="w-11 h-11 rounded-full flex items-center justify-center shrink-0 bg-[#E3FAF3] text-[#027864]"><BadgePercent className="w-5 h-5" aria-hidden /></span>
        <span className="block min-w-0 flex-1">
          <span className="block text-xs font-semibold text-gray-600">Offers running now</span>
          {first && <span data-testid="offers-count" className="block mt-0.5 text-2xl leading-tight font-bold tracking-tight text-[#0B6B5C]">{first.total.toLocaleString('en-US')}</span>}
          {/* One line, like the Negative inventory card, so both cards are the same height. */}
          <span className="block text-xs text-gray-500 truncate" title="An offer price applies on every marketplace where the product is listed.">
            {offers.isPending ? <span role="status">Loading offers…</span>
              : first?.total === 0 ? 'No offers are running now.'
              : first ? `${first.total === 1 ? 'offer' : 'offers'} running on every marketplace` : 'Offer prices apply on every marketplace'}
          </span>
        </span>
        {openable && <ChevronRight className={`w-4 h-4 shrink-0 text-[#027864] transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />}
      </button>

      {offers.isError && !first ? (
          <p role="alert" className="mt-4 text-sm text-red-700">We could not load the offers. <button type="button" onClick={() => void offers.refetch()} className="font-semibold underline">Try again</button></p>
        ) : !openable || !open ? null : (
          <>
            <ul id="active-offers-list" className="mt-3 max-h-72 overflow-y-auto pr-1 border-t border-gray-100 divide-y divide-gray-100">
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
