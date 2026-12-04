import React from 'react';
import { Upload } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useApp } from '../../context/AppContext';
import type { MarketplaceId } from '../../types';

/** Which source the upload dialog starts on: one marketplace, the ERP, or "marketplace" (pick one, no ERP). */
export type UploadFileSource = MarketplaceId | 'erp' | 'marketplace';

/**
 * Opens the one upload dialog (the same as the Dashboard's "Upload file") from the screen the user is on, with the
 * source picked for them when the screen knows it, so they never have to leave the task to upload. Without a source it
 * opens the dialog as the Dashboard button does. Hidden for a role that cannot upload.
 *
 * `primary` is the filled button for empty states and page headers; `secondary` sits inside a notice or a panel.
 */
export const UploadFileButton: React.FC<{
  source?: UploadFileSource;
  label?: string;
  variant?: 'primary' | 'secondary';
  className?: string;
}> = ({ source, label = 'Upload file', variant = 'secondary', className = '' }) => {
  const { can } = useAuth();
  const { openUploadModal } = useApp();
  if (!can('uploads.upload')) return null;
  const look = variant === 'primary'
    ? 'text-white bg-[#027864] hover:bg-[#02604F] border border-transparent'
    : 'text-[#027864] bg-white hover:bg-[#E3FAF3] border border-[#027864]/40';
  return (
    <button
      type="button"
      data-testid="upload-file-button"
      onClick={() => openUploadModal(source)}
      className={`inline-flex items-center justify-center gap-2 h-9 px-3.5 text-xs font-semibold rounded-lg shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#027864] focus-visible:ring-offset-1 ${look} ${className}`}
    >
      <Upload className="w-4 h-4" aria-hidden />
      {label}
    </button>
  );
};
