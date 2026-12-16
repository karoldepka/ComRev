import { isDarkColor, type ThemeColors } from './themeColors';

export type Theme = { id: string; name: string; colors: ThemeColors };

const theme = (id: string, name: string, background: string, surface: string, text: string, primary: string, secondary?: string): Theme =>
  ({ id, name, colors: { background, surface, text, primary, ...(secondary ? { secondary } : {}) } });

/** The app's own look: orange, with the opposite blue. Also what "Like the system" switches between. */
export const DEFAULT_LIGHT = theme('structable_light', 'Structable Light', '#f6f8fb', '#ffffff', '#111827', '#ea580c', '#2563eb');
export const DEFAULT_DARK = theme('structable_dark', 'Structable Dark', '#0f172a', '#0f172a', '#f1f5f9', '#f97316', '#60a5fa');

/** id, name, background, surface, text, primary, secondary (none: the opposite of primary). */
export const BUILT_IN_THEMES: Theme[] = [
  DEFAULT_LIGHT,
  theme('paper', 'Paper', '#f4efe6', '#fbf8f2', '#3b322a', '#b4531a', '#2f6f8f'),
  theme('sand', 'Sand', '#ede4d3', '#f7f1e5', '#43382a', '#a16207'),
  theme('solarized_light', 'Solarized Light', '#eee8d5', '#fdf6e3', '#586e75', '#cb4b16', '#268bd2'),
  theme('gruvbox_light', 'Gruvbox Light', '#f2e5bc', '#fbf1c7', '#3c3836', '#af3a03', '#076678'),
  theme('github_light', 'GitHub Light', '#f6f8fa', '#ffffff', '#1f2328', '#0969da', '#8250df'),
  theme('nord_light', 'Nord Light', '#e5e9f0', '#eceff4', '#2e3440', '#5e81ac', '#b48ead'),
  theme('catppuccin_latte', 'Catppuccin Latte', '#e6e9ef', '#eff1f5', '#4c4f69', '#8839ef', '#1e66f5'),
  theme('rose_pine_dawn', 'Rosé Pine Dawn', '#f2e9e1', '#faf4ed', '#575279', '#b4637a', '#286983'),
  theme('sakura', 'Sakura', '#fdeef3', '#fff8fa', '#4a2b36', '#db2777', '#0f766e'),
  theme('lavender', 'Lavender', '#efecfb', '#faf9ff', '#312e51', '#7c3aed', '#0891b2'),
  theme('sky', 'Sky', '#e6f2fb', '#f7fbff', '#12344d', '#0284c7', '#c2410c'),
  theme('mint', 'Mint', '#e4f5ee', '#f6fdfa', '#14392d', '#059669', '#be185d'),
  theme('lemon', 'Lemon', '#fbf6d5', '#fffdf0', '#3d3a1c', '#a16207', '#4f46e5'),
  theme('high_contrast_light', 'High Contrast Light', '#ffffff', '#ffffff', '#000000', '#b33c00', '#0037b3'),
  DEFAULT_DARK,
  theme('midnight', 'Midnight', '#000000', '#000000', '#e5e7eb', '#f97316', '#38bdf8'),
  theme('graphite', 'Graphite', '#18181b', '#1f1f23', '#e4e4e7', '#fb923c', '#60a5fa'),
  theme('solarized_dark', 'Solarized Dark', '#002b36', '#073642', '#b9c5c5', '#cb4b16', '#268bd2'),
  theme('gruvbox_dark', 'Gruvbox Dark', '#1d2021', '#282828', '#ebdbb2', '#fe8019', '#83a598'),
  theme('github_dark', 'GitHub Dark', '#0d1117', '#151b23', '#f0f6fc', '#4493f8', '#ab7df8'),
  theme('nord_dark', 'Nord Dark', '#2e3440', '#343b49', '#eceff4', '#88c0d0', '#b48ead'),
  theme('catppuccin_mocha', 'Catppuccin Mocha', '#181825', '#1e1e2e', '#cdd6f4', '#cba6f7', '#89b4fa'),
  theme('rose_pine', 'Rosé Pine', '#191724', '#1f1d2e', '#e0def4', '#ebbcba', '#9ccfd8'),
  theme('dracula', 'Dracula', '#21222c', '#282a36', '#f8f8f2', '#ff79c6', '#8be9fd'),
  theme('one_dark', 'One Dark', '#21252b', '#282c34', '#d7dae0', '#e5c07b', '#61afef'),
  theme('monokai', 'Monokai', '#1e1f1c', '#272822', '#f8f8f2', '#fd971f', '#66d9ef'),
  theme('tokyo_night', 'Tokyo Night', '#16161e', '#1a1b26', '#c0caf5', '#7aa2f7', '#bb9af7'),
  theme('forest', 'Forest', '#0f1a14', '#15231b', '#dcebe1', '#4ade80', '#f0abfc'),
  theme('high_contrast_dark', 'High Contrast Dark', '#000000', '#000000', '#ffffff', '#ffb000', '#5cc8ff'),
];

/** Follows the system: the app's light or dark look. */
export const SYSTEM_THEME_ID = 'system';

export const isDarkTheme = (candidate: Theme): boolean => isDarkColor(candidate.colors.background);
