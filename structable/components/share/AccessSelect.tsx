'use client';

import { accessKey, accessLabel, accessOfKey, GIVABLE, type GivenAccess } from '../../services/sharing';

type Props = {
  value: GivenAccess | null;
  /** What may be chosen (what the server would take); the present value is listed as well. */
  offered: readonly GivenAccess[];
  disabled?: boolean;
  /** Offers taking the access away. */
  removable?: boolean;
  noneLabel?: string;
  label?: string;
  onChange: (given: GivenAccess | null) => void;
};

/** What someone may do: a list of the accesses that may be given. */
export default function AccessSelect({ value, offered, disabled, removable, noneLabel = 'Remove access', label = 'Access', onChange }: Props) {
  const present = value && accessKey(value);
  const known = GIVABLE.filter((given) => accessKey(given) === present || offered.some((other) => accessKey(other) === accessKey(given)));
  // An access the list doesn't have (sharing up to some level in between) is shown as it is.
  const listed = value && !known.some((given) => accessKey(given) === present) ? [...known, value] : known;
  return (
    <select
      className="share-level"
      value={present ?? ''}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => onChange(e.target.value ? accessOfKey(e.target.value) : null)}
    >
      {(removable || !value) && <option value="">{noneLabel}</option>}
      {listed.map((given) => <option key={accessKey(given)} value={accessKey(given)}>{accessLabel(given)}</option>)}
    </select>
  );
}
