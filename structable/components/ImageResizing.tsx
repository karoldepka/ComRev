'use client';

import { useEffect } from 'react';
import { enableImageResizing } from '../utils/imageResizing';

/** Lets pictures in cell text be resized by their corner, in the whole app; shows nothing. */
export default function ImageResizing() {
  useEffect(enableImageResizing, []);
  return null;
}
