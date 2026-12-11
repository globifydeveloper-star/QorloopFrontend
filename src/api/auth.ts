import { OTP_CODES, api } from './client';
import type { ChallengeResponse, LoginResponse, Me, SessionResponse, SessionStatus, StepUpStart, StepUpWindows } from './types';

/**
 * Sign-in (ADR 021). The device (qorloop.device) and challenge (qorloop.challenge) cookies are httpOnly: the browser
 * sends them, this code never reads them. Wrong codes, expired challenges and send limits are answers the code screens
 * show themselves, so they never reach the global session-expired flow (expectUnauthorized / expectedCodes).
 */
export const authApi = {
  session: () => api<SessionStatus>('/api/auth/session', { expectUnauthorized: true }),
  me: () => api<Me>('/api/auth/me', { expectUnauthorized: true }),
  login: (email: string, password: string, sharedDevice = false) =>
    api<LoginResponse>('/api/auth/login', { method: 'POST', body: { email, password, ...(sharedDevice ? { sharedDevice: true } : {}) }, expectUnauthorized: true }),
  /** The six-digit code emailed for this sign-in. */
  verifyCode: (code: string) =>
    api<SessionResponse>('/api/auth/otp/verify', { method: 'POST', body: { code }, expectUnauthorized: true }),
  resendCode: () =>
    api<Pick<ChallengeResponse, 'challengeExpiresAt' | 'resendAvailableAt'>>('/api/auth/otp/resend', { method: 'POST', expectUnauthorized: true }),
  logout: () => api<{ success: boolean }>('/api/auth/logout', { method: 'POST', expectUnauthorized: true }),
  /** Accepting signs the user straight in; this browser becomes a trusted device. */
  acceptInvitation: (token: string, name: string, password: string) =>
    api<SessionResponse>('/api/auth/invitations/accept', { method: 'POST', body: { token, name, password }, expectUnauthorized: true }),
  forgotPassword: (email: string) =>
    api<{ success: boolean }>('/api/auth/password/forgot', { method: 'POST', body: { email }, expectUnauthorized: true }),
  resetPassword: (token: string, password: string) =>
    api<{ success: boolean }>('/api/auth/password/reset', { method: 'POST', body: { token, password }, expectUnauthorized: true }),
  /** The link emailed to a new sign-in address. Switches the address and signs the user out everywhere. */
  confirmEmail: (token: string) =>
    api<{ success: boolean }>('/api/auth/email/confirm', { method: 'POST', body: { token }, expectUnauthorized: true }),

  /** "Confirm it's you" inside a session. A real SESSION_EXPIRED still signs the user out; wrong codes do not. */
  startStepUp: () => api<StepUpStart>('/api/auth/step-up/start', { method: 'POST', stepUp: false, expectedCodes: OTP_CODES }),
  verifyStepUp: (code: string) =>
    api<StepUpWindows>('/api/auth/step-up/verify', { method: 'POST', body: { code }, stepUp: false, expectedCodes: OTP_CODES }),
};
