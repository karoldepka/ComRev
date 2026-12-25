'use client';

import { useState } from 'react';
import { emailPrincipal, emailsIn, isEmail, type GivenAccess } from '../../services/sharing';
import { updateSetting } from '../../services/settings';
import AccessSelect from './AccessSelect';

type Props = {
  /** What the reader may give; none: they may not share it. */
  offered: readonly GivenAccess[];
  /** Email them the link as well (a setting, remembered on this device). */
  notify: boolean;
  onAdd: (principals: string[], emails: string[], given: GivenAccess) => void;
};

const EDITOR: GivenAccess = { level: 'edit', shareUpTo: 'none' };

/** Touch screens: don't pop the keyboard up over the list before the user asks for it. */
const prefersTouch = (): boolean => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

/** People to share with, by email: several at once (comma, semicolon or space between them). */
export default function AddPeople({ offered, notify, onAdd }: Props) {
  const [text, setText] = useState('');
  const [showHint, setShowHint] = useState(false);
  const [chosen, setChosen] = useState<GivenAccess | null>(null);
  const mayShare = offered.length > 0;
  // Edit, or the most they may give when that is less.
  const given = chosen ?? offered.find(({ level }) => level === 'edit') ?? offered.at(-1) ?? EDITOR;

  const add = () => {
    const emails = emailsIn(text);
    if (emails.length === 0 || !emails.every(isEmail)) {
      setShowHint(true);
      return;
    }
    onAdd(emails.map(emailPrincipal), emails, given);
    setText('');
    setShowHint(false);
  };

  return (
    <>
      <form className="share-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input
          type="text"
          inputMode="email"
          autoComplete="email"
          enterKeyHint="send"
          autoFocus={!prefersTouch()}
          placeholder="Add people by email (several: comma between)"
          value={text}
          disabled={!mayShare}
          onChange={(e) => { setText(e.target.value); setShowHint(false); }}
          aria-label="Emails of the people to share with"
          aria-invalid={showHint}
          aria-describedby={showHint ? 'share-email-hint' : undefined}
        />
        <AccessSelect value={given} offered={offered} disabled={!mayShare} label="Access of the people added" onChange={(next) => next && setChosen(next)} />
        <button type="submit" className="dialog-btn-primary" disabled={!mayShare || !text.trim()}>Share</button>
        <label className="share-notify">
          <input type="checkbox" checked={notify} onChange={(e) => updateSetting('shareNotifyByEmail', e.target.checked)} />
          Email them the link (opens your email app)
        </label>
      </form>
      {showHint && (
        <p id="share-email-hint" className="share-hint">
          {emailsIn(text).filter((address) => !isEmail(address)).join(', ') || 'That'} doesn’t look like an email address.
        </p>
      )}
    </>
  );
}
