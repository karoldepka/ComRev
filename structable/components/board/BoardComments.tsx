'use client';

import { useState } from 'react';
import AppLink from '../AppLink';
import type { ApiRemark } from '../../types/table';
import { plainText } from '../../utils/richText';
import { itemHref } from '../../services/nodeAddress';
import { BOARD_ITEM_CLASS_ID } from '../../services/boards';

type Props = {
  /** The selected object's node; none yet while a just-drawn object is being saved. */
  nodeId: string | undefined;
  remarks: readonly ApiRemark[];
  onComment: (nodeId: string, body: string) => void;
};

/** Figma's comments on an object: its comments and notes (the node's own), and a box to add one. */
export default function BoardComments({ nodeId, remarks, onComment }: Props) {
  const [draft, setDraft] = useState('');
  const send = () => {
    const body = draft.trim();
    if (!body || !nodeId) return;
    onComment(nodeId, body);
    setDraft('');
  };
  return (
    <section className="board-comments" aria-label="Comments">
      <h3 className="board-panel-title">
        Comments
        {remarks.length > 0 && <span className="board-panel-count">{remarks.length}</span>}
        {nodeId && <AppLink className="board-comments-open" href={itemHref(BOARD_ITEM_CLASS_ID, nodeId)} title="Its node: resolve, edit, history, properties">Open</AppLink>}
      </h3>
      {remarks.length > 0 && (
        <ul className="board-comment-list">
          {remarks.map((remark) => (
            <li key={remark.id} className={['board-comment', remark.resolved_at ? 'is-resolved' : ''].filter(Boolean).join(' ')}>
              <span className="board-comment-kind">{remark.kind === 'note' ? 'Note' : remark.resolved_at ? 'Resolved' : 'Comment'}</span>
              {plainText(remark.body)}
            </li>
          ))}
        </ul>
      )}
      <textarea
        className="board-comment-input"
        rows={2}
        value={draft}
        disabled={!nodeId}
        placeholder={nodeId ? 'Add a comment… (Enter sends, Shift+Enter: new line)' : 'Saving the object…'}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            send();
          } else if (event.key === 'Escape') {
            setDraft('');
            event.currentTarget.blur();
          }
        }}
      />
    </section>
  );
}
