'use client';

import React, { useRef, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { addFile, type FileRef } from '../services/fileStore';
import MediaPreviewList from './MediaPreviewList';

type Props = {
  files: FileRef[];
  editable: boolean;
  onChange: (files: FileRef[]) => void;
};

/** Cell holding files and media; add via button or drag & drop. */
export default function FileCell({ files, editable, onChange }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const addFiles = async (list: FileList) => {
    try {
      const refs = await Promise.all([...list].map(addFile));
      onChange([...files, ...refs]);
    } catch (err) {
      toast.error(`Could not add file: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div
      className={`file-cell${dragOver ? ' file-cell-drag-over' : ''}`}
      onDragOver={(e) => { if (editable && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (!editable || e.dataTransfer.files.length === 0) return;
        e.preventDefault();
        setDragOver(false);
        void addFiles(e.dataTransfer.files);
      }}
    >
      {files.length === 0 && !editable && '-'}
      {files.length > 0 && (
        <MediaPreviewList
          files={files}
          compact
          renderActions={editable ? (file) => (
            <button
              type="button"
              className="file-remove"
              aria-label={`Remove ${file.name}`}
              onClick={(e) => { e.stopPropagation(); onChange(files.filter((candidate) => candidate.id !== file.id)); }}
            >
              <X size={12} />
            </button>
          ) : undefined}
        />
      )}
      {editable && (
        <>
          <button type="button" className="file-add" onClick={(e) => { e.stopPropagation(); inputRef.current?.click(); }}>
            + File
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) void addFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </>
      )}
    </div>
  );
}
