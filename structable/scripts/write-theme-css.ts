/**
 * Puts the default light and dark colours into app/globals.css, after a change of services/themeColors.ts:
 * npx tsx scripts/write-theme-css.ts (services/themeColors.test.ts says when it is needed).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { THEME_CSS_FILE, withDefaultColors } from './themeCss';

const saved = readFileSync(THEME_CSS_FILE, 'utf8');
const next = withDefaultColors(saved.replace(/\r\n/g, '\n'));
writeFileSync(THEME_CSS_FILE, saved.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next);
