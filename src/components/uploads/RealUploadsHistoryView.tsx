import React, { useEffect } from 'react';
import { UploadFileButton } from '../common/UploadFileButton';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { invalidateOnboarding } from '../onboarding/shared';
import { FileSpreadsheet } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { ERRORS_XLSX_LIMIT, UPLOAD_POLL_MS, isSettled, uploadsApi } from '../../api/uploads';
import { SOURCE_LABELS, StatusBadge, StatusProgress, UPLOADS_LIST_KEY, errorText, failureCopy, formatBytes, uploadPath } from './shared';
import { DownloadErrorsButton } from './DownloadErrors';

/** Upload history from GET /api/uploads. Refreshes every 2 s while any upload is still being processed. */
export const RealUploadsHistoryView: React.FC = () => {
  const { can } = useAuth();
  const q = useQuery({
    queryKey: UPLOADS_LIST_KEY,
    queryFn: () => uploadsApi.list(),
    retry: false,
    refetchInterval: query => (query.state.data?.some(u => !isSettled(u.status)) ? UPLOAD_POLL_MS : false),
  });
  const uploads = q.data ?? [];
  const qc = useQueryClient();
  const appliedEvidence = uploads.filter(up => up.status === 'applied').map(up => `${up.id}:${up.appliedAt}`).join('|');
  useEffect(() => { if (appliedEvidence) invalidateOnboarding(qc); }, [appliedEvidence, qc]);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Uploads</h1>
          <p className="text-sm text-gray-500 mt-1">History of ERP and marketplace file imports</p>
        </div>
        <UploadFileButton variant="primary" />
      </div>

      <div className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
          <h2 className="text-base font-semibold text-gray-900">Upload History</h2>
          {q.data && <span className="text-xs text-gray-500 font-medium">{uploads.length} uploads recorded</span>}
        </div>

        {q.isPending ? (
          <p className="p-6 text-sm text-gray-500">Loading…</p>
        ) : q.isError ? (
          <p role="alert" className="p-6 text-sm text-red-600">{errorText(q.error)}</p>
        ) : uploads.length === 0 ? (
          <div className="p-12 text-center">
            <FileSpreadsheet className="w-10 h-10 text-gray-300 mx-auto mb-3" />
            <p className="text-sm text-gray-600 font-medium">No uploads recorded yet</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F7F6] text-gray-500 uppercase font-semibold text-[0.625rem] tracking-wider border-b border-gray-100">
                <tr>
                  <th className="px-6 py-3.5">Date & Time</th>
                  <th className="px-6 py-3.5">Source</th>
                  <th className="px-6 py-3.5">File</th>
                  <th className="px-6 py-3.5">Contains</th>
                  <th className="px-6 py-3.5">Status</th>
                  <th className="px-6 py-3.5 text-right"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-gray-600 font-medium">
                {uploads.map(up => (
                  <tr key={up.id} className="hover:bg-gray-50">
                    <td className="px-6 py-4 whitespace-nowrap text-gray-900 font-mono text-[0.6875rem]">{new Date(up.createdAt).toLocaleString()}</td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className="inline-flex px-2.5 py-1 rounded-md text-xs font-semibold bg-gray-100 text-gray-800">{SOURCE_LABELS[up.source] ?? up.source}</span>
                    </td>
                    {/* Long exported names wrap (anywhere, they rarely have spaces) so the Status column stays on screen. */}
                    <td className="px-6 py-4 max-w-[22rem]">
                      <span className="font-semibold text-gray-900 break-all" title={up.fileName}>{up.fileName}</span>
                      <span className="text-[0.6875rem] text-gray-400 ml-1.5 whitespace-nowrap">({formatBytes(up.size)})</span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">{up.contains === 'full' ? 'Full catalogue' : 'Partial update'}</td>
                    <td className="px-6 py-4 min-w-[11.25rem]">
                      {up.status === 'processing' || up.status === 'applying' ? <StatusProgress upload={up} /> : <StatusBadge status={up.status} />}
                      {failureCopy(up) && (
                        <p className="mt-1 text-[0.6875rem] text-red-700 max-w-[16.25rem] whitespace-normal">{up.errorMessage || failureCopy(up)!.title}</p>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-right">
                      <div className="flex flex-col items-end gap-1.5">
                        {up.status === 'needs_mapping' && !can('uploads.map') ? null : (
                          <Link to={uploadPath(up)} className="text-[#027864] hover:underline font-semibold">
                            {up.status === 'needs_mapping' ? 'Map columns' : up.status === 'needs_review' ? 'Review' : 'Details'}
                          </Link>
                        )}
                        {/* An applied upload's detail page has no Row errors panel, so its errors file is offered here too. */}
                        {up.status === 'applied' && (up.summary?.rowsWithErrors ?? 0) > 0 && can('uploads.view') && (
                          <DownloadErrorsButton id={up.id} fileName={up.fileName} capped={(up.summary?.rowsWithErrors ?? 0) > ERRORS_XLSX_LIMIT} />
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
