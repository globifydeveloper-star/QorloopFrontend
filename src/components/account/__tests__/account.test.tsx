// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Me } from '../../../api/types';

const auth = {
  me: null as Me | null,
  logout: vi.fn(async () => undefined),
};
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => auth }));

import { AccountView, newEmailProblem } from '../AccountView';
import { ConfirmEmailPage, EMAIL_LINK_EXPIRED } from '../../auth/ConfirmEmailPage';
import { StepUpDialog } from '../../auth/StepUpDialog';
import { forgetToken } from '../../auth/controls';

const ME: Me = {
  user: { id: 'u1', email: 'owner@store.test', name: 'Sara Owner' }, role: 'owner', permissions: [],
  tenant: { id: 't1', name: 'Pet Store', slug: 'pet' }, expiresAt: '2026-12-12T00:00:00Z',
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown) => json(200, { data });
const fail = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  json(status, { error: { code, message, ...extra }, requestId: 'req-1' });
const later = (s: number) => new Date(Date.now() + s * 1000).toISOString();

let replies: Record<string, Response[]>;
let fetchMock: ReturnType<typeof vi.fn>;
const calls = (url: string) => fetchMock.mock.calls.filter(([u]) => u === url);
const bodyOf = (c: unknown[]) => JSON.parse(String((c[1] as RequestInit).body));

beforeEach(() => {
  auth.me = ME;
  auth.logout.mockClear();
  replies = {};
  fetchMock = vi.fn(async (url: string) => {
    const q = replies[url];
    return (q?.length ? (q.length > 1 ? q.shift()! : q[0]) : fail(404, 'NOT_FOUND', 'not mocked')).clone();
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); forgetToken(); window.history.replaceState(null, '', '/'); });

const renderAt = (path: string, ui: React.ReactElement) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <StepUpDialog />
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/account" element={ui} />
          <Route path="/account/email/confirm" element={ui} />
          <Route path="/login" element={<p>Sign-in page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

describe('Your account: change sign-in email', () => {
  it('checks the address before calling the API', () => {
    expect(newEmailProblem('', 'a@b.co')).toBe('Enter your new email address');
    expect(newEmailProblem('nope', 'a@b.co')).toBe('Enter a valid email address');
    expect(newEmailProblem(' A@B.co ', 'a@b.co')).toBe('This is already your sign-in email');
    expect(newEmailProblem('new@b.co', 'a@b.co')).toBeUndefined();
  });

  it('shows the details, asks for the emailed code, then says where the link went; nothing changes yet', async () => {
    replies['/api/account/email'] = [
      fail(403, 'STEP_UP_REQUIRED', 'Confirm it is you', { meta: { window: 'single' } }),
      ok({ pendingEmail: 'n***@store.test', expiresAt: '2026-12-12T09:00:00.000Z' }),
    ];
    replies['/api/auth/step-up/start'] = [ok({ method: 'email', expiresAt: later(600), resendAvailableAt: later(-1), maskedEmail: 'o***@store.test' })];
    replies['/api/auth/step-up/verify'] = [ok({ securityValidUntil: later(600), workValidUntil: later(1800) })];
    renderAt('/account', <AccountView />);

    const details = screen.getByRole('region', { name: 'Your details' });
    expect(details.textContent).toContain('Sara Owner');
    expect(screen.getByTestId('account-email').textContent).toBe('owner@store.test');
    expect(details.textContent).toContain('Owner');
    expect(details.textContent).toContain('Pet Store');

    const field = screen.getByLabelText('New email address');
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation link' }));
    expect(screen.getByText('Enter your new email address')).toBeTruthy();
    fireEvent.change(field, { target: { value: 'owner@store.test' } });
    expect(screen.getByText('This is already your sign-in email')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation link' }));
    expect(calls('/api/account/email')).toHaveLength(0);

    fireEvent.change(field, { target: { value: ' New@Store.test ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation link' }));
    fireEvent.change(await screen.findByLabelText('6-digit code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    expect((await screen.findByTestId('email-change-sent')).textContent)
      .toBe('Check n***@store.test: we sent a confirmation link there. It works until 12 Dec 2026, 12:00 (Qatar time). Until you open it, keep signing in with owner@store.test. We also let owner@store.test know about this request.');
    expect(calls('/api/account/email').map(bodyOf)).toEqual([{ newEmail: 'new@store.test' }, { newEmail: 'new@store.test' }]);
    expect(screen.getByTestId('account-email').textContent).toBe('owner@store.test');

    fireEvent.click(screen.getByRole('button', { name: 'Use a different address' }));
    expect((screen.getByLabelText('New email address') as HTMLInputElement).value).toBe('');
  });

  it('shows the server answers: an address in use, a field error, and a cancelled code', async () => {
    replies['/api/account/email'] = [
      fail(409, 'CONFLICT', 'Another account of this store uses this address'),
      fail(400, 'VALIDATION_FAILED', 'Validation failed', { details: [{ path: 'newEmail', message: 'This is already your address' }] }),
    ];
    renderAt('/account', <AccountView />);
    fireEvent.change(screen.getByLabelText('New email address'), { target: { value: 'taken@store.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation link' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Another account of this store uses this address');

    fireEvent.change(screen.getByLabelText('New email address'), { target: { value: 'other@store.test' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation link' }));
    expect(await screen.findByText('This is already your address')).toBeTruthy();
  });
});

describe('Confirm new email (the emailed link)', () => {
  const open = () => {
    window.history.replaceState(null, '', '/account/email/confirm#token=tok_abcdefgh12345678');
    renderAt('/account/email/confirm', <ConfirmEmailPage />);
  };

  it('nothing happens until the button is pressed; then the address changes, this browser signs out and goes to sign-in', async () => {
    replies['/api/auth/email/confirm'] = [ok({ success: true })];
    open();
    expect(window.location.hash).toBe(''); // the secret does not stay in the address bar
    expect(screen.getByRole('heading', { name: 'Confirm your new email' })).toBeTruthy();
    expect(calls('/api/auth/email/confirm')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm new email' }));
    expect(await screen.findByText('Sign-in page')).toBeTruthy();
    expect(calls('/api/auth/email/confirm').map(bodyOf)).toEqual([{ token: 'tok_abcdefgh12345678' }]);
    expect(auth.logout).toHaveBeenCalledTimes(1);
  });

  it('an expired or used link says what to do; another account with the address is said in words', async () => {
    replies['/api/auth/email/confirm'] = [
      fail(400, 'BAD_REQUEST', 'Link expired or invalid'),
      fail(409, 'CONFLICT', 'Another account of this store uses this address'),
    ];
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm new email' }));
    expect((await screen.findByRole('alert')).textContent).toContain(EMAIL_LINK_EXPIRED);
    expect(screen.getByRole('link', { name: 'Go to sign in' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm new email' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Another account of this store uses this address'));
    expect(auth.logout).not.toHaveBeenCalled();
  });

  it('without a token the link is incomplete', () => {
    window.history.replaceState(null, '', '/account/email/confirm');
    renderAt('/account/email/confirm', <ConfirmEmailPage />);
    expect(screen.getByRole('heading', { name: 'This link is incomplete' })).toBeTruthy();
  });
});
