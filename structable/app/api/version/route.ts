/** Which build of the app runs now: open pages compare it with their own (see services/appVersion.ts). */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json({ buildId: process.env.NEXT_PUBLIC_BUILD_ID ?? '' }, { headers: { 'Cache-Control': 'no-store' } });
}
