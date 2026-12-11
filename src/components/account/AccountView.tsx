import React, { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Loader2, Mail } from 'lucide-react';
import { accountApi } from '../../api/account';
import { ApiError, STEP_UP_CANCELLED, isStepUpRequired } from '../../api/client';
import { ROLE_LABELS } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { qatarDateTime } from '../../lib/format';
import { FormError, FormNotice } from '../auth/controls';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Why a typed address cannot be sent, before calling the API (the server checks the same and more). */
export function newEmailProblem(value: string, current: string): string | undefined {
  const v = value.trim().toLowerCase();
  if (!v) return 'Enter your new email address';
  if (!EMAIL.test(v)) return 'Enter a valid email address';
  if (v === current.trim().toLowerCase()) return 'This is already your sign-in email';
  return undefined;
}

/**
 * "Your account" (/account): the signed-in user's own details and their sign-in email. Open to every role: it is
 * about the person, not the store. Changing the email needs a fresh code sent to the current address, then a link
 * sent to the new one; the address changes only when that link is opened (/account/email/confirm).
 */
export const AccountView: React.FC = () => {
  const { me } = useAuth();
  if (!me) return null;
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">Your account</h1>
        <p className="text-xs text-gray-500 mt-0.5">Your own sign-in details. Store-wide settings are under Settings.</p>
      </div>

      <section aria-label="Your details" className="bg-white border border-gray-200 rounded-2xl p-5 shadow-sm">
        <h2 className="text-sm font-bold text-gray-900">Your details</h2>
        <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
          <Detail label="Name" value={me.user.name || '—'} />
          <Detail label="Sign-in email" value={me.user.email} testId="account-email" />
          <Detail label="Role" value={ROLE_LABELS[me.role] ?? me.role} />
          <Detail label="Store" value={me.tenant.name} />
        </dl>
      </section>

      <ChangeEmail current={me.user.email} />
    </div>
  );
};

const Detail: React.FC<{ label: string; value: string; testId?: string }> = ({ label, value, testId }) => (
  <div>
    <dt className="text-xs text-gray-500">{label}</dt>
    <dd data-testid={testId} className="font-medium text-gray-900 break-all">{value}</dd>
  </div>
);

const ChangeEmail: React.FC<{ current: string }> = ({ current }) => {
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState(false);
  const change = useMutation({ mutationFn: () => accountApi.changeEmail(value.trim().toLowerCase()) });

  const local = touched ? newEmailProblem(value, current) : undefined;
  const serverField = change.error instanceof ApiError ? change.error.fieldErrors.newEmail : undefined;
  const fieldError = local ?? serverField;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (change.isPending || newEmailProblem(value, current)) return;
    change.mutate();
  };
  const startAgain = () => { change.reset(); setValue(''); setTouched(false); };

  return (
    <section aria-label="Change sign-in email" className="bg-white border border-gray-200 rounded-2xl p-5 shadow-sm space-y-4">
      <div>
        <h2 className="text-sm font-bold text-gray-900">Change sign-in email</h2>
        <p className="mt-1 text-xs text-gray-500">
          You sign in with <b className="text-gray-700">{current}</b>. To change it, we first send a code to this address to
          check it&apos;s you, then a confirmation link to the new one. Your email changes only when you open that link
          (within 24 hours); you are then signed out on every device and sign in with the new address.
        </p>
      </div>

      {change.isSuccess ? (
        <div className="space-y-3">
          <FormNotice>
            <span data-testid="email-change-sent">
              Check <b>{change.data.pendingEmail}</b>: we sent a confirmation link there. It works until{' '}
              {qatarDateTime(change.data.expiresAt)} (Qatar time). Until you open it, keep signing in with {current}. We also
              let {current} know about this request.
            </span>
          </FormNotice>
          <button type="button" onClick={startAgain} className="text-sm font-semibold text-[#027864] hover:underline">
            Use a different address
          </button>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-3">
          <div className="sm:w-2/3">
            <label htmlFor="account-new-email" className="text-[0.875rem] font-semibold text-gray-700">New email address</label>
            <div className="relative mt-1.5">
              <Mail className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
              <input
                id="account-new-email" type="email" autoComplete="email" value={value}
                onChange={e => { setValue(e.target.value); if (change.isError) change.reset(); }}
                aria-invalid={Boolean(fieldError)} aria-describedby={fieldError ? 'account-new-email-err' : undefined}
                className={`w-full h-11 pl-9 pr-3 rounded-[0.625rem] border text-sm outline-none focus:ring-4 ${fieldError ? 'border-red-400 focus:ring-red-100' : 'border-gray-300 focus:border-[#00B894] focus:ring-[#00D9A9]/15'}`}
              />
            </div>
            {fieldError && <p id="account-new-email-err" className="mt-1 text-xs text-red-600">{fieldError}</p>}
          </div>
          {change.error && !serverField && (
            <FormError error={change.error} message={isStepUpRequired(change.error) ? STEP_UP_CANCELLED : undefined} />
          )}
          <button type="submit" disabled={change.isPending} className="inline-flex items-center gap-2 h-10 px-4 rounded-lg text-sm font-semibold text-white bg-[#027864] hover:bg-[#02604F] disabled:opacity-60">
            {change.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />} Send confirmation link
          </button>
        </form>
      )}
    </section>
  );
};
