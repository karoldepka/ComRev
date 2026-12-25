'use client';

import type { ComponentProps } from 'react';
import Link from 'next/link';
import { goTo, isShownInPlace } from '../services/goTo';

type Props = Omit<ComponentProps<typeof Link>, 'href' | 'prefetch' | 'onNavigate'> & { href: string };

/** A link to a page of the app: followed at once, offline too (Ctrl/Cmd/Shift-click opens a tab or window as usual). */
export default function AppLink({ href, ...props }: Props) {
  return (
    <Link
      {...props}
      href={href}
      prefetch={false}
      onNavigate={(event) => {
        if (!isShownInPlace(href)) return;
        event.preventDefault();
        goTo(href);
      }}
    />
  );
}
