'use client';

import { useEffect } from 'react';
import { Toaster } from 'sonner';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { activeTheme$, followTheme } from '../services/theme';
import { DEFAULT_DARK, isDarkTheme } from '../services/themes';

/** Short messages stand out from the page: dark ones on a light theme, light ones on a dark theme. Also starts the themes. */
export default function ThemedToaster() {
  const theme = useBehaviorSubject(activeTheme$, DEFAULT_DARK);
  useEffect(() => followTheme(), []);
  return <Toaster position="bottom-right" theme={isDarkTheme(theme) ? 'light' : 'dark'} richColors />;
}
