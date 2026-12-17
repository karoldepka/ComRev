import { useEffect, useEffectEvent } from 'react';
import { appCommandOf, type AppCommand } from '../components/tree-table/tableCommands';

const TEXT_FIELD = 'input, textarea, select, [contenteditable="true"]';

/** Runs the app's commands from their shortcuts, wherever the focus is; not while typing, nor over an open dialog. */
export function useAppCommands(onCommand: (command: AppCommand) => void): void {
  const run = useEffectEvent(onCommand);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const command = appCommandOf(event);
      if (!command || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (event.target instanceof Element && event.target.closest(TEXT_FIELD)) return;
      event.preventDefault();
      run(command);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);
}
