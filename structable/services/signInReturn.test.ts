import { describe, expect, it } from 'vitest';
import { addressWith, signInFailureIn } from './signInReturn';

describe('coming back from signing in', () => {
  it('says why it failed, in the words it came with', () => {
    expect(signInFailureIn('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired&sb=')).toBe('Email link is invalid or has expired');
    expect(signInFailureIn('#error=access_denied')).toBe('access_denied');
  });

  it('takes neither a cell nor a sign-in for a failure', () => {
    expect(['', '#row_1--money_amount', '#column:error', '#access_token=a&token_type=bearer'].map(signInFailureIn)).toEqual([null, null, null, null]);
  });

  it('the cell comes back on the page it was kept for, and on no other', () => {
    const kept = { page: '/t/plan?q=milk', hash: '#row_1--money_amount' };
    expect(addressWith('/t/plan?q=milk', kept)).toBe('/t/plan?q=milk#row_1--money_amount');
    expect(addressWith('/t/other', kept)).toBe('/t/other');
    expect(addressWith('/t/plan', null)).toBe('/t/plan');
  });
});
