'use client';

import DialogCloseButton from './ui/DialogCloseButton';
import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, ChevronRight, Copy, GitBranch, GitCommitHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { getBuildInfo, type CommitInfo } from '../lib/buildInfo';
import logger from '../utils/logger';

function formatCommitDate(isoDate: string): string {
  if (!isoDate) return '';
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
  });
}

function CommitRow({ commit }: { commit: CommitInfo }) {
  const [copied, setCopied] = useState(false);
  const formattedDate = formatCommitDate(commit.date);

  const handleCopySha = async () => {
    try {
      await navigator.clipboard.writeText(commit.sha);
      setCopied(true);
      toast.success(`Copied ${commit.shortSha}`);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (error) {
      logger.warn({ error: String(error), sha: commit.sha }, 'Failed to copy commit SHA to clipboard');
      toast.error('Could not copy commit SHA');
    }
  };

  return (
    <li className="about-commit-item">
      <div className="about-commit-meta">
        <button
          type="button"
          className="about-commit-sha"
          title={`Copy full SHA: ${commit.sha}`}
          aria-label={`Copy commit SHA ${commit.shortSha}`}
          onClick={handleCopySha}
        >
          <GitCommitHorizontal size={13} aria-hidden="true" />
          <span>{commit.shortSha}</span>
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={11} className="about-commit-copy-icon" aria-hidden="true" />}
        </button>
        {commit.author && <span className="about-commit-author">{commit.author}</span>}
        {formattedDate && <time className="about-commit-date" dateTime={commit.date} title={commit.date}>{formattedDate}</time>}
      </div>
      <p className="about-commit-title">{commit.title}</p>
    </li>
  );
}

/** About Structable dialog showing app version and recent git commits (SHA, author, date, title). */
export default function AboutDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { version, branch, commits } = getBuildInfo();
  const [commitsExpanded, setCommitsExpanded] = useState(false);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) setCommitsExpanded(false);
    onOpenChange(nextOpen);
  };

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-backdrop">
          <Dialog.Content className="dialog about-dialog">
            <div className="about-header">
              <Dialog.Close asChild><DialogCloseButton /></Dialog.Close>
              <Dialog.Title className="dialog-title">About Structable</Dialog.Title>
              <span className="about-version">v{version}</span>
              {branch && (
                <span className="about-branch" title={`Built from the branch ${branch}`}>
                  <GitBranch size={12} aria-hidden="true" />
                  <span className="about-branch-name">{branch}</span>
                </span>
              )}
            </div>
            <Dialog.Description className="dialog-context">
              Open-source alternative to Airtable and Google Sheets.
            </Dialog.Description>

            <section className="about-commits-section" aria-label="Last commits">
              {commits.length > 0 ? (
                <>
                  <button
                    type="button"
                    className="about-commits-toggle"
                    aria-expanded={commitsExpanded}
                    aria-controls="about-commits-list"
                    onClick={() => setCommitsExpanded((prev) => !prev)}
                  >
                    <ChevronRight
                      size={14}
                      aria-hidden="true"
                      className={`about-commits-chevron${commitsExpanded ? ' is-expanded' : ''}`}
                    />
                    <span className="about-section-title">Last commits</span>
                    <span className="about-commits-count">{commits.length}</span>
                  </button>
                  {commitsExpanded && (
                    <ul id="about-commits-list" className="about-commits-list">
                      {commits.map((commit) => (
                        <CommitRow key={commit.sha} commit={commit} />
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <>
                  <h3 className="about-section-title">Last commits</h3>
                  <p className="about-empty">Commit metadata is unavailable in this build.</p>
                </>
              )}
            </section>

            <div className="dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="dialog-btn-secondary">Close</button>
              </Dialog.Close>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
