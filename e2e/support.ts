import { execFileSync } from 'node:child_process';

/**
 * The only non-browser access the tests have: reading single-use tokens that production sends by email.
 * Runs the backend's test-support script (scripts/e2e-support.ts) against the same database the API uses.
 */
const BACKEND_DIR = process.env.QORLOOP_BACKEND_DIR ?? '../QorLoopBackend';

function backend(args: string[]): Record<string, unknown> {
  // On Windows npx is npx.cmd, which execFileSync can only start through a shell (arguments here are slugs/emails, no spaces).
  const out = execFileSync('npx', ['tsx', 'scripts/e2e-support.ts', ...args], { cwd: BACKEND_DIR, env: process.env, encoding: 'utf8', shell: process.platform === 'win32' });
  return JSON.parse(out.trim().split('\n').pop()!);
}

export const provision = (slug: string, ownerEmail: string) =>
  backend(['provision', '--slug', slug, '--owner-email', ownerEmail]) as { tenantId: string; hostname: string; inviteToken: string };

export function emailedToken(slug: string, email: string, kind: 'invitation' | 'reset' = 'invitation'): string {
  const { token } = backend(['token', '--slug', slug, '--email', email, '--kind', kind]) as { token: string | null };
  if (!token) throw new Error(`No ${kind} email found for ${email}`);
  return token;
}

/**
 * The newest six-digit code emailed to this user: a sign-in code or a "Confirm it's you" code (ADR 021). Production
 * sends it by email only (Mailpit locally); the backend's test-support script reads it from the outbox.
 */
export function emailedCode(slug: string, email: string): string {
  const { token } = backend(['token', '--slug', slug, '--email', email, '--kind', 'otp']) as { token: string | null };
  if (!token) throw new Error(`No code email found for ${email}`);
  return token;
}

export const PASSWORD = 'Correct horse battery staple!';
