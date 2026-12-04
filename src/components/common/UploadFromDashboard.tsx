import React from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { pathFor } from '../../routes/paths';

/**
 * Files are uploaded from one place only: the "Upload file" button at the top of the Dashboard. Screens that used to
 * have their own upload button point there instead. Hidden for a role that cannot upload.
 */
export const UploadFromDashboard: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { can } = useAuth();
  if (!can('uploads.upload')) return null;
  return (
    <p data-testid="upload-from-dashboard" className={`text-xs text-gray-600 ${className}`}>
      Upload files with <b>Upload file</b> on the{' '}
      <Link to={pathFor('dashboard')} className="font-semibold text-[#027864] hover:underline">Dashboard</Link>.
    </p>
  );
};
