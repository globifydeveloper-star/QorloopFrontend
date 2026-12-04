import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { ONBOARDING_KEY, onboardingApi } from '../../api/onboarding';
import { useAuth } from '../../auth/AuthContext';
import { useApp } from '../../context/AppContext';
import { realOnboardingEnabled } from '../../lib/features';
import { EmptyState, ErrorState, LoadingState } from '../common/States';
import { pathFor } from '../../routes/paths';

export const onboardingTiming = { pollMs: 15_000 };

/** True while the store's first ERP file is not applied yet: the only thing Get started asks for. */
const erpPending = (data: { steps: { id: string; status: string }[] } | undefined) =>
  Boolean(data?.steps.some(step => step.id === 'erp_upload' && step.status !== 'done'));

export function useOnboardingProgress(enabled = true) {
  const { me, can } = useAuth();
  const eligible = (me?.role === 'owner' || me?.role === 'admin') && can('settings.view');
  return useQuery({
    queryKey: ONBOARDING_KEY, queryFn: ({ signal }) => onboardingApi.get(signal), enabled: enabled && realOnboardingEnabled() && eligible, retry: false,
    refetchInterval: query => !query.state.error && erpPending(query.state.data) ? onboardingTiming.pollMs : false,
  });
}

/**
 * Get started: one action, upload the ERP file. Nothing else is asked here (the marketplace files and the rest are on
 * the Dashboard). Visibility comes from server evidence only: once the ERP upload is applied the card goes away.
 */
export const OnboardingChecklist: React.FC<{ placement?: 'dashboard' | 'page' }> = ({ placement = 'dashboard' }) => {
  const { me, can } = useAuth();
  if (!realOnboardingEnabled() || !can('settings.view') || (me?.role !== 'owner' && me?.role !== 'admin')) return null;
  return <GetStarted placement={placement} />;
};

const GetStarted: React.FC<{ placement: 'dashboard' | 'page' }> = ({ placement }) => {
  const { can } = useAuth();
  const { openUploadModal } = useApp();
  const q = useOnboardingProgress();
  if (q.data?.steps.length === 0 && !q.isError) return null;
  if (q.data && !erpPending(q.data) && !q.isError) {
    return placement === 'dashboard' ? null : (
      <EmptyState title="You're all set" hint="Your ERP file is uploaded." action={<Link to={pathFor('dashboard')} className="mt-2 text-sm font-semibold text-[#027864] hover:underline">Open the Dashboard</Link>} />
    );
  }
  return (
    <section aria-label="Get started" className={`${placement === 'dashboard' ? 'm-4 sm:m-6 lg:m-8 mb-0 sm:mb-0 lg:mb-0 max-w-7xl' : ''} bg-white border border-gray-200 rounded-2xl p-6`}>
      {q.isPending ? <LoadingState label="Loading get started…" rows={1} /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-gray-900">Get started</h2>
            <p className="mt-1 text-base text-gray-600">Upload your ERP file to bring your products into Qorloop.</p>
          </div>
          {can('uploads.upload') ? (
            <button type="button" onClick={() => openUploadModal('erp')} className="inline-flex items-center gap-2 px-5 py-3 text-base font-semibold text-white bg-[#027864] hover:bg-[#02604F] rounded-lg">
              <Upload className="w-5 h-5" aria-hidden /> Upload ERP file
            </button>
          ) : (
            <p className="text-sm text-gray-500">Ask a team member who can upload files to upload the ERP file.</p>
          )}
        </div>
      )}
    </section>
  );
};
