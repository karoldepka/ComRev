'use client';

import type { ReactNode } from 'react';
import { useInlineImageViewer } from './InlineImageViewer';
import MediaPreview, { type MediaReference } from './MediaPreview';

type Props = {
  files: MediaReference[];
  compact?: boolean;
  renderActions?: (file: MediaReference) => ReactNode;
};

export default function MediaPreviewList({ files, compact = false, renderActions }: Props) {
  const imageViewer = useInlineImageViewer(files.some((file) => file.mime_type?.startsWith('image/')));

  return (
    <div className="media-preview-list" onClick={imageViewer.onClick}>
      {files.map((file) => (
        <div key={file.id} className="file-item">
          <MediaPreview file={file} compact={compact} />
          {renderActions?.(file)}
        </div>
      ))}
      {imageViewer.lightbox}
    </div>
  );
}
