import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, CheckCircle2, Database, FileSpreadsheet, Pencil, Upload } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useApp } from '../../context/AppContext';
import { ApiError } from '../../api/client';
import { friendlyError } from '../../api/errors';
import {
  TEMPLATES_KEY, templatesApi, type TemplateLayout, type TemplateSource, type TemplateSourceEntry,
} from '../../api/templates';
import { qatarDateTime } from '../../lib/format';
import { ErrorState, LoadingState } from '../common/States';
import { MarketplaceBadge } from '../common/MarketplaceBadge';
import { FieldError, inputCls } from '../pricing/shared';

/** Only the fields whose header changed; an emptied field is sent as null (unmapped). */
export function mappingChanges(before: Record<string, string | null>, draft: Record<string, string>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [key, raw] of Object.entries(draft)) {
    const next = raw.trim() || null;
    if (next !== (before[key] ?? null)) out[key] = next;
  }
  return out;
}

export const RealTemplatesView: React.FC = () => {
  const { can } = useAuth();
  const q = useQuery({ queryKey: TEMPLATES_KEY, queryFn: ({ signal }) => templatesApi.list(signal), retry: false });
  const items = q.data?.items ?? [];
  const marketplaces = items.filter(e => e.outgoing);
  const editable = can('settings.edit');

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">File mapping</h1>
        <p className="text-sm text-gray-500 mt-1">
          How Qorloop reads the files you upload, and which columns it writes in the files you send back to each marketplace.
        </p>
      </div>
      {!editable && <p role="note" className="text-xs text-gray-600">You can view these mappings but not change them. An Owner or Admin can edit them.</p>}

      {q.isPending ? <LoadingState label="Loading file mappings…" rows={5} />
        : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        : <>
          <section aria-label="Incoming files" className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100">
              <h2 className="text-base font-semibold text-gray-900">Incoming files: how Qorloop reads each file</h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Every source names its columns differently. A saved layout tells Qorloop which column is the barcode, the price, the stock, and so on.
                Edits apply to the next upload; files already applied are not changed.
              </p>
            </div>
            <div className="divide-y divide-gray-100">
              {items.map(e => <SourceRow key={e.source} entry={e} editable={editable} />)}
            </div>
          </section>

          <section aria-label="Outgoing files" className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100">
              <h2 className="text-base font-semibold text-gray-900">Outgoing files: what Qorloop writes for each marketplace</h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Generated files follow the columns of the last applied file for each marketplace.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F2F7F6] text-gray-500 uppercase font-semibold text-[0.625rem] tracking-wider border-b border-gray-100">
                  <tr>
                    <th className="px-6 py-3.5">Marketplace</th>
                    <th className="px-4 py-3.5">Based on</th>
                    <th className="px-4 py-3.5">Match by</th>
                    <th className="px-4 py-3.5">Price column</th>
                    <th className="px-4 py-3.5">Availability column</th>
                    <th className="px-4 py-3.5 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-gray-700 font-medium">
                  {marketplaces.map(e => <OutgoingRow key={e.source} entry={e} />)}
                </tbody>
              </table>
            </div>
          </section>
        </>}
    </div>
  );
};

const SourceLabel: React.FC<{ entry: TemplateSourceEntry }> = ({ entry }) =>
  entry.source === 'erp'
    ? <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-gray-900 text-white"><Database className="w-3.5 h-3.5" /> ERP export</span>
    : <MarketplaceBadge marketplace={entry.source} />;

const SourceRow: React.FC<{ entry: TemplateSourceEntry; editable: boolean }> = ({ entry, editable }) => {
  const { navigate } = useApp();
  return (
    <div className="px-6 py-4 flex flex-col sm:flex-row sm:items-start gap-4 sm:gap-6" data-testid={`source-${entry.source}`}>
      <div className="w-40 shrink-0 pt-0.5">
        <SourceLabel entry={entry} />
        <div className="mt-2">
          {entry.status === 'set_up'
            ? <span className="inline-flex items-center gap-1 text-[0.6875rem] font-semibold text-emerald-700"><CheckCircle2 className="w-3 h-3" /> Set up</span>
            : <span className="inline-flex items-center gap-1 text-[0.6875rem] font-semibold text-amber-700"><AlertCircle className="w-3 h-3" /> Not set up yet</span>}
        </div>
      </div>
      <div className="flex-1 min-w-0 space-y-4">
        {entry.layouts.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-gray-500">{entry.reason}</p>
            <button type="button" onClick={() => navigate('uploads')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#027864] hover:bg-[#02604F] text-white">
              <Upload className="w-3.5 h-3.5" /> Upload a {entry.label} file
            </button>
          </div>
        ) : entry.layouts.map(l => <LayoutCard key={l.name} entry={entry} layout={l} editable={editable && l.editable} />)}
      </div>
    </div>
  );
};

const LayoutCard: React.FC<{ entry: TemplateSourceEntry; layout: TemplateLayout; editable: boolean }> = ({ entry, layout, editable }) => {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState('');
  const labelOf = (key: string) => entry.fields.find(f => f.key === key)?.label ?? key;
  return (
    <div className="border border-gray-100 rounded-xl p-4" aria-label={`${entry.label} layout ${layout.name}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-gray-900">{layout.name} <span className="text-xs font-medium text-gray-500">· v{layout.version}</span></p>
          <p className="text-[0.6875rem] text-gray-500 mt-0.5">
            Used by {layout.usedByUploads} upload{layout.usedByUploads === 1 ? '' : 's'}
            {layout.lastUsedAt && <> · last used {qatarDateTime(layout.lastUsedAt)}</>}
            {' '}· saved {qatarDateTime(layout.savedAt)}
          </p>
        </div>
        {editable && !editing && (
          <button type="button" onClick={() => { setSaved(''); setEditing(true); }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-white border border-gray-300 text-gray-700 hover:bg-gray-50">
            <Pencil className="w-3.5 h-3.5" /> Edit mapping
          </button>
        )}
      </div>
      {saved && <p role="status" className="mt-3 p-2 rounded-lg border bg-teal-50 text-xs">{saved}</p>}
      {editing
        ? <LayoutEditor entry={entry} layout={layout} onDone={msg => { setEditing(false); setSaved(msg); }} />
        : (
          <div className="flex flex-wrap gap-1.5 mt-3">
            {layout.mapped.map(key => (
              <span key={key} className="inline-flex items-center gap-1 px-2 py-0.5 bg-gray-50 border border-gray-200 rounded text-[0.6875rem]">
                <span className="font-semibold text-gray-800">{labelOf(key)}</span>
                <ArrowLeft className="w-3 h-3 text-gray-400" />
                <span className="font-mono text-gray-600">{layout.mapping[key]}</span>
              </span>
            ))}
            {layout.missingRequired.length > 0 && (
              <span className="text-[0.6875rem] text-amber-700">Missing: {layout.missingRequired.map(labelOf).join(', ')}</span>
            )}
          </div>
        )}
    </div>
  );
};

const LayoutEditor: React.FC<{ entry: TemplateSourceEntry; layout: TemplateLayout; onDone: (message: string) => void }> = ({ entry, layout, onDone }) => {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Record<string, string>>(
    () => Object.fromEntries(entry.fields.map(f => [f.key, layout.mapping[f.key] ?? ''])),
  );
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const changes = mappingChanges(layout.mapping, draft);
  const changed = Object.keys(changes).length > 0;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!changed) { onDone(''); return; }
    setBusy(true); setErrors({}); setProblem('');
    try {
      const next = await templatesApi.update(entry.source as TemplateSource, { name: layout.name, expectedVersion: layout.version, fields: changes });
      qc.setQueryData<{ items: TemplateSourceEntry[] }>(TEMPLATES_KEY, old =>
        old ? { items: old.items.map(x => (x.source === next.source ? next : x)) } : old);
      const v = next.layouts.find(l => l.name === layout.name)?.version ?? layout.version;
      onDone(v === layout.version ? 'Nothing changed.' : `Saved as version ${v}. The next ${entry.label} upload will be read with it.`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setProblem('Someone else changed this mapping. The newer version has been loaded; review it and edit again.');
        await qc.invalidateQueries({ queryKey: TEMPLATES_KEY });
      } else if (err instanceof ApiError && err.status === 400 && err.details.length) {
        const fe: Record<string, string> = {};
        for (const d of err.details) if (d.path) fe[d.path.replace(/^fields\./, '')] = d.message;
        setErrors(fe);
        if (!Object.keys(fe).length) setProblem(err.message);
      } else {
        const f = friendlyError(err);
        setProblem(`${f.title}. ${f.message}`);
      }
    } finally {
      setBusy(false);
    }
  };

  const listId = `cols-${entry.source}-${layout.name}`.replace(/\W+/g, '-');
  return (
    <form aria-label={`Edit ${entry.label} mapping`} onSubmit={save} className="mt-4 space-y-3" noValidate>
      {layout.headers === null && (
        <p className="text-[0.6875rem] text-gray-500">No file read with this layout is on record, so type the column names exactly as they appear in the file.</p>
      )}
      <div className="grid sm:grid-cols-2 gap-3">
        {entry.fields.map(f => {
          const id = `${listId}-${f.key}`;
          return (
            <div key={f.key}>
              <label htmlFor={id} className="block text-xs font-semibold text-gray-700">
                {f.label}{f.required && <span className="text-red-600"> *</span>}
              </label>
              {layout.headers ? (
                <select id={id} value={draft[f.key]} disabled={busy} aria-invalid={Boolean(errors[f.key])}
                  aria-describedby={errors[f.key] ? `${id}-err` : undefined}
                  onChange={e => setDraft(d => ({ ...d, [f.key]: e.target.value }))} className={`${inputCls(errors[f.key])} mt-1`}>
                  <option value="">{f.required ? 'Choose a column…' : 'Not mapped'}</option>
                  {layout.headers.map(h => <option key={h} value={h}>{h}</option>)}
                  {draft[f.key] && !layout.headers.includes(draft[f.key]) && <option value={draft[f.key]}>{draft[f.key]}</option>}
                </select>
              ) : (
                <input id={id} value={draft[f.key]} disabled={busy} maxLength={300} aria-invalid={Boolean(errors[f.key])}
                  aria-describedby={errors[f.key] ? `${id}-err` : undefined}
                  onChange={e => setDraft(d => ({ ...d, [f.key]: e.target.value }))} className={`${inputCls(errors[f.key])} mt-1`} />
              )}
              <FieldError id={`${id}-err`} message={errors[f.key]} />
            </div>
          );
        })}
      </div>
      {problem && <p role="alert" className="text-xs text-red-700">{problem}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !changed}
          className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#027864] hover:bg-[#02604F] text-white disabled:opacity-60">
          {busy ? 'Saving…' : 'Save mapping'}
        </button>
        <button type="button" disabled={busy} onClick={() => onDone('')}
          className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-white border border-gray-300 text-gray-700 hover:bg-gray-50">
          Cancel
        </button>
      </div>
    </form>
  );
};

const OutgoingRow: React.FC<{ entry: TemplateSourceEntry }> = ({ entry }) => {
  const o = entry.outgoing!;
  const col = (h: string | null | undefined) => (h ? <span className="font-mono">{h}</span> : <span className="text-gray-400">—</span>);
  const matchLabel = o.columns?.matchBy.field === 'marketplaceProductId' ? 'Product ID' : 'Barcode';
  return (
    <tr data-testid={`outgoing-${entry.source}`}>
      <td className="px-6 py-4 whitespace-nowrap">
        <div className="flex items-center gap-2.5"><FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" /><MarketplaceBadge marketplace={entry.source as Exclude<TemplateSource, 'erp'>} /></div>
      </td>
      <td className="px-4 py-4">
        {o.basedOn ? (
          <>
            <div className="text-gray-900">{o.basedOn.fileName}</div>
            <div className="text-[0.6875rem] text-gray-500">
              {o.basedOn.appliedAt && <>applied {qatarDateTime(o.basedOn.appliedAt)}</>}
              {o.basedOn.layout && !o.basedOn.layout.current && <> · uses an older mapping until the next {entry.label} file is applied</>}
            </div>
          </>
        ) : <span className="text-gray-400">—</span>}
      </td>
      <td className="px-4 py-4">{o.columns ? <>{matchLabel}: {col(o.columns.matchBy.header)}</> : <span className="text-gray-400">—</span>}</td>
      <td className="px-4 py-4">{col(o.columns?.price)}</td>
      <td className="px-4 py-4">{col(o.columns?.availability)}</td>
      <td className="px-4 py-4 text-center">
        {o.status === 'ready'
          ? <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[0.625rem] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200"><CheckCircle2 className="w-3 h-3" /> Ready</span>
          : <span title={o.reason ?? undefined} className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[0.625rem] font-semibold bg-gray-100 text-gray-600 border border-gray-200"><AlertCircle className="w-3 h-3" /> Not ready</span>}
        {o.status === 'not_ready' && o.reason && <p className="mt-1 text-[0.6875rem] text-gray-500 text-left max-w-xs">{o.reason}</p>}
      </td>
    </tr>
  );
};
