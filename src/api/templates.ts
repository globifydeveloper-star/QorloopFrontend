import { api } from './client';

/** Mirrors the backend's docs/templates-api.md (GET /api/templates, PUT /api/templates/:source). */
export const TEMPLATE_SOURCES = ['erp', 'talabat', 'snoonu', 'rafeeq', 'keeta'] as const;
export type TemplateSource = (typeof TEMPLATE_SOURCES)[number];

export interface TemplateField { key: string; label: string; required: boolean }

export interface TemplateLayout {
  name: string;
  /** Send as expectedVersion on PUT. */
  version: number;
  builtIn: boolean;
  editable: boolean;
  savedAt: string;
  lastUsedAt: string | null;
  usedByUploads: number;
  /** Every field key of the source -> header, null when unmapped. */
  mapping: Record<string, string | null>;
  mapped: string[];
  missingRequired: string[];
  /** Columns of the last file read with this layout; null when no such upload is on record (headers are typed by name). */
  headers: string[] | null;
}

export interface TemplateOutgoing {
  status: 'ready' | 'not_ready';
  reason: string | null;
  basedOn: null | {
    fileName: string;
    appliedAt: string | null;
    layout: { name: string; version: number; current: boolean } | null;
  };
  columns: null | {
    matchBy: { field: 'marketplaceProductId' | 'barcode1'; header: string | null };
    price: string | null;
    availability: string | null;
  };
}

export interface TemplateSourceEntry {
  source: TemplateSource;
  label: string;
  status: 'set_up' | 'not_set_up';
  reason: string | null;
  fields: TemplateField[];
  layouts: TemplateLayout[];
  /** Null for ERP: Qorloop never writes ERP files. */
  outgoing: TemplateOutgoing | null;
}

export interface UpdateTemplateRequest {
  name: string;
  expectedVersion: number;
  /** Only the fields to change; null unmaps an optional field. */
  fields: Record<string, string | null>;
}

export const TEMPLATES_KEY = ['templates'] as const;

export const templatesApi = {
  list: (signal?: AbortSignal) => api<{ items: TemplateSourceEntry[] }>('/api/templates', { signal }),
  update: (source: TemplateSource, body: UpdateTemplateRequest) =>
    api<TemplateSourceEntry>(`/api/templates/${encodeURIComponent(source)}`, { method: 'PUT', body }),
};
