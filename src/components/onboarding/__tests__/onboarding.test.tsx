// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { Role } from '../../../api/types';
import { ONBOARDING_KEY, type OnboardingProgress } from '../../../api/onboarding';
import { OnboardingChecklist, onboardingTiming } from '../OnboardingChecklist';
import { OnboardingPage } from '../OnboardingPage';
import { OnboardingRouteActions } from '../OnboardingRouteActions';
import { invalidateOnboarding } from '../shared';
import { progress, completeProgress, EVIDENCE_TIME } from './fixtures';
import { useReconSummary } from '../../recon/shared';
import { DashboardView } from '../../views/DashboardView';
import { TeamView } from '../../views/TeamView';
import { RealUploadModal } from '../../uploads/RealUploadModal';
import { matchView } from '../../../routes/paths';

let role: Role;
const perms = new Set<string>();
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => ({ me: { role, user: { id: 'observer', name: 'Observer' }, tenant: { name: 'Store' } }, can: (p: string) => perms.has(p) }) }));
const app = { openUploadModal: vi.fn(), closeUploadModal: vi.fn(), showToast: vi.fn(), isUploadModalOpen: true, uploadModalPreselectedSource: 'marketplace' as 'marketplace' | 'erp' };
vi.mock('../../../context/AppContext', () => ({ useApp: () => app }));
vi.mock('../../recon/RealDashboardView', () => ({ RealDashboardView: () => <div>Real dashboard content</div> }));
vi.mock('../../../demo', () => ({ useDemo: () => { throw new Error('Real onboarding must not use demo state'); } }));

const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
let current: OnboardingProgress;
let handler: (url: string, init: RequestInit) => Response | Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn>;
let clients: QueryClient[] = [];
const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search + l.hash}</output>; };
const mount = (ui = <OnboardingChecklist />, path = '/') => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } }); clients.push(qc);
  const rendered = render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}>{ui}<Where /></MemoryRouter></QueryClientProvider>);
  return { ...rendered, qc };
};
const onboardingCalls = () => fetchMock.mock.calls.filter(([u]) => u === '/api/onboarding');
const defaultPollMs = onboardingTiming.pollMs;
beforeEach(() => {
  vi.stubEnv('VITE_REAL_ONBOARDING', 'true'); role = 'admin'; perms.clear();
  ['settings.view', 'uploads.upload', 'team.view', 'team.invite'].forEach(p => perms.add(p));
  current = progress(); app.openUploadModal.mockClear(); app.closeUploadModal.mockClear(); app.showToast.mockClear(); app.uploadModalPreselectedSource = 'marketplace';
  handler = async () => ok(current);
  fetchMock = vi.fn((url: string, init: RequestInit = {}) => handler(url, init)); vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); clients.forEach(q => q.clear()); clients = []; onboardingTiming.pollMs = defaultPollMs; vi.unstubAllGlobals(); });

const card = () => screen.queryByRole('region', { name: 'Get started' });
const uploadButton = () => screen.findByRole('button', { name: 'Upload ERP file' });

describe('get started', () => {
  it('shows loading, then one action only: upload the ERP file', async () => {
    mount(); expect(screen.getByRole('status', { name: 'Loading get started…' })).toBeTruthy();
    fireEvent.click(await uploadButton());
    expect(app.openUploadModal).toHaveBeenCalledWith('erp');
    const region = within(card()!);
    expect(region.getByText('Upload your ERP file to bring your products into Qorloop.')).toBeTruthy();
    // Nothing else: no progress, no other steps, no links.
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(region.queryAllByRole('listitem')).toHaveLength(0);
    expect(region.queryAllByRole('link')).toHaveLength(0);
    expect(region.queryByText(/marketplace/i)).toBeNull();
    expect(region.getAllByRole('button')).toHaveLength(1);
  });
  it('still asks for the ERP file when other steps are done, and hides once it is', async () => {
    current = progress(['owner_mfa', 'marketplace_upload']); const first = mount();
    expect(await uploadButton()).toBeTruthy(); first.unmount();
    current = progress(['owner_mfa', 'erp_upload']); mount();
    await waitFor(() => expect(onboardingCalls()).toHaveLength(2));
    await waitFor(() => expect(card()).toBeNull());
  });
  it('tells a user who cannot upload who can, without a button', async () => {
    perms.delete('uploads.upload'); mount();
    expect(await screen.findByText('Ask a team member who can upload files to upload the ERP file.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Upload ERP file' })).toBeNull();
  });
  it.each(['catalogue_manager', 'analyst'] as const)('renders nothing and makes no onboarding call for %s', value => {
    role = value; mount(); expect(card()).toBeNull(); expect(fetchMock).not.toHaveBeenCalled();
  });
  it('hides with the flag off or an empty server step list', async () => {
    current = { steps: [], percent: 0, nextStepId: null, complete: false, marketplaces: [] }; mount();
    await waitFor(() => expect(onboardingCalls()).toHaveLength(1)); await waitFor(() => expect(card()).toBeNull());
    cleanup(); fetchMock.mockClear(); vi.stubEnv('VITE_REAL_ONBOARDING', ''); mount(); expect(fetchMock).not.toHaveBeenCalled();
  });
  it('shows on the Dashboard until the ERP file is applied; the Help page then says so', async () => {
    vi.stubEnv('VITE_REAL_RECON', 'true'); const { qc } = mount(<DashboardView />);
    await uploadButton(); expect(screen.getByText('Real dashboard content')).toBeTruthy();
    current = progress(['owner_mfa', 'erp_upload']); await act(async () => { await invalidateOnboarding(qc); });
    await waitFor(() => expect(card()).toBeNull()); expect(screen.getByText('Real dashboard content')).toBeTruthy();
    cleanup(); mount(<OnboardingPage />, '/onboarding');
    expect(await screen.findByText("You're all set")).toBeTruthy(); expect(card()).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Open the Dashboard' }));
    expect(screen.getByTestId('where').textContent).toBe('/');
  });
  it('refreshes server evidence while the ERP file is pending, hides the card and stops polling', async () => {
    onboardingTiming.pollMs = 20;
    mount(); await uploadButton();
    current = progress(['erp_upload']);
    await waitFor(() => expect(card()).toBeNull());
    const reads = onboardingCalls().length;
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(onboardingCalls()).toHaveLength(reads);
    expect(fetchMock.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
  });
});

describe('route entries and the upload modal', () => {
  it.each(['erp', 'marketplace'])('opens and consumes the %s upload entry while retaining other query parameters', async source => {
    mount(<OnboardingRouteActions />, `/uploads?start=${source}&retain=1`);
    await waitFor(() => expect(app.openUploadModal).toHaveBeenCalledWith(source));
    expect(screen.getByTestId('where').textContent).toBe('/uploads?retain=1'); expect(app.openUploadModal).toHaveBeenCalledTimes(1);
    expect(matchView('/uploads')).not.toBeNull();
  });
  it('opens the team invitation form and consumes its entry without sending anything', async () => {
    handler = async () => ok([]); mount(<TeamView />, '/settings/team?invite=1');
    expect(await screen.findByRole('dialog', { name: 'Invite a team member' })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/settings/team'));
    expect(fetchMock.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
  });
  it('requires an explicit marketplace choice and shows existing applied-upload evidence', async () => {
    current = progress(['owner_mfa', 'marketplace_upload']);
    mount(<RealUploadModal />);
    await screen.findByRole('list', { name: 'Marketplace upload evidence' });
    expect(screen.queryByRole('button', { name: 'ERP' })).toBeNull();
    for (const name of ['Talabat', 'Snoonu', 'Rafeeq', 'Keeta']) expect(screen.getByRole('button', { name }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.change(screen.getByTestId('upload-input'), { target: { files: [new File(['barcode,name\n1,Water'], 'fixture.csv', { type: 'text/csv' })] } });
    expect((screen.getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Snoonu' }));
    expect((screen.getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('list', { name: 'Marketplace upload evidence' }).textContent).toContain('03 Nov 2026, 11:30 (Qatar time)');
  });
  it('asks only for the file for the ERP upload entry', () => {
    app.uploadModalPreselectedSource = 'erp'; mount(<RealUploadModal />);
    expect(screen.getByRole('heading', { name: 'Upload your ERP file' })).toBeTruthy();
    for (const name of ['ERP', 'Talabat', 'Snoonu']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByText('2. File contains')).toBeNull();
    fireEvent.change(screen.getByTestId('upload-input'), { target: { files: [new File(['barcode,name\n1,Water'], 'erp.csv', { type: 'text/csv' })] } });
    expect((screen.getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('shared onboarding error states', () => {
  it.each(['network', 'proxy'])('shows the exact %s connection message with retry and no Request ID', async kind => {
    handler = async () => { if (kind === 'network') throw new TypeError('Failed to fetch'); return new Response(JSON.stringify({ error: { code: 'UPSTREAM_UNREACHABLE', message: 'Unavailable' } }), { status: 503 }); };
    mount(); expect(await screen.findByText("Qorloop can't reach the server. Check your connection and try again.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull(); expect(document.body.textContent).not.toContain('Request ID');
    handler = async () => ok(current); fireEvent.click(screen.getByRole('button', { name: 'Try again' })); expect(await uploadButton()).toBeTruthy();
  });
  it('shows 500 Request ID and Copy', async () => {
    const copy = vi.fn(async () => undefined); Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
    handler = async () => new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' }, requestId: 'onboarding-request' }), { status: 500 });
    mount(); expect(await screen.findByText('Request ID: onboarding-request')).toBeTruthy(); fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith('onboarding-request'));
  });
});

describe('derived evidence refresh', () => {
  it('refreshes when a new comparison result arrives and hides the card once the ERP file is in', async () => {
    let computedAt: string | null = null;
    current = progress(['owner_mfa']);
    handler = async url => url.startsWith('/api/recon/summary') ? ok({ reference: 'marketplace', computedAt, marketplaces: [] }) : ok(current);
    const Comparison = () => { useReconSummary(); return null; };
    const { qc } = mount(<><OnboardingChecklist /><Comparison /></>);
    await uploadButton();
    current = completeProgress(); computedAt = EVIDENCE_TIME;
    await act(async () => { await qc.invalidateQueries({ queryKey: ['recon', 'summary'] }); });
    await waitFor(() => expect(card()).toBeNull());
    expect(onboardingCalls().length).toBeGreaterThan(1);
  });
  it('keeps the query untouched when the feature is off', async () => {
    vi.stubEnv('VITE_REAL_ONBOARDING', ''); const qc = new QueryClient();
    qc.setQueryData(ONBOARDING_KEY, progress()); await invalidateOnboarding(qc);
    expect(qc.getQueryState(ONBOARDING_KEY)?.isInvalidated).toBe(false); qc.clear();
  });
});
