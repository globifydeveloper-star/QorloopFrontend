import React, { useState } from 'react';
import { UploadFileButton } from '../common/UploadFileButton';
import { AlertTriangle, ArrowRight, CheckCircle2, ChevronDown, DollarSign, Package } from 'lucide-react';
import { readExportCounts } from '../../api/marketplaceValues';
import { HOW_IT_WORKS } from '../../content/howItWorks';
import { CompareAgainstToggle } from '../common/CompareAgainstToggle';
import { count } from '../pricing/priceChange';
import { REFERENCE_IN_TEXT, freshnessText, marketplaceName, qatarDateTime } from '../recon/shared';
import type { Show, StepProps } from './urlState';

/**
 * REVIEW, kept to what a first-time user needs: is the marketplace file fresh (the Dashboard's rule: summary.stale,
 * from the store's staleHours), how many products need a stock or a price update, and one way on. Waiting, pinned and
 * blocked counts are a quiet line of links into Adjust; the price used for the comparison sits under
 * "Advanced pricing settings" (open by itself when the ERP price is in use, so its warning is never hidden).
 */
export const ReviewStep: React.FC<StepProps> = ({ summary: s, reference, state, set }) => {
  const name = marketplaceName(s.marketplaceId);
  const c = readExportCounts(s);
  const go = (show: Show) => set({ step: 'adjust', show });
  const cards = [
    { key: 'stock' as const, label: 'Stock updates', hint: s.stock === 1 ? 'product needs a stock change' : 'products need a stock change', value: s.stock, icon: Package },
    { key: 'price' as const, label: 'Price updates', hint: s.price === 1 ? 'product needs a price change' : 'products need a price change', value: s.price, icon: DollarSign },
  ].filter(card => card.value > 0);
  const handled = ([
    ['waiting', 'waiting for export', c.waitingForExport],
    ['pinned', 'pinned', c.pinned],
    ['blocked', 'blocked', c.blocked],
  ] as const).filter(([, , n]) => n);

  return (
    <section aria-labelledby="review-heading" className="bg-white border border-gray-200 rounded-2xl p-5 sm:p-6 space-y-5">
      <h2 id="review-heading" className="sr-only">Review {name}</h2>

      <FileAge summary={s} />

      {cards.length > 0 ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {cards.map(({ key, ...card }) => (
            <SummaryCard key={key} {...card} testId={`count-${key}`}
              onClick={() => set({ step: 'adjust', show: 'needs', type: key })} />
          ))}
        </div>
      ) : (
        <p data-testid="nothing-to-update" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-4 text-sm font-semibold text-emerald-900">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" aria-hidden /><span>No stock or price updates needed on {name}.</span>
        </p>
      )}

      {handled.length > 0 && (
        <p data-testid="handled-counts" className="text-xs text-gray-500">
          Already handled:{' '}
          {handled.map(([show, label, n], i) => (
            <React.Fragment key={show}>
              {i > 0 && ' · '}
              <button type="button" data-testid={`count-${show}`} onClick={() => go(show)}
                className="font-semibold text-gray-700 underline decoration-gray-300 underline-offset-2 hover:text-[#027864] hover:decoration-[#027864] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#027864] rounded">
                {count(n!)} {label}
              </button>
            </React.Fragment>
          ))}
        </p>
      )}

      <AdvancedPricing reference={reference} isDefault={state.reference === undefined} onChange={r => set({ reference: r })} />

      <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-3 pt-4 border-t border-gray-100">
        {s.stale && (
          <p data-testid="continue-note" className="sm:mr-auto text-xs text-gray-600">
            You can adjust values now. Upload the latest {name} file before you export, so the export does not undo changes made on {name}.
          </p>
        )}
        <button type="button" onClick={() => set({ step: 'adjust' })}
          className="inline-flex items-center justify-center gap-2 h-11 px-6 rounded-xl text-sm font-semibold text-white bg-[#027864] hover:bg-[#02604F] shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#027864]">
          Continue to adjustments <ArrowRight className="w-4 h-4" aria-hidden />
        </button>
      </div>
    </section>
  );
};

/**
 * The file's freshness in one line: green when up to date; amber with "Upload latest file" when out of date (the
 * button shows for roles that may upload). Also shown at the top of Adjust when the file is out of date.
 */
export const FileAge: React.FC<{ summary: StepProps['summary'] }> = ({ summary: s }) => {
  const name = marketplaceName(s.marketplaceId);
  const age = freshnessText(s) ?? `${name} upload time unknown`;
  const when = s.lastUploadAt ? `Uploaded ${qatarDateTime(s.lastUploadAt)} (Qatar time)` : undefined;
  if (!s.stale) {
    return (
      <p data-testid="file-age" data-stale="false" title={when} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-800">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" aria-hidden /> Your {name} file is up to date.
        </span>
        <span className="text-xs text-gray-500">{age}.</span>
      </p>
    );
  }
  return (
    <div role="alert" data-testid="file-age" data-stale="true" title={when}
      className="flex flex-col sm:flex-row sm:items-center gap-3 px-4 py-3 rounded-xl border border-amber-200 bg-amber-50">
      <AlertTriangle className="hidden sm:block w-4 h-4 text-amber-600 shrink-0" aria-hidden />
      <div className="flex-1 text-sm text-amber-900">
        <span className="font-semibold">Your {name} file is outdated.</span> Upload the latest file before exporting updates.
        <span className="block text-xs text-amber-800/80">{age}.</span>
      </div>
      <UploadFileButton source={s.marketplaceId} label="Upload latest file" variant="primary" className="self-start sm:self-center" />
    </div>
  );
};

const SummaryCard: React.FC<{ label: string; hint: string; value: number; icon: React.ElementType; testId: string; onClick: () => void }> = ({ label, hint, value, icon: Icon, testId, onClick }) => (
  <button type="button" onClick={onClick} aria-label={`${label}: ${value}. Show them`}
    className="group text-left rounded-2xl border border-gray-200 bg-[#F8FBFA] p-5 hover:border-[#027864]/40 hover:bg-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#027864]">
    <span className="flex items-center justify-between">
      <span className="inline-flex items-center gap-2 text-sm font-semibold text-gray-700">
        <span className="w-8 h-8 rounded-lg bg-[#E3FAF3] text-[#027864] flex items-center justify-center"><Icon className="w-4 h-4" aria-hidden /></span>
        {label}
      </span>
      <ArrowRight className="w-4 h-4 text-gray-300 group-hover:text-[#027864]" aria-hidden />
    </span>
    <span data-testid={testId} className="mt-4 block text-4xl font-bold tracking-tight text-gray-900">{count(value)}</span>
    <span className="mt-1 block text-xs text-gray-500">{hint}</span>
  </button>
);

/** The comparison price (Catalogue pricing or the ERP price), folded away; unchanged behaviour, store default first. */
const AdvancedPricing: React.FC<{ reference: StepProps['reference']; isDefault: boolean; onChange: (r: StepProps['reference']) => void }> = ({ reference, isDefault, onChange }) => {
  const [open, setOpen] = useState(reference === 'erp');
  const shown = open || reference === 'erp';
  return (
    <div className="rounded-xl border border-gray-200">
      <button type="button" aria-expanded={shown} aria-controls="advanced-pricing" data-testid="advanced-pricing-toggle"
        onClick={() => setOpen(!shown)}
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left text-sm font-semibold text-gray-700 hover:bg-gray-50 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#027864]">
        Advanced pricing settings
        <span className="inline-flex items-center gap-2 text-xs font-normal text-gray-500">
          {reference === 'erp' && <AlertTriangle className="w-3.5 h-3.5 text-amber-600" aria-hidden />}
          {reference === 'erp' ? 'ERP price (advanced)' : 'Catalogue pricing'}
          <ChevronDown className={`w-4 h-4 transition-transform ${shown ? 'rotate-180' : ''}`} aria-hidden />
        </span>
      </button>
      {shown && (
        <div id="advanced-pricing" className="px-4 pb-4 space-y-2">
          <CompareAgainstToggle value={reference} onChange={onChange} />
          <p data-testid="reference-used" className="text-xs text-gray-600">
            Using <b>{REFERENCE_IN_TEXT[reference]}</b>{isDefault ? ' (your store default)' : ''}.
          </p>
          {reference === 'erp' && (
            <p role="alert" data-testid="erp-warning" className="flex items-start gap-2 px-3 py-2.5 rounded-lg border border-amber-200 bg-amber-50 text-xs font-semibold text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden /><span>{HOW_IT_WORKS.compareWarning}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
};
