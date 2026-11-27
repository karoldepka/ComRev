import { LOCAL_STRUCTABLE_API_BASE } from '@/utils/structable-api';

export const API_BASE = process.env.EXPO_PUBLIC_API_BASE ?? 'http://localhost:8000';

/**
 * Structable backend (backend_rs REST), e.g. the source of the mcon mantras.
 * Only dev builds default to the local backend: a deployed build has none it
 * can reach, and probing the visitor's own localhost would just trigger the
 * browser's local-network-access prompt. Empty = use offline copies only.
 */
export const STRUCTABLE_API_BASE =
  process.env.EXPO_PUBLIC_STRUCTABLE_API_BASE ??
  (typeof __DEV__ !== 'undefined' && __DEV__ ? LOCAL_STRUCTABLE_API_BASE : '');
