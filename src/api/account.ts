import { api } from './client';

/** The answer to a change-of-address request: the new address masked, and when its link stops working. */
export interface EmailChangeRequested {
  /** Masked, e.g. "n***@example.com". */
  pendingEmail: string;
  expiresAt: string;
}

/**
 * The signed-in user's own account (/api/account). Changing the sign-in address needs a fresh emailed code (single-use
 * step-up): the client opens "Confirm it's you" by itself and sends the request again.
 */
export const accountApi = {
  /**
   * Emails a 24-hour confirmation link to the new address and a notice to the current one. Nothing changes until the
   * link is opened (authApi.confirmEmail).
   */
  changeEmail: (newEmail: string) =>
    api<EmailChangeRequested>('/api/account/email', { method: 'POST', body: { newEmail } }),
};
