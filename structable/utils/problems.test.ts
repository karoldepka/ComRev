import { describe, expect, it } from 'vitest';
import { problemOf } from './problems';

describe('what went wrong', () => {
  it('is a refusal when the server said no, over REST or gRPC', () => {
    expect(problemOf(new Error('Could not open the table (403): {"error":"not shared with you"}'))).toEqual({ kind: 'refused', reason: 'not shared with you' });
    expect(problemOf('status: PermissionDenied, message: "not shared with you", details: [], metadata: MetadataMap { headers: {} }')).toEqual({ kind: 'refused', reason: 'not shared with you' });
    expect(problemOf('status: NotFound, message: "no such node", details: []').kind).toBe('refused');
  });

  it('is the connection when there was no answer', () => {
    expect(problemOf(new TypeError('Failed to fetch')).kind).toBe('connection');
    expect(problemOf('status: Unavailable, message: "error trying to connect", details: []').kind).toBe('connection');
    expect(problemOf('GET /tables — HTTP 503: busy').kind).toBe('connection');
  });

  it('is a fault otherwise', () => {
    expect(problemOf('status: Internal, message: "db error", details: []')).toEqual({ kind: 'unexpected', reason: 'db error' });
    expect(problemOf(new Error('x is undefined')).kind).toBe('unexpected');
  });
});
