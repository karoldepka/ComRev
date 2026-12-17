'use client';

import { useEffect } from 'react';
import { limitTextStyleMotion } from '../services/textStyleMotion';

/** Runs the limit on moving styled texts for the whole app; shows nothing. */
export default function TextStyleMotion() {
  useEffect(limitTextStyleMotion, []);
  return null;
}
