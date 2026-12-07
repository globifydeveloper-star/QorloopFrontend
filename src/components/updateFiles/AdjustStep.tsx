import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronDown, Filter, ListChecks, Package, RefreshCw, Search, X, Zap } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import type { ReconMarketplaceId, ReconMarketplaceSummary, ReconRow, ReconRowType } from '../../api/recon';
import { readExportCounts, readMarketplaceSource } from '../../api/marketplaceValues';
import { pathFor } from '../../routes/paths';
import { UploadFileButton } from '../common/UploadFileButton';
import { EmptyState, ErrorState, LoadingState } from '../common/States';
import { count, priceText } from '../pricing/priceChange';
import { MarketplaceAvailability, NOT_IN_FILE, OwnAvailability, freshnessText, marketplaceName, ownSide, qatarDateTime } from '../recon/shared';
import { ExportStateBadge, ExportValueEditor, PRICE_INPUT_ATTR } from './ExportValueEditor';
import { rowState, samePrice, valuesOf } from './logic';
import { useAdjustRows } from './queries';
import { EDIT_PERMISSION, SHOW_LABELS, TYPES, TYPE_LABELS, bulkFilter, type Show, type StepProps } from './urlState';
import { BULK_LABELS, BulkValuesDialog, type BulkKind, type ToolbarKind } from './BulkValuesDialog';

/**
 * ADJUST, kept to one table: the products of the selected marketplace (server pages, urgent first) with the
 * marketplace's value, the catalogue's, and the value to export, editable in place. Above it: the file's freshness in one
 * line, a search, two quick filters (Needs a change / All products; Stock and price / Stock only / Price only), the rest
 * under "Filter", and every bulk change under "Bulk Actions". Below it: a sticky footer with the selection and one
 * primary action. Rows stay where they are after a save (their state badge changes); "Refresh the list" filters again.
 */
export const AdjustStep: React.FC<StepProps> = ({ summary: s, marketplaces, reference, state, set }) => {
  const { can } = useAuth();
  const canEdit = can(EDIT_PERMISSION);
  const name = marketplaceName(s.marketplaceId);
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const rows = useAdjustRows({ marketplaceId: s.marketplaceId, reference, show: state.show, type: state.type, q });
  const items = rows.data?.pages.flatMap(p => p.items) ?? [];
  const more = Boolean(rows.hasNextPage);
  const loadedAll = !more && !rows.isPending;

  // Selected rows belong to one list: a new marketplace, filter, search or reference starts empty.
  const listKey = `${s.marketplaceId}|${reference}|${state.show}|${state.type}|${q}`;
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  useEffect(() => { setTicked(new Set()); }, [listKey]);
  const toggle = (id: string) => setTicked(t => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allTicked = items.length > 0 && items.every(r => ticked.has(r.productId));
  const someTicked = !allTicked && items.some(r => ticked.has(r.productId));
  const tickAll = () => setTicked(allTicked ? new Set() : new Set(items.map(r => r.productId)));
  const clearTicked = () => setTicked(new Set());

  const [dialog, setDialog] = useState<DialogRequest | null>(null);
  const sources = marketplaces.filter(m => m.marketplaceId !== s.marketplaceId);
  const filter = bulkFilter(state.show, state.type, q);
  const filterSummary = [SHOW_LABELS[state.show], TYPE_LABELS[state.type], q && `matching “${q}”`].filter(Boolean).join(' · ');

  /** Tab from a price input: the same input on the next (or previous) row. */
  const focusRow = (from: string, dir: 1 | -1) => {
    const at = items.findIndex(r => r.productId === from);
    const to = items[at + dir];
    if (!to) return;
    [...document.querySelectorAll<HTMLInputElement>(`[${PRICE_INPUT_ATTR}]`)].find(el => el.getAttribute(PRICE_INPUT_ATTR) === to.productId)?.focus();
  };

  const headerBox = useRef<HTMLInputElement>(null);
  useEffect(() => { if (headerBox.current) headerBox.current.indeterminate = someTicked; }, [someTicked]);

  const n = ticked.size;
  const waiting = readExportCounts(s).waitingForExport;

  return (
    <>
      <FileStatus summary={s} />

      <section aria-labelledby="adjust-heading" className="bg-white border border-gray-200 rounded-2xl">
        {/* Title, bulk actions, filter, search */}
        <div className="flex flex-col lg:flex-row lg:items-center gap-3 px-4 sm:px-5 pt-4 sm:pt-5">
          <h2 id="adjust-heading" className="flex items-center gap-2.5 text-sm font-bold text-gray-900 lg:mr-auto">
            <span className="w-8 h-8 rounded-lg bg-[#E3FAF3] text-[#027864] flex items-center justify-center"><ListChecks className="w-4 h-4" aria-hidden /></span>
            <span aria-hidden>Update values</span><span className="sr-only">Update values on {name}</span>
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && items.length > 0 && (
              <BulkActionsMenu selected={n} loadedAll={loadedAll} rowCount={items.length} sources={sources}
                onPick={req => setDialog(req)} />
            )}
            <FilterMenu show={state.show} onShow={show => set({ show })} />
            <label className="relative flex-1 min-w-[12rem] sm:flex-none sm:w-64">
              <span className="sr-only">Search products</span>
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" aria-hidden />
              <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search products…" data-testid="adjust-search"
                className="w-full h-9 pl-9 pr-3 text-xs border border-gray-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#027864]" />
            </label>
          </div>
        </div>

        {/* Quick filters */}
        <div className="flex flex-wrap items-center gap-2 px-4 sm:px-5 pt-3">
          <Segmented label="Products" value={state.show === 'all' || state.show === 'needs' ? state.show : null}
            options={[['needs', SHOW_LABELS.needs], ['all', SHOW_LABELS.all]]} onChange={show => set({ show })} />
          <Segmented label="Values" value={state.type} options={TYPES.map(t => [t, TYPE_LABELS[t]] as [ReconRowType, string])} onChange={type => set({ type })} />
          {(state.show === 'waiting' || state.show === 'pinned' || state.show === 'blocked') && (
            <span data-testid="active-filter" className="inline-flex items-center gap-1 h-8 pl-3 pr-1 rounded-full bg-[#E3FAF3] text-xs font-semibold text-[#027864]">
              {SHOW_LABELS[state.show]}
              <button type="button" onClick={() => set({ show: 'needs' })} aria-label={`Remove the filter ${SHOW_LABELS[state.show]}`}
                className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-white/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#027864]">
                <X className="w-3.5 h-3.5" aria-hidden />
              </button>
            </span>
          )}
        </div>

        <div className="p-4 sm:p-5">
          {rows.isPending ? <LoadingState label={`Loading ${name} products…`} rows={5} />
            : rows.isError && !rows.data ? <ErrorState error={rows.error} title="We could not load the products" onRetry={() => void rows.refetch()} />
              : items.length === 0 ? (
                q ? (
                  <EmptyState title={`No products match “${q}”`} hint="Check the spelling, or search by barcode."
                    action={<button type="button" onClick={() => setSearch('')} className="mt-2 h-9 px-3.5 rounded-lg text-xs font-semibold border border-gray-300 bg-white hover:bg-gray-50">Clear search</button>} />
                ) : (
                  <EmptyState
                    title={state.show === 'needs' ? `Nothing needs a change on ${name}` : `No products: ${SHOW_LABELS[state.show].toLowerCase()}`}
                    hint={state.show === 'needs' ? 'Every listed product matches the catalogue, or you already adjusted it.' : 'Try another filter.'}
                    action={(
                      <div className="mt-2 flex flex-wrap justify-center gap-2">
                        {state.show !== 'all' && <button type="button" onClick={() => set({ show: 'all' })} className="h-9 px-3.5 rounded-lg text-xs font-semibold border border-gray-300 bg-white hover:bg-gray-50">Show all products</button>}
                        <button type="button" onClick={() => set({ step: 'export' })} className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-[#027864] hover:bg-[#02604F]">
                          Go to Export <ArrowRight className="w-3.5 h-3.5" aria-hidden />
                        </button>
                      </div>
                    )}
                  />
                )
              ) : (
                <>
                  <div className={`md:overflow-x-auto md:border md:border-gray-200 md:rounded-xl ${rows.isPlaceholderData ? 'opacity-60' : ''}`} aria-busy={rows.isFetching}>
                    <table className="w-full text-left text-xs" aria-label={`Products on ${name}`}>
                      <thead className="hidden md:table-header-group bg-gray-50 text-gray-600 font-semibold">
                        <tr>
                          {canEdit && (
                            <th scope="col" className="py-3 px-3 w-10">
                              <input ref={headerBox} type="checkbox" checked={allTicked} onChange={tickAll} aria-label="Select all visible products" className="w-4 h-4 accent-[#027864]" />
                            </th>
                          )}
                          <th scope="col" className="py-3 px-3">Product</th>
                          <th scope="col" className="py-3 px-3">{name} value</th>
                          <th scope="col" className="py-3 px-3">Catalogue value</th>
                          <th scope="col" className="py-3 px-3">Value to export</th>
                          <th scope="col" className="py-3 px-3">State</th>
                        </tr>
                      </thead>
                      <tbody className="block md:table-row-group space-y-3 md:space-y-0 md:divide-y md:divide-gray-100">
                        {items.map(r => (
                          <AdjustRow key={r.productId} row={r} marketplaceId={s.marketplaceId} reference={reference} canEdit={canEdit} fields={state.type}
                            ticked={ticked.has(r.productId)} onTick={() => toggle(r.productId)} onTabOut={dir => focusRow(r.productId, dir)} />
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-[0.6875rem] text-gray-500">
                    <span data-testid="loaded-count">{count(items.length)} {more ? 'loaded, more to load' : items.length === 1 ? 'product' : 'products'}</span>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => void rows.refetch()} disabled={rows.isFetching} title="Rows you change stay in this list with their new state until you refresh it."
                        className="inline-flex items-center gap-1 h-8 px-3 rounded-lg border border-gray-300 bg-white font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                        <RefreshCw className="w-3 h-3" aria-hidden /> Refresh the list
                      </button>
                      {more && (
                        <button type="button" onClick={() => void rows.fetchNextPage()} disabled={rows.isFetchingNextPage} className="h-8 px-3 rounded-lg border border-gray-300 bg-white font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                          {rows.isFetchingNextPage ? 'Loading…' : 'Load more'}
                        </button>
                      )}
                    </div>
                  </div>
                </>
              )}
        </div>
      </section>

      <AdjustFooter
        canEdit={canEdit} selected={n} waiting={waiting} onClear={clearTicked}
        onBack={() => set({ step: 'review' })} onExport={() => set({ step: 'export' })}
        onApply={() => setDialog({ kind: 'use_catalogue', auto: false, scope: 'ticked' })}
      />

      {dialog && (
        <BulkValuesDialog
          marketplaceId={s.marketplaceId} initialKind={dialog.kind} autoPreview={dialog.auto} initialScope={dialog.scope}
          copyFrom={dialog.copyFrom} initialCopyWhat="price"
          tickedIds={[...ticked]} filter={filter} filterSummary={filterSummary} rows={items}
          onClose={() => setDialog(null)} onApplied={clearTicked}
          onGoToExport={() => { setDialog(null); set({ step: 'export' }); }}
        />
      )}
    </>
  );
};

/** What opens the bulk dialog: the change, its products, and for "Fill from" the other marketplace. */
interface DialogRequest { kind: BulkKind; auto: boolean; scope: 'ticked' | 'filter'; copyFrom?: ReconMarketplaceId }

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

// ───────── File freshness ─────────

/** One line: green when the file is current; amber with "Upload fresh file" (for roles that may upload) when it is not. */
const FileStatus: React.FC<{ summary: ReconMarketplaceSummary }> = ({ summary: s }) => {
  const name = marketplaceName(s.marketplaceId);
  const age = freshnessText(s);
  const when = s.lastUploadAt ? `Uploaded ${qatarDateTime(s.lastUploadAt)} (Qatar time)` : undefined;
  if (!s.stale) {
    return (
      <p data-testid="adjust-file-status" data-stale="false" title={when} className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
        <CheckCircle2 className="w-4 h-4 text-emerald-600" aria-hidden /> Marketplace file is up to date.
        {age && <span className="font-normal text-gray-500">{age}.</span>}
      </p>
    );
  }
  return (
    <div role="alert" data-testid="adjust-file-status" data-stale="true" title={when}
      className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 px-4 py-2.5 rounded-xl border border-amber-200 bg-amber-50">
      <p className="flex-1 flex items-start gap-2 text-xs text-amber-900">
        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden />
        <span>
          <b>Your {name} file is outdated.</b> Upload the latest file to ensure your exported updates use current marketplace data.
          {age && <span className="text-amber-800/80"> ({age}.)</span>}
        </span>
      </p>
      <UploadFileButton source={s.marketplaceId} label="Upload fresh file" className="self-start sm:self-center shrink-0" />
    </div>
  );
};

// ───────── Menus ─────────

/**
 * A button that opens a small menu (aria menu pattern): arrow keys move between the items, Escape and a click outside
 * close it and focus goes back to the button.
 */
const Menu: React.FC<{
  label: React.ReactNode; accessibleName: string; icon: React.ElementType; testId: string; active?: boolean; align?: 'left' | 'right';
  children: (close: () => void) => React.ReactNode;
}> = ({ label, accessibleName, icon: Icon, testId, active, align = 'left', children }) => {
  const [open, setOpen] = useState(false);
  const uid = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const close = (refocus = true) => { setOpen(false); if (refocus) button.current?.focus(); };
  const enabledItems = () => [...(list.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ?? [])];

  useEffect(() => {
    if (!open) return;
    enabledItems()[0]?.focus();
    const outside = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Tab') { setOpen(false); return; }
    const all = enabledItems();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? (at + 1) % all.length : e.key === 'ArrowUp' ? (at - 1 + all.length) % all.length : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1;
    if (to >= 0 && all[to]) { e.preventDefault(); all[to].focus(); }
  };

  return (
    <div ref={box} className="relative">
      <button ref={button} type="button" data-testid={testId} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? `${uid}-menu` : undefined} aria-label={accessibleName}
        onClick={() => setOpen(o => !o)}
        onKeyDown={e => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setOpen(true); } }}
        className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#027864] ${active || open ? 'border-[#027864] text-[#027864] bg-[#F2F7F6]' : 'border-gray-300 text-gray-700 bg-white hover:bg-gray-50'}`}>
        <Icon className="w-3.5 h-3.5" aria-hidden /> {label}
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && (
        <div ref={list} id={`${uid}-menu`} role="menu" aria-label={accessibleName} onKeyDown={onKey}
          className={`absolute z-20 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-gray-200 bg-white shadow-lg py-1.5 ${align === 'right' ? 'right-0' : 'left-0'}`}>
          {children(() => close())}
        </div>
      )}
    </div>
  );
};

const MenuHeading: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div role="presentation" className="px-3 pt-2 pb-1 text-[0.625rem] font-bold uppercase tracking-wider text-gray-500">{children}</div>
);

const MenuItem: React.FC<{ onSelect: () => void; disabled?: boolean; testId?: string; children: React.ReactNode; hint?: React.ReactNode; role?: 'menuitem' | 'menuitemradio'; checked?: boolean }> = ({ onSelect, disabled, testId, children, hint, role = 'menuitem', checked }) => (
  <button type="button" role={role} aria-checked={role === 'menuitemradio' ? Boolean(checked) : undefined} aria-disabled={disabled || undefined} tabIndex={-1} data-testid={testId}
    onClick={() => { if (!disabled) onSelect(); }}
    className={`w-full flex items-start gap-2 px-3 py-2 text-left text-xs focus:outline-none ${disabled ? 'text-gray-400 cursor-not-allowed' : 'text-gray-800 hover:bg-[#F2F7F6] focus:bg-[#F2F7F6]'}`}>
    {role === 'menuitemradio' && <Check className={`w-3.5 h-3.5 mt-px shrink-0 ${checked ? 'text-[#027864]' : 'invisible'}`} aria-hidden />}
    <span className="flex-1">
      <span className="block font-semibold">{children}</span>
      {hint && <span className="block mt-0.5 font-normal text-[0.6875rem] text-gray-500">{hint}</span>}
    </span>
  </button>
);

/**
 * Every bulk change in one menu. "Selected products" changes only the selected rows; "Every product in this list" keeps
 * the one-click "Use catalogue values for all N rows" and "Fill from" another marketplace. Each opens the dialog, which
 * shows a preview and asks for a confirmation before anything changes.
 */
const BulkActionsMenu: React.FC<{
  selected: number; loadedAll: boolean; rowCount: number; sources: ReconMarketplaceSummary[]; onPick: (r: DialogRequest) => void;
}> = ({ selected, loadedAll, rowCount, sources, onPick }) => (
  <Menu label="Bulk Actions" accessibleName="Bulk Actions" icon={Zap} testId="bulk-actions">
    {close => {
      const pick = (r: DialogRequest) => { close(); onPick(r); };
      return (
        <>
          <MenuHeading>{selected > 0 ? `Selected products (${count(selected)})` : 'Selected products'}</MenuHeading>
          {selected === 0 && <p className="px-3 pb-1 text-[0.6875rem] text-gray-500">Select products in the table first.</p>}
          {(Object.keys(BULK_LABELS) as ToolbarKind[]).map(k => (
            <MenuItem key={k} disabled={selected === 0} onSelect={() => pick({ kind: k, auto: false, scope: 'ticked' })}>{BULK_LABELS[k]}</MenuItem>
          ))}
          <div role="separator" className="my-1.5 border-t border-gray-100" />
          <MenuHeading>Every product in this list</MenuHeading>
          <MenuItem testId="use-catalogue-all" onSelect={() => pick({ kind: 'use_catalogue', auto: true, scope: 'filter' })}
            hint="Removes the adjustments in this list, so the file writes the catalogue's availability and price.">
            {`Use catalogue values ${loadedAll ? `for all ${count(rowCount)} rows` : 'for every row in this list'}`}
          </MenuItem>
          {sources.map(m => {
            const source = marketplaceName(m.marketplaceId);
            return (
              <MenuItem key={m.marketplaceId} testId={`fill-from-${m.marketplaceId}`} onSelect={() => pick({ kind: 'copy', auto: false, scope: 'filter', copyFrom: m.marketplaceId })}
                hint={m.stale
                  ? <span data-testid={`fill-source-stale-${m.marketplaceId}`} className="text-amber-800">{freshnessText(m) ?? `The ${source} file is old`}; its values may be out of date.</span>
                  : `Copy the price or availability from the latest ${source} file. You choose and preview first.`}>
                Fill from {source}…
              </MenuItem>
            );
          })}
        </>
      );
    }}
  </Menu>
);

/** The less used lists: adjusted and waiting for export, pinned, blocked. */
const MORE_SHOWS: readonly Show[] = ['waiting', 'pinned', 'blocked'];

const FilterMenu: React.FC<{ show: Show; onShow: (s: Show) => void }> = ({ show, onShow }) => {
  const active = MORE_SHOWS.includes(show);
  return (
    <Menu label="Filter" accessibleName="Filter" icon={Filter} testId="filter-menu" active={active} align="right">
      {close => (
        <>
          <MenuHeading>Show only</MenuHeading>
          {MORE_SHOWS.map(s => (
            <MenuItem key={s} role="menuitemradio" checked={show === s} onSelect={() => { close(); onShow(s); }}>{SHOW_LABELS[s]}</MenuItem>
          ))}
          {active && (
            <>
              <div role="separator" className="my-1.5 border-t border-gray-100" />
              <MenuItem onSelect={() => { close(); onShow('needs'); }}>Clear filter</MenuItem>
            </>
          )}
        </>
      )}
    </Menu>
  );
};

/** A row of toggle buttons; `value` null: none of them is on (another filter is). */
function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T | null; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex p-0.5 rounded-lg bg-gray-100">
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={`h-8 px-3 rounded-md text-xs font-semibold whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#027864] ${value === v ? 'bg-white text-[#027864] shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

// ───────── Footer ─────────

/** Sticky under the table: the selection and what is adjusted on the left; Back and one primary action on the right. */
const AdjustFooter: React.FC<{
  canEdit: boolean; selected: number; waiting: number | undefined;
  onClear: () => void; onBack: () => void; onExport: () => void; onApply: () => void;
}> = ({ canEdit, selected, waiting, onClear, onBack, onExport, onApply }) => (
  <div data-testid="adjust-footer"
    className="sticky bottom-0 z-10 -mx-4 sm:mx-0 border-t sm:border border-gray-200 sm:rounded-2xl bg-white/95 backdrop-blur shadow-[0_-4px_16px_rgba(0,0,0,0.06)] px-4 py-3">
    <div className="flex flex-col sm:flex-row sm:items-center gap-3">
      <div className="flex-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
        {canEdit && (
          <span data-testid="selected-count"
            className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-lg font-semibold ${selected > 0 ? 'bg-[#E3FAF3] text-[#027864]' : 'text-gray-500'}`}>
            {selected > 0 && <CheckCircle2 className="w-4 h-4" aria-hidden />}
            {selected === 0 ? 'No products selected' : <><b className="font-bold">{count(selected)}</b> {selected === 1 ? 'product' : 'products'} selected</>}
          </span>
        )}
        {canEdit && selected > 0 && (
          <button type="button" onClick={onClear} className="font-semibold text-[#027864] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#027864] rounded">Clear selection</button>
        )}
        {waiting !== undefined && waiting > 0 && (
          <span data-testid="modified-count" className="text-gray-600"><b className="font-bold text-gray-900">{count(waiting)}</b> adjusted, waiting for export</span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button type="button" onClick={onBack}
          className="inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-xl text-sm font-semibold border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#027864]">
          <ArrowLeft className="w-4 h-4" aria-hidden /> Back
        </button>
        {canEdit && selected > 0 ? (
          <button type="button" data-testid="apply-changes" onClick={onApply}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 h-10 px-5 rounded-xl text-sm font-semibold text-white bg-[#027864] hover:bg-[#02604F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#027864]">
            Apply changes ({count(selected)} {selected === 1 ? 'product' : 'products'}) <ArrowRight className="w-4 h-4" aria-hidden />
          </button>
        ) : (
          <button type="button" data-testid="continue-to-export" onClick={onExport}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 h-10 px-5 rounded-xl text-sm font-semibold text-white bg-[#027864] hover:bg-[#02604F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#027864]">
            Continue to Export <ArrowRight className="w-4 h-4" aria-hidden />
          </button>
        )}
      </div>
    </div>
  </div>
);

// ───────── Rows ─────────

/** On a phone the cells stack into a card, each with its own label. */
const Cell: React.FC<{ label: string; children: React.ReactNode; className?: string }> = ({ label, children, className = '' }) => (
  <td className={`block md:table-cell py-1.5 md:py-3 px-3 align-top ${className}`}>
    <span className="md:hidden block text-[0.625rem] font-bold uppercase tracking-wider text-gray-500 mb-0.5">{label}</span>
    {children}
  </td>
);

/** A marketplace value that differs from the value to export: amber and bold, with words for screen readers. */
const Differs: React.FC<{ on: boolean; testId: string; className?: string; children: React.ReactNode }> = ({ on, testId, className = '', children }) => (
  <div className={`${className} ${on ? 'text-amber-800 font-semibold' : 'text-gray-900'}`} data-differs={on || undefined}>
    <span data-testid={testId}>{children}</span>
    {on && <span className="sr-only"> (differs from the value to export)</span>}
  </div>
);

const AdjustRow: React.FC<{
  row: ReconRow; marketplaceId: string; reference: StepProps['reference']; canEdit: boolean; fields: ReconRowType;
  ticked: boolean; onTick: () => void; onTabOut: (dir: 1 | -1) => void;
}> = ({ row: r, marketplaceId, reference, canEdit, fields, ticked, onTick, onTabOut }) => {
  const { can } = useAuth();
  const item = valuesOf(r);
  const own = ownSide(r, reference);
  const source = readMarketplaceSource(r.marketplaceSource);
  const cataloguePrice = item?.catalogue.price ?? (reference === 'erp' ? r.erpPrice : r.marketplacePrice);
  const catalogueAvailable = item?.catalogue.available ?? own.available;
  // What the marketplace shows against what the file will write (the catalogue's value without the values API).
  const exportAvailable = item?.export.available ?? catalogueAvailable;
  const exportPrice = item?.export.price ?? cataloguePrice;
  const availabilityDiffers = r.actualAvailable !== null && exportAvailable !== null && exportAvailable !== undefined && r.actualAvailable !== exportAvailable;
  const priceDiffers = r.actualPrice !== null && exportPrice !== null && exportPrice !== undefined && !samePrice(r.actualPrice, exportPrice);
  const needsFix = rowState(r, item).key === 'needs_fix';
  const showAvailability = fields !== 'price';
  const showPrice = fields !== 'stock';
  return (
    <tr data-testid="adjust-row" data-product={r.productId}
      className={`block md:table-row rounded-xl border border-gray-200 md:border-0 py-2 md:py-0 ${ticked ? 'bg-[#F2F7F6]' : needsFix ? 'bg-amber-50/30' : ''}`}>
      {canEdit && (
        <td className="block md:table-cell px-3 pt-1 md:py-3.5 align-top">
          <input type="checkbox" checked={ticked} onChange={onTick} aria-label={`Select ${r.nameEn}`} className="w-4 h-4 accent-[#027864]" />
        </td>
      )}
      <Cell label="Product">
        <div className="flex items-start gap-2.5 min-w-[11rem] max-w-xs">
          <span aria-hidden className="w-9 h-9 shrink-0 rounded-lg border border-gray-200 bg-gray-50 text-gray-400 flex items-center justify-center">
            <Package className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            {can('products.view')
              ? <Link to={pathFor('product-detail', r.productId)} className="block text-[0.8125rem] leading-snug font-semibold text-gray-900 hover:text-[#027864] hover:underline">{r.nameEn}</Link>
              : <span className="block text-[0.8125rem] leading-snug font-semibold text-gray-900">{r.nameEn}</span>}
            <div className="font-mono text-[0.6875rem] text-gray-500">{r.barcode}</div>
          </div>
        </div>
      </Cell>
      <Cell label={`${marketplaceName(marketplaceId)} value`}>
        {showAvailability && <Differs on={availabilityDiffers} testId="mp-now-available"><MarketplaceAvailability value={r.actualAvailable} /></Differs>}
        {showPrice && (
          <Differs on={priceDiffers} testId="mp-now-price" className="font-bold tabular-nums">
            {r.actualPrice === null ? <span className="font-normal text-gray-500">{NOT_IN_FILE}</span> : `${priceText(r.actualPrice)} QAR`}
          </Differs>
        )}
        {source && !source.isLatestFile && <div className="text-[0.6875rem] text-amber-700">From the file of {qatarDateTime(source.uploadedAt)}</div>}
      </Cell>
      <Cell label="Catalogue value">
        {showAvailability && <div data-testid="catalogue-available"><OwnAvailability available={catalogueAvailable} stock={own.stock} /></div>}
        {showPrice && <div data-testid="catalogue-price" className="font-bold tabular-nums text-gray-900">{cataloguePrice === null || cataloguePrice === undefined ? '—' : `${priceText(cataloguePrice)} QAR`}</div>}
      </Cell>
      <Cell label="Value to export">
        <ExportValueEditor row={r} marketplaceId={marketplaceId} canEdit={canEdit} onTabOut={onTabOut} fields={fields} />
      </Cell>
      <Cell label="State"><ExportStateBadge row={r} /></Cell>
    </tr>
  );
};
