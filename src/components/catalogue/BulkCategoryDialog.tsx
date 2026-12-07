import React, { useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FolderTree, X } from 'lucide-react';
import type { Category, CategoryNode } from '../../api/categories';
import { productsApi, type ProductItem } from '../../api/products';
import { useApp } from '../../context/AppContext';
import { CATEGORIES_KEY, CategoryOptions, isConflict, productErrors, storeProduct } from './shared';

/** At most this many PATCH calls in flight at once. */
const CONCURRENCY = 4;

type Failure = { product: ProductItem; message: string };
type Phase = { phase: 'choose' } | { phase: 'applying'; done: number } | { phase: 'done'; saved: number; unchanged: number; failures: Failure[] };

/**
 * Bulk category (products.edit): put the ticked products into one category (and, optionally, one of its subcategories).
 * The API has no bulk "set category" call, so this sends PATCH /api/products/:id for each ticked product, a few at a
 * time, each with its own expectedUpdatedAt. Products already there are skipped; a product that changed since the list
 * loaded (409) or that the backend refuses is listed afterwards, and the others are still saved.
 */
export const BulkCategoryDialog: React.FC<{
  products: ProductItem[];
  tree: CategoryNode[] | undefined;
  names: Map<string, Category>;
  onClose: () => void;
  onApplied: () => void;
}> = ({ products, tree, names, onClose, onApplied }) => {
  const uid = useId();
  const qc = useQueryClient();
  const { showToast } = useApp();
  const [categoryId, setCategoryId] = useState('');
  const [subcategoryId, setSubcategoryId] = useState('');
  const [state, setState] = useState<Phase>({ phase: 'choose' });
  const running = useRef(false);

  const subcategories = tree?.find(c => c.id === categoryId)?.children ?? [];
  const applying = state.phase === 'applying';
  const close = () => { if (!applying) onClose(); };
  const target = categoryId ? `${names.get(categoryId)?.nameEn ?? 'Category'}${subcategoryId ? ` › ${names.get(subcategoryId)?.nameEn ?? 'Subcategory'}` : ''}` : '';
  const toChange = products.filter(p => p.categoryId !== categoryId || (p.subcategoryId ?? '') !== subcategoryId);
  const already = products.length - toChange.length;

  const apply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!categoryId || running.current || toChange.length === 0) return;
    running.current = true;
    setState({ phase: 'applying', done: 0 });
    const failures: Failure[] = [];
    let saved = 0;
    let next = 0;
    const worker = async () => {
      while (next < toChange.length) {
        const p = toChange[next++];
        try {
          const updated = await productsApi.update(p.id, { categoryId, subcategoryId: subcategoryId || null, expectedUpdatedAt: p.updatedAt });
          storeProduct(qc, updated);
          saved++;
        } catch (err) {
          const errs = productErrors(err);
          failures.push({
            product: p,
            message: isConflict(err) ? 'Changed since the list loaded; reload and try again.'
              : errs.fields.categoryId ?? errs.fields.subcategoryId ?? errs.general ?? 'Could not save.',
          });
        }
        setState({ phase: 'applying', done: saved + failures.length });
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, toChange.length) }, worker));
    running.current = false;
    void qc.invalidateQueries({ queryKey: CATEGORIES_KEY });
    void qc.invalidateQueries({ queryKey: ['activity'] });
    if (failures.length > 0) void qc.invalidateQueries({ queryKey: ['products', 'list'] });
    if (saved > 0) {
      showToast(`${saved} ${saved === 1 ? 'product' : 'products'} moved to ${target}`, 'success');
      onApplied();
    }
    setState({ phase: 'done', saved, unchanged: already, failures });
  };

  const select = 'h-9 w-full px-2 text-sm border border-gray-300 rounded-lg bg-white disabled:bg-gray-50 disabled:text-gray-500';
  const plural = (n: number) => `${n} ${n === 1 ? 'product' : 'products'}`;

  return (
    <div className="fixed inset-0 z-30 flex items-start justify-center overflow-y-auto bg-black/30 p-4" onKeyDown={e => e.key === 'Escape' && close()}>
      <div role="dialog" aria-modal="true" aria-label="Bulk category" className="w-full max-w-lg my-16 rounded-2xl bg-white shadow-xl">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-gray-100">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#E3FAF3] text-[#027864]"><FolderTree className="w-4 h-4" aria-hidden="true" /></span>
            <div>
              <h2 className="text-base font-bold text-gray-900">Bulk category</h2>
              <p className="text-xs text-gray-500">
                {products.length === 1 ? `Put "${products[0].nameEn}" into a category.` : `Put the ${plural(products.length)} you ticked into one category.`}
              </p>
            </div>
          </div>
          <button onClick={close} disabled={applying} aria-label="Close" className="text-gray-400 hover:text-gray-600 disabled:opacity-40"><X className="w-4 h-4" /></button>
        </div>

        {state.phase === 'done' ? (
          <div className="px-6 py-5 space-y-4" role="status">
            <div className="flex items-start gap-2 text-sm text-gray-900">
              <CheckCircle2 className="w-5 h-5 shrink-0 text-[#027864]" aria-hidden="true" />
              <div>
                <p className="font-semibold">{state.saved > 0 ? `${plural(state.saved)} moved to ${target}` : 'No product was moved'}</p>
                {state.unchanged > 0 && <p className="text-xs text-gray-500">{`${plural(state.unchanged)} already there.`}</p>}
              </div>
            </div>
            {state.failures.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <p className="font-semibold">{`${plural(state.failures.length)} not moved:`}</p>
                <ul className="mt-1.5 max-h-48 overflow-y-auto space-y-1">
                  {state.failures.map(f => <li key={f.product.id}><span className="font-semibold">{f.product.nameEn}</span>{` — ${f.message}`}</li>)}
                </ul>
              </div>
            )}
            <div className="flex justify-end">
              <button type="button" onClick={onClose} className="h-9 px-4 rounded-lg text-sm font-semibold text-white bg-[#027864] hover:bg-[#02604F]">Done</button>
            </div>
          </div>
        ) : (
          <form aria-label="Choose the category" onSubmit={e => void apply(e)} className="px-6 py-5 space-y-4">
            <fieldset disabled={applying} className="space-y-3">
              <label className="block">
                <span className="block text-xs font-semibold text-gray-700 mb-1">Category</span>
                <select autoFocus id={`${uid}-cat`} value={categoryId} onChange={e => { setCategoryId(e.target.value); setSubcategoryId(''); }} className={select}>
                  <option value="">Choose a category</option>
                  <CategoryOptions tree={tree} />
                </select>
              </label>
              <label className="block">
                <span className="block text-xs font-semibold text-gray-700 mb-1">Subcategory <span className="font-normal text-gray-400">(optional)</span></span>
                <select value={subcategoryId} disabled={!categoryId || subcategories.length === 0} onChange={e => setSubcategoryId(e.target.value)} className={select}>
                  <option value="">{categoryId && subcategories.length === 0 ? 'No subcategories' : 'No subcategory'}</option>
                  {subcategories.map(s => <option key={s.id} value={s.id}>{s.nameEn}</option>)}
                </select>
              </label>
            </fieldset>
            {categoryId && (
              <p data-testid="bulk-category-summary" className="text-xs text-gray-600">
                {toChange.length === 0 ? `Every ticked product is already in ${target}.`
                  : `${plural(toChange.length)} will move to ${target}.${already > 0 ? ` ${plural(already)} already there.` : ''}`}
              </p>
            )}
            {applying && <p role="status" className="text-xs text-gray-600">{`Saving… ${state.done} of ${toChange.length}`}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={close} disabled={applying} className="h-9 px-4 rounded-lg text-sm font-semibold border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={!categoryId || applying || toChange.length === 0} className="h-9 px-4 rounded-lg text-sm font-semibold text-white bg-[#027864] hover:bg-[#02604F] disabled:opacity-50">
                {applying ? 'Saving…' : toChange.length > 0 && categoryId ? `Move ${plural(toChange.length)}` : 'Move products'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
