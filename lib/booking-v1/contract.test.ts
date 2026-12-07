import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  createQuote, getBookingConfig, getBookingRequest, recoverBookingAttempt,
  searchPlaces, setBaseUrl, submitBookingRequest,
  type BookingAccepted, type BookingRequestInput, type BookingStatus, type Quote,
} from '@workspace/api-client-react';
import { BookingSecureStorage, recoveryUntilForQuote, type SecureKeyValueStore } from './secure-storage';
import { BookingFlow } from './flow';
import { schemas } from './validation';
import { createBookingRequestGuard, createBookingRequestPolicy, resolveStagingBookingBaseUrl } from './configuration';
import { getAmsterdamOffsetChoices, toBookingInput, toQuoteInput, toQuoteView } from './mapping';
import { idempotencyKeyFromBytes } from './crypto-utils';
import { mergeMonotonicStatus, statusPollDelay } from './status';

const baseUrl = 'https://staging.example.test/api/booking/v1';
const idA = '9e7d1581-7b79-4d43-ae27-4f0d96a81c83';
const idB = 'f27ebc53-1d0a-4c23-9301-4f0d96a81c83';
const key = 'a'.repeat(32);
const instant = (delta: number) => new Date(Date.now() + delta).toISOString();
function fixtures() {
  const quote: Quote = {
    requestId: idA, contractVersion: '1', quoteToken: 'q'.repeat(43),
    tripRevision: idB, issuedAt: instant(-1000), expiresAt: instant(15 * 60_000),
    amountCents: 12345, currency: 'EUR', tariffVersion: 'server-tariff', routeVersion: 'server-route',
    distanceMeters: 10001, durationSeconds: 1810,
    trip: {
      origin: { placeId: 'origin', label: 'Amsterdam' },
      stops: [{ placeId: 'stop', label: 'Utrecht' }],
      destination: { placeId: 'destination', label: 'Schiphol' },
      pickupAt: '2027-01-11T09:00:00.000Z', vehicle: 'bus', passengers: 5,
      luggage: { large: 1, small: 2, hand: 1 }, extras: ['fiets'],
    },
  };
  const request: BookingRequestInput = {
    clientChannel: 'ios', tripRevision: idB,
    contact: { fullName: 'Test Reiziger', phone: '+31000000000', email: 'synthetic@example.test' },
    comments: 'synthetic only',
    privacy: { noticeVersion: 'current-notice', acknowledged: true, optionalConsents: [] },
  };
  const status: BookingStatus = {
    requestId: idA, contractVersion: '1', bookingId: idB,
    acceptedAt: instant(-1000), updatedAt: instant(0), statusVersion: 2,
    status: 'processing', internalEmailStatus: 'not_sent', assignmentStatus: 'not_created',
    customerEmailStatus: 'not_sent', driverStatus: 'not_tracked', amountCents: quote.amountCents,
    currency: 'EUR', action: 'wait', messageCode: 'PROCESSING',
  };
  const accepted: BookingAccepted = {
    requestId: idA, contractVersion: '1', acceptedAt: status.acceptedAt,
    statusToken: 's'.repeat(43), deleteAfter: instant(24 * 60 * 60_000),
    statusTokenExpiresAt: instant(24 * 60 * 60_000), status,
  };
  const attempt = { quote, request, idempotencyKey: key, recoverUntil: recoveryUntilForQuote(quote) };
  return { quote, request, status, accepted, attempt };
}
function memoryStore() {
  const values = new Map<string, string>();
  const driver: SecureKeyValueStore = {
    isAvailableAsync: async () => true,
    getItemAsync: async key => values.get(key) ?? null,
    setItemAsync: async (key, value) => { values.set(key, value); },
    deleteItemAsync: async key => { values.delete(key); },
  };
  return { values, driver, storage: new BookingSecureStorage(driver) };
}
const proof = async () => ({
  'X-Cab4Sure-Proof-Mode': 'ios-app-attest',
  'X-Cab4Sure-Proof': 'synthetic-test-proof',
  'X-Cab4Sure-Key-Id': 'a'.repeat(43) + '=',
  'X-Cab4Sure-Challenge-Id': idA,
  'X-Cab4Sure-Challenge': 'c'.repeat(43),
  'X-Cab4Sure-Body-Hash': 'b'.repeat(64),
});

test('staging requires explicit HTTPS configuration and never selects a legacy/production default', () => {
  assert.throws(() => resolveStagingBookingBaseUrl(undefined, undefined));
  assert.throws(() => resolveStagingBookingBaseUrl(baseUrl, 'production'));
  for (const url of ['http://staging.example.test/api/booking/v1', baseUrl + '?token=secret', baseUrl + '#x',
    'https://user:secret@staging.example.test/api/booking/v1', 'https://staging.example.test/api/booking']) {
    assert.throws(() => resolveStagingBookingBaseUrl(url, 'staging'));
  }
  assert.equal(resolveStagingBookingBaseUrl(baseUrl + '/', 'staging'), baseUrl);
});

test('all protected operations stop before fetch when real proof is absent, including recovery', async () => {
  const guard = createBookingRequestGuard({ baseUrl, environment: 'staging', platform: 'ios' });
  for (const path of ['/quotes', '/places/search', '/requests', '/attempts/recover']) {
    await assert.rejects(guard({ url: baseUrl + path, method: 'POST', headers: new Headers(), body: '{}' }), /toestelverificatie/);
  }
});

test('browser, wrong origin, legacy path and query-string capabilities are rejected', async () => {
  const native = createBookingRequestGuard({ baseUrl, environment: 'staging', platform: 'ios', proof });
  for (const url of [baseUrl.replace('staging', 'other') + '/quotes', baseUrl.replace('/v1', '') + '/quotes', baseUrl + '/requests/' + idB + '?token=x']) {
    await assert.rejects(native({ url, method: 'POST', headers: new Headers(), body: '{}' }));
  }
  const web = createBookingRequestGuard({ baseUrl, environment: 'staging', platform: 'web', proof });
  await assert.rejects(web({ url: baseUrl + '/config', method: 'GET', headers: new Headers(), body: undefined }), /native/);
});

test('proof is bound to the exact serialized request and original idempotency key', async () => {
  let context: unknown;
  const guard = createBookingRequestGuard({
    baseUrl, environment: 'staging', platform: 'ios',
    proof: async request => { context = request; return proof(); },
  });
  const headers = new Headers({ 'Idempotency-Key': key, Authorization: 'Quote ' + 'q'.repeat(43) });
  await guard({ url: baseUrl + '/requests', method: 'POST', headers, body: '{"clientChannel":"ios"}' });
  assert.deepEqual(context, { path: '/api/booking/v1/requests', method: 'POST', body: { clientChannel: 'ios' }, idempotencyKey: key });
  assert.equal(headers.get('X-Cab4Sure-Proof-Mode'), 'ios-app-attest');
  assert.equal(headers.get('X-Cab4Sure-Key-Id'), 'a'.repeat(43) + '=');
  assert.equal(headers.get('Authorization'), 'Quote ' + 'q'.repeat(43));
});

test('an incompatible or incomplete native proof cannot be used as an app bypass', async () => {
  const guard = createBookingRequestGuard({
    baseUrl, environment: 'staging', platform: 'android', proof,
  });
  await assert.rejects(guard({ url: baseUrl + '/quotes', method: 'POST', headers: new Headers(), body: '{}' }), /native verificatie/);
});

test('place labels stay local; passenger, luggage, extras, stop order and Amsterdam offset reach the quote', () => {
  const input = toQuoteInput({
    origin: { placeId: 'A', label: 'Never sent' }, stops: [{ placeId: 'B', label: 'Local' }, { placeId: 'C', label: 'Local' }],
    destination: { placeId: 'D', label: 'Local' }, vehicle: 'van', pickupDate: '2027-01-11',
    pickupTime: '10:00', utcOffset: '+01:00', passengers: 5, luggage: { large: 1, small: 2, hand: 1 }, extras: ['fiets'],
  }, 'ios');
  assert.deepEqual(input.trip.origin, { placeId: 'A' });
  assert.deepEqual(input.trip.stops, [{ placeId: 'B' }, { placeId: 'C' }]);
  assert.equal(input.trip.vehicle, 'bus');
  assert.equal(input.trip.passengers, 5);
  assert.deepEqual(input.trip.extras, ['fiets']);
  assert.equal(JSON.stringify(input).includes('Never sent'), false);
});

test('Dutch DST gaps and repeated hours require a valid explicit offset', () => {
  assert.deepEqual(getAmsterdamOffsetChoices('2026-03-29', '02:30'), []);
  assert.deepEqual(getAmsterdamOffsetChoices('2026-10-25', '02:30'), ['+01:00', '+02:00']);
  assert.deepEqual(getAmsterdamOffsetChoices('2026-07-02', '10:00'), ['+02:00']);
});

test('quote display only converts server units and uses the normalized server pickup instant', () => {
  const { quote } = fixtures();
  const view = toQuoteView(quote);
  assert.equal(view.total, 123.45);
  assert.equal(view.distanceKm, 10.001);
  assert.equal(view.durationMinutes, 1810 / 60);
  assert.equal(view.trip.pickupDate, '2027-01-11');
  assert.equal(view.trip.pickupTime, '10:00');
  assert.strictEqual(view.raw, quote);
});

test('submission acknowledges the actual server privacy version without fabricated optional consent', () => {
  const input = toBookingInput({
    clientChannel: 'android', tripRevision: idB, fullName: ' Test Reiziger ', phone: '+31000000000',
    email: 'synthetic@example.test', comments: '', privacyNoticeVersion: 'current-notice',
  });
  assert.equal(input.contact.fullName, 'Test Reiziger');
  assert.deepEqual(input.privacy, { noticeVersion: 'current-notice', acknowledged: true, optionalConsents: [] });
});

test('generated runtime validators accept actual normalized server responses and reject invalid amounts/capabilities', () => {
  const { quote, status, accepted } = fixtures();
  assert.strictEqual(schemas.Quote.parse(quote), quote);
  assert.strictEqual(schemas.BookingStatus.parse(status), status);
  assert.strictEqual(schemas.Accepted.parse(accepted), accepted);
  for (const value of [-1, 1.5, NaN, '123']) assert.throws(() => schemas.Quote.parse({ ...quote, amountCents: value }));
  assert.throws(() => schemas.Quote.parse({ ...quote, quoteToken: 'short' }));
  assert.throws(() => schemas.Quote.parse({ ...quote, expiresAt: 123 }));
  assert.throws(() => schemas.Quote.parse({ ...quote, expiresAt: null }));
  assert.throws(() => schemas.Quote.parse({ ...quote, contractVersion: '2' }));
});

test('128 bits are required for the cryptographic idempotency key', () => {
  assert.equal(idempotencyKeyFromBytes(new Uint8Array(16).fill(255)), 'f'.repeat(32));
  assert.throws(() => idempotencyKeyFromBytes(new Uint8Array(15)));
});

test('secure recovery storage writes chunks and verifies a large Unicode payload before allowing submission', async () => {
  const { storage, values } = memoryStore();
  const { attempt } = fixtures();
  attempt.request.comments = 'é'.repeat(1800);
  await storage.savePending(attempt);
  assert.deepEqual(await storage.loadPending(), attempt);
  assert.ok([...values.keys()].filter(k => k.startsWith('c4s.v1.pending.')).length > 2);
});

test('unresolved attempts cannot be replaced with another key or modified contact data', async () => {
  const { storage } = memoryStore();
  const { attempt } = fixtures();
  await storage.savePending(attempt);
  await assert.rejects(storage.savePending({ ...attempt, idempotencyKey: 'b'.repeat(32) }));
  await assert.rejects(storage.savePending({ ...attempt, request: { ...attempt.request, comments: 'changed' } }));
  assert.deepEqual(await storage.loadPending(), attempt);
});

test('recovery expiry removes the stored payload before reading its chunks', async () => {
  const { storage, values, driver } = memoryStore();
  const { attempt } = fixtures();
  await storage.savePending(attempt);
  let chunkReads = 0;
  const checking = new BookingSecureStorage({
    ...driver, getItemAsync: async key => {
      if (key.startsWith('c4s.v1.pending.') && !key.endsWith('manifest')) chunkReads++;
      return driver.getItemAsync(key);
    },
  });
  assert.equal(await checking.loadPending(Date.parse(attempt.recoverUntil)), null);
  assert.equal(chunkReads, 0);
  assert.equal([...values.keys()].some(key => key.startsWith('c4s.v1.pending.')), false);
});

test('expired status capabilities are removed and never sent to the server', async () => {
  const { storage, values } = memoryStore();
  const { accepted } = fixtures();
  await storage.saveStatusCapability({
    bookingId: accepted.status.bookingId, statusToken: accepted.statusToken,
    deleteAfter: accepted.deleteAfter, statusTokenExpiresAt: accepted.statusTokenExpiresAt,
  });
  assert.equal(await storage.loadStatusCapability(accepted.status.bookingId, Date.parse(accepted.deleteAfter) + 1), null);
  assert.equal([...values.values()].some(value => value.includes(accepted.statusToken)), false);
});

test('unavailable or corrupted storage blocks submission before any network call', async () => {
  const { driver, values } = memoryStore();
  let calls = 0;
  const storage = new BookingSecureStorage({ ...driver, isAvailableAsync: async () => false });
  const { quote, request, accepted } = fixtures();
  const flow = new BookingFlow(storage, {
    submit: async () => { calls++; return accepted; },
    recover: async () => { throw new Error('not expected'); },
  });
  await assert.rejects(flow.submit(quote, request, key));
  assert.equal(calls, 0);
  values.set('c4s.v1.pending.manifest', '{bad json');
  await assert.rejects(new BookingSecureStorage(driver).loadPending());
});

test('storage verification failure preserves fail-closed behavior before submit', async () => {
  const { driver } = memoryStore();
  const { quote, request, accepted } = fixtures();
  let calls = 0;
  const flow = new BookingFlow(new BookingSecureStorage({ ...driver, setItemAsync: async () => {} }), {
    submit: async () => { calls++; return accepted; },
    recover: async () => { throw new Error('not expected'); },
  });
  await assert.rejects(flow.submit(quote, request, key));
  assert.equal(calls, 0);
});

test('a double tap sends one request, persists first, and removes the draft only after durable acceptance', async () => {
  const { storage } = memoryStore();
  const { quote, request, accepted } = fixtures();
  let calls = 0;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const flow = new BookingFlow(storage, {
    submit: async attempt => {
      calls++;
      assert.deepEqual(await storage.loadPending(), attempt);
      await waiting;
      return accepted;
    },
    recover: async () => { throw new Error('not expected'); },
  });
  const first = flow.submit(quote, request, key);
  await assert.rejects(flow.submit(quote, request, key), /al gecontroleerd/);
  release();
  await first;
  assert.equal(calls, 1);
  assert.equal(await storage.loadPending(), null);
  assert.equal((await storage.loadLastStatusCapability())?.bookingId, accepted.status.bookingId);
});

test('an uncertain submission survives restart and recovery never sends a second submission when found', async () => {
  const { storage } = memoryStore();
  const { quote, request, accepted } = fixtures();
  const first = new BookingFlow(storage, {
    submit: async () => { throw new Error('connection lost after acceptance'); },
    recover: async () => { throw new Error('not expected'); },
  });
  await assert.rejects(first.submit(quote, request, key));
  assert.ok(await storage.loadPending());
  let sends = 0;
  const restarted = new BookingFlow(storage, {
    submit: async () => { sends++; return accepted; },
    recover: async () => ({ ...accepted, outcome: 'found' }),
  });
  assert.equal((await restarted.recover()).kind, 'found');
  assert.equal(sends, 0);
  assert.equal(await storage.loadPending(), null);
});

test('retry performs recovery first and reuses exactly the persisted request and key', async () => {
  const { storage } = memoryStore();
  const { attempt, accepted } = fixtures();
  await storage.savePending(attempt);
  const order: string[] = [];
  const flow = new BookingFlow(storage, {
    recover: async saved => {
      order.push('recover');
      assert.deepEqual(saved, attempt);
      return { requestId: idA, contractVersion: '1', outcome: 'not_found', quoteUsable: true, expiresAt: attempt.quote.expiresAt };
    },
    submit: async saved => { order.push('submit'); assert.deepEqual(saved, attempt); return accepted; },
  });
  await flow.retry();
  assert.deepEqual(order, ['recover', 'submit']);
});

test('expired quotes and unusable recovery cannot create a fresh or duplicate request', async () => {
  const { storage } = memoryStore();
  const { quote, request, attempt, accepted } = fixtures();
  let sends = 0;
  const flow = new BookingFlow(storage, {
    submit: async () => { sends++; return accepted; },
    recover: async () => ({ requestId: idA, contractVersion: '1', outcome: 'not_found', quoteUsable: false, expiresAt: null }),
  });
  await assert.rejects(flow.submit({ ...quote, expiresAt: instant(-1) }, request, key), /verlopen/);
  await storage.savePending(attempt);
  await assert.rejects(flow.retry(), /niet veilig/);
  assert.ok(await storage.loadPending());
  assert.equal(sends, 0);
});

test('older status versions cannot overwrite newer data and Retry-After controls polling', async () => {
  const { storage } = memoryStore();
  const { status, accepted } = fixtures();
  const older = { ...status, statusVersion: 1 };
  assert.strictEqual(mergeMonotonicStatus(status, older), status);
  await storage.saveLatestStatus(status, accepted.deleteAfter);
  assert.equal((await storage.saveLatestStatus(older, accepted.deleteAfter)).statusVersion, 2);
  assert.equal(statusPollDelay(0, null), 5000);
  assert.equal(statusPollDelay(10, null), 30000);
  assert.equal(statusPollDelay(0, '60'), 60000);
  assert.equal(statusPollDelay(0, new Date(60_000).toUTCString(), 0), 60000);
});

test('generated requests use only versioned routes and keep capabilities in headers, not URLs', async t => {
  setBaseUrl('https://staging.example.test');
  const { quote, request, status, accepted } = fixtures();
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init: RequestInit) => {
    calls.push({ url: String(url), init });
    const path = new URL(String(url)).pathname;
    const result = path.endsWith('/quotes') ? quote
      : path.endsWith('/attempts/recover') ? { ...accepted, outcome: 'found' }
      : path.endsWith('/places/search') ? { requestId: idA, contractVersion: '1', places: [] }
      : path.endsWith('/config') ? {
        requestId: idA, contractVersion: '1', quoteTtlSeconds: 900, timeZone: 'Europe/Amsterdam',
        vehicles: { normal: { maxPassengers: 4 }, luxury: { maxPassengers: 4 }, bus: { maxPassengers: 8 } },
        maxStops: 3, privacy: { version: 'test', url: 'https://example.test/privacy', digest: 'x' },
        placesSearchAvailable: false, quotationAvailable: true, submissionAvailable: true, proofModes: ['ios-app-attest'],
      }
      : path.endsWith('/' + idB) ? status : accepted;
    return Response.json(result, { status: path.endsWith('/quotes') ? 201 : 200 });
  });
  const policy = createBookingRequestPolicy({ baseUrl, environment: 'staging', platform: 'ios', proof });
  const options = { ...policy, redirect: 'error' as const, cache: 'no-store' as const };
  await getBookingConfig(options);
  await searchPlaces({ clientChannel: 'ios', language: 'nl', sessionId: key, query: 'synthetic' }, options);
  await createQuote(toQuoteInput({
    origin: quote.trip.origin, destination: quote.trip.destination, stops: [], vehicle: 'van',
    pickupDate: '2027-01-11', pickupTime: '10:00', utcOffset: '+01:00',
    passengers: 5, luggage: quote.trip.luggage, extras: [],
  }, 'ios'), options);
  const headers = { Authorization: 'Quote ' + quote.quoteToken, 'Idempotency-Key': key };
  await submitBookingRequest(request, { ...options, headers });
  await recoverBookingAttempt({ ...options, headers });
  await getBookingRequest(idB, { ...options, headers: { Authorization: 'Booking ' + accepted.statusToken } });
  assert.equal(calls.length, 6);
  assert.ok(calls.every(call => new URL(call.url).pathname.startsWith('/api/booking/v1/')));
  assert.ok(calls.every(call => !call.url.includes(quote.quoteToken) && !call.url.includes(accepted.statusToken) && !call.url.includes('?')));
  assert.equal(new Headers(calls[3].init.headers).get('Authorization'), 'Quote ' + quote.quoteToken);
  assert.equal(new Headers(calls[5].init.headers).get('Authorization'), 'Booking ' + accepted.statusToken);
});

test('HTTP 429 preserves the server wait and blocks manual retries before another fetch', async t => {
  setBaseUrl('https://staging.example.test');
  let requests = 0;
  let now = 1000;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return Response.json({ requestId: idA, contractVersion: '1', error: { code: 'RATE_LIMITED' } },
      { status: 429, headers: { 'Retry-After': '60' } });
  });
  const policy = createBookingRequestPolicy({ baseUrl, environment: 'staging', platform: 'ios', proof }, () => now);
  await assert.rejects(getBookingConfig(policy), error => {
    assert.equal((error as { status: number }).status, 429);
    return true;
  });
  await assert.rejects(getBookingConfig(policy), /60 seconden/);
  assert.equal(requests, 1);
  now += 60_000;
  await assert.rejects(getBookingConfig(policy));
  assert.equal(requests, 2);
});

test('the shipped runtime has no production switch, fake proof, legacy path or query-token screen', () => {
  const runtime = readFileSync(new URL('./runtime.ts', import.meta.url), 'utf8');
  assert.match(runtime, /export const bookingEnabled = false/);
  assert.match(runtime, /proof: playIntegrityProof/);
  assert.match(runtime, /createAndroidPlayIntegrityProofProvider/);
  assert.match(runtime, /Platform\.OS/);
  for (const screen of ['../../app/index.tsx', '../../app/aanvraag/[id].tsx']) {
    const text = readFileSync(new URL(screen, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /params:\s*\{[^}]*token/);
    assert.doesNotMatch(text, /AsyncStorage|\/api\/booking\/(?!v1)/);
  }
});
