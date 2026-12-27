// Signing in: Google first where the project offers it, the browser sent back to the page it left (without the cell,
// whose place after the `#` the sign-in takes: services/signInReturn.ts), and the cell back in the address after it,
// also when it failed, which is said. The sign-in service and Google are never asked: their answers are made here.
import { BACKEND, e2e, newPerson, runStamp, SITE, TABLE } from './harness.mjs';

const stamp = runStamp();
const row = { id: `__Test_Claude_si${stamp}`, name: `__Test_Claude_si_${stamp}` };
const person = newPerson('signs_in');
const json = (body) => ({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: JSON.stringify(body) });

await e2e('sign in', async ({ page, check, client, cleanup, waitFor, openPage, synced }) => {
  cleanup(() => client('await c.deleteRow(a.t, a.id);', { t: TABLE, id: row.id }));
  await client('await c.createRow(a.t, a.id, { full_name: a.name });', { t: TABLE, id: row.id, name: row.name });
  await synced();
  const cell = `#${row.id}--full_name`;
  const placeOf = (onPage) => { const { pathname, hash } = new URL(onPage.url()); return `${pathname}${hash}`; };

  const offering = async (providers) => {
    const opened = await openPage();
    await opened.route('**/auth/v1/settings', (route) => route.fulfill(json({ external: providers })));
    await opened.route('**/auth/v1/user', (route) => route.fulfill(json({ id: person.id, email: person.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() })));
    await opened.locator(`[data-key="cell:${row.id}:full_name"]`).click();
    await waitFor(() => placeOf(opened), `/t/${TABLE}${cell}`);
    await opened.getByRole('button', { name: 'Table menu' }).click();
    await opened.getByRole('button', { name: 'Sign in', exact: true }).click();
    await opened.getByRole('heading', { name: 'Sign in to Structable' }).waitFor();
    return opened;
  };

  const emailOnly = await offering({ email: true, google: false });
  check('without Google in the project there is no button for it', await waitFor(() => emailOnly.getByRole('button', { name: 'Continue with Google' }).count(), 0));
  check('…and the email link is offered', await emailOnly.getByRole('button', { name: 'Email me a sign-in link' }).isVisible());

  const visitor = await offering({ email: true, google: true });
  const google = visitor.getByRole('button', { name: 'Continue with Google' });
  await google.waitFor();
  check('Google comes before the email', (await google.boundingBox()).y < (await visitor.getByLabel('Email').boundingBox()).y);
  let asked = null;
  await visitor.route('**/auth/v1/authorize**', (route) => {
    asked = new URL(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Google</title>' });
  });
  await google.click();
  await waitFor(() => asked !== null, true);
  check('it asks for Google', asked?.searchParams.get('provider') === 'google', asked?.searchParams.get('provider') ?? '');
  const back = asked?.searchParams.get('redirect_to') ?? '';
  check('…and to come back to this page, without the cell', back === `${SITE}/t/${TABLE}`, back);

  await visitor.goto(`${back}#error=access_denied&error_code=otp_expired&error_description=The+sign-in+was+refused`, { waitUntil: 'domcontentloaded' });
  check('a sign-in that failed says why', await waitFor(() => visitor.locator('[data-sonner-toast]').filter({ hasText: 'The sign-in was refused' }).count(), 1));
  check('…and the address has the cell again', await waitFor(() => placeOf(visitor), `/t/${TABLE}${cell}`), placeOf(visitor));

  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const token = `${part({ alg: 'ES256', typ: 'JWT' })}.${part({ sub: person.id, email: person.email, exp: expires })}.none`;
  const again = await offering({ email: true, google: true });
  // The tests' server would refuse this token, which no sign-in service made: what matters here is the page.
  await again.route(`${BACKEND ?? SITE}/**`, (route) => route.abort());
  await again.route('**/auth/v1/authorize**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Google</title>' }));
  await again.getByRole('button', { name: 'Continue with Google' }).click();
  await again.waitForURL('**/auth/v1/authorize**');
  await again.goto(`${back}#access_token=${token}&expires_at=${expires}&expires_in=3600&refresh_token=none&token_type=bearer`, { waitUntil: 'domcontentloaded' });
  const signedIn = () => again.evaluate(() => Object.keys(localStorage).some((key) => key.endsWith('-auth-token') && localStorage.getItem(key).includes('__test_claude_signs_in')));
  check('coming back from Google signs in', await waitFor(signedIn, true));
  check('…on the cell that was shown', await waitFor(() => placeOf(again), `/t/${TABLE}${cell}`), placeOf(again).replace(/access_token.*/, 'access_token…'));
});
