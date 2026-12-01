/**
 * Supabase project used for sign-in. Both values are public by design (the publishable key ships to every
 * browser and only allows what the project's settings allow); override with NEXT_PUBLIC_SUPABASE_URL /
 * NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY for another project.
 */
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'https://peiabfabxjrxaadvsxxw.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_jTxaABLXs2aQtqzGdbBSKQ_0XBFbFjd';
