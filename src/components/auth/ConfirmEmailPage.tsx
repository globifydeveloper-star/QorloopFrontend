import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { authApi } from '../../api/auth';
import { ApiError } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { AuthLayout } from './AuthLayout';
import { FormError, SubmitButton, forgetToken, takeHashToken } from './controls';

export const EMAIL_LINK_EXPIRED = 'This link has expired or was already used. Sign in with your current email and ask for a new link under Your account.';

/**
 * The link emailed to a new sign-in address (/account/email/confirm#token=…). Public: it may be opened in any browser,
 * signed in or not. Nothing happens until the button is pressed, so a mail scanner opening the link changes nothing.
 * Confirming switches the address and signs the user out everywhere; this browser goes to sign-in with a notice.
 */
export const ConfirmEmailPage: React.FC = () => {
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [token] = useState(takeHashToken);
  const confirm = useMutation({
    mutationFn: () => authApi.confirmEmail(token!),
    onSuccess: async () => {
      forgetToken();
      // The server ended every session, this browser's included: drop it here too, then sign in with the new address.
      await logout();
      navigate('/login?email=1', { replace: true });
    },
  });

  if (!token) {
    return (
      <AuthLayout title="This link is incomplete">
        <p className="text-sm text-gray-600">Open the link from the email again. If it still does not work, ask for a new one under Your account.</p>
        <Link to="/login" className="mt-6 inline-block text-sm font-semibold text-[#027864] hover:underline">Go to sign in</Link>
      </AuthLayout>
    );
  }
  const expired = confirm.error instanceof ApiError && confirm.error.status === 400;
  return (
    <AuthLayout title="Confirm your new email" subtitle="Your Qorloop sign-in email changes to the address this link was sent to.">
      <form onSubmit={e => { e.preventDefault(); if (!confirm.isPending) confirm.mutate(); }} className="space-y-4" noValidate>
        <p className="text-sm text-gray-600">
          After you confirm, you are signed out on every device. Sign in again with your new email and your current password.
        </p>
        <FormError error={confirm.error} message={expired ? EMAIL_LINK_EXPIRED : undefined} />
        <SubmitButton pending={confirm.isPending}>Confirm new email</SubmitButton>
      </form>
      {expired && <Link to="/login" className="mt-4 inline-block text-sm font-semibold text-[#027864] hover:underline">Go to sign in</Link>}
    </AuthLayout>
  );
};
