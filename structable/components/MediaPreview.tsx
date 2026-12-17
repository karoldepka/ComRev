'use client';

import { Paperclip } from 'lucide-react';
import AudioPlayer from './AudioPlayer';
import { fileUrl, formatBytes } from '../services/fileStore';

export type MediaReference = {
  id: string;
  name: string;
  mime_type?: string;
  size_bytes?: number;
};

type Props = {
  file: MediaReference;
  compact?: boolean;
  interactive?: boolean;
  /** An image's width in pixels (unset: the usual thumbnail). */
  width?: number;
  /** An image in cell text: its corner can be dragged to resize it (see imageResizing). */
  resizable?: boolean;
};

export default function MediaPreview({ file, compact = false, interactive = true, width, resizable = false }: Props) {
  const url = fileUrl(file);
  const mimeType = (file.mime_type ?? 'application/octet-stream').toLowerCase();

  if (mimeType.startsWith('image/')) {
    const image = (
      // eslint-disable-next-line @next/next/no-img-element -- user media is served by our API
      <img
        className={`media-preview-image${compact ? ' media-preview-image-compact' : ''}`}
        src={url}
        alt={file.name}
        width={width}
        data-file-id={file.id}
        loading="lazy"
        decoding="async"
      />
    );
    if (!interactive) return image;
    return (
      <a className="markdown-image-link" href={url} target="_blank" rel="noopener noreferrer" title={file.name} aria-label={`View ${file.name}`}>
        {image}
        {resizable && <span className="image-resize-handle" title="Drag to resize (double-click: the usual size)" />}
      </a>
    );
  }

  if (mimeType.startsWith('audio/')) return <AudioPlayer src={url} name={file.name} />;

  if (mimeType.startsWith('video/')) {
    return (
      <video className="media-preview-video" controls preload="metadata" aria-label={file.name}>
        <source src={url} type={mimeType} />
        <a href={url} target="_blank" rel="noopener noreferrer" download={file.name}>Open {file.name}</a>
      </video>
    );
  }

  if (mimeType === 'application/pdf') {
    return (
      <div className="media-preview-document">
        <iframe src={url} title={`Preview ${file.name}`} loading="lazy" />
        <a href={url} target="_blank" rel="noopener noreferrer">Open {file.name}</a>
      </div>
    );
  }

  return (
    <a className="file-chip" href={url} target="_blank" rel="noopener noreferrer" download={file.name} title={file.name}>
      <Paperclip size={12} />
      <span className="file-chip-name">{file.name}</span>
      {typeof file.size_bytes === 'number' && <span className="file-chip-size">{formatBytes(file.size_bytes)}</span>}
    </a>
  );
}
