import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, settingsFrom } from './settings';

describe('saved settings', () => {
  it('fills a setting added later into a saved group with its default', () => {
    const saved = { animations: false, slideshow: { seconds: 30, shuffle: true, details: false, pictures: false } };
    const settings = settingsFrom(saved);
    expect(settings.animations).toBe(false);
    expect(settings.slideshow).toEqual({ ...DEFAULT_SETTINGS.slideshow, seconds: 30, shuffle: true, details: false });
    expect(settings.slideshow.path).toBe(true);
  });

  it('uses the defaults for nothing saved or something unreadable', () => {
    expect(settingsFrom(null)).toEqual(DEFAULT_SETTINGS);
    expect(settingsFrom('x')).toEqual(DEFAULT_SETTINGS);
    expect(settingsFrom({ selectionStats: ['sum'] }).selectionStats).toEqual(['sum']);
  });
});
