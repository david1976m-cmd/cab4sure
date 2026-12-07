import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { setBaseUrl, type IosAttestKeyInput, type ProofChallengeInput } from "@workspace/api-client-react";
import { appAttestClientData, canonicalBookingJson } from "@workspace/cab4sure-shared/booking-proof";
import { createIosAppAttestProofProvider } from "./app-attest";
import { createAppAttestKeyStorage } from "./app-attest-storage";

const base = {
  platform: "ios", environment: "staging",
  baseUrl: "https://staging.example.test/api/booking/v1",
  digestHex: async (value: string) => hash(value),
};
const keyId = Buffer.alloc(32, 1).toString("base64");
const request = {
  method: "POST", path: "/api/booking/v1/requests",
  body: { clientChannel: "ios", contact: { fullName: "Testnaam" } },
  idempotencyKey: "idempotency-test-1234",
};
const challenge = () => ({
  requestId: "test", contractVersion: "1" as const,
  challengeId: "01234567-89ab-4cde-8fab-0123456789ab",
  challenge: "c".repeat(43), expiresAt: new Date(Date.now() + 60_000).toISOString(),
});

function harness() {
  let value: string | null = null;
  let generatedKeys = 0;
  let attestations = 0;
  const assertions: string[] = [];
  const attestData: string[] = [];
  const challenges: ProofChallengeInput[] = [];
  const registrations: IosAttestKeyInput[] = [];
  const options = {
    ...base,
    storage: { read: async () => value, write: async (next: string) => { value = next; } },
    createChallenge: async (input: ProofChallengeInput) => {
      challenges.push(input);
      return challenge();
    },
    registerKey: async (input: IosAttestKeyInput) => {
      registrations.push(input);
      return { requestId: "test", contractVersion: "1" as const, registered: true as const };
    },
    loadNativeApi: async () => ({
      isSupported: true,
      generateKeyAsync: async () => { generatedKeys++; return keyId; },
      attestKeyAsync: async (_keyId: string, data: string) => {
        attestations++; attestData.push(data); return "native-attestation-object-for-test";
      },
      generateAssertionAsync: async (_keyId: string, data: string) => {
        assertions.push(data); return "native-assertion-object-for-test";
      },
    }),
  };
  return {
    options, attestData, assertions, challenges, registrations,
    state: () => ({ value, generatedKeys, attestations }),
  };
}

test("iOS registers once and signs each exact request with its device-specific key", async () => {
  const h = harness();
  const provider = createIosAppAttestProofProvider(h.options)!;
  const first = await provider(request);
  await provider(request);
  const registrationHash = hash(canonicalBookingJson({ keyId }));
  assert.deepEqual(h.challenges[0], {
    platform: "ios", method: "POST", path: "/api/booking/v1/proofs/ios/keys",
    bodyHash: registrationHash, idempotencyKey: null,
  });
  assert.equal(h.attestData[0], appAttestClientData({
    purpose: "registration", keyId,
    challengeId: challenge().challengeId, challenge: challenge().challenge,
    method: "POST", path: "/api/booking/v1/proofs/ios/keys",
    bodyHash: registrationHash, idempotencyKey: null,
  }));
  assert.equal(h.assertions[0], appAttestClientData({
    purpose: "assertion", keyId,
    challengeId: challenge().challengeId, challenge: challenge().challenge,
    method: "POST", path: request.path, bodyHash: hash(canonicalBookingJson(request.body)),
    idempotencyKey: request.idempotencyKey,
  }));
  assert.equal(h.state().generatedKeys, 1);
  assert.equal(h.state().attestations, 1);
  assert.equal(h.registrations.length, 1);
  assert.equal(h.assertions.length, 2);
  assert.equal(first["X-Cab4Sure-Key-Id"], keyId);
  assert.equal(first["X-Cab4Sure-Proof-Mode"], "ios-app-attest");
  assert.equal(JSON.parse(h.state().value!).pending, null);
});

test("iOS retries the identical pending registration after a lost response, including a client restart", async () => {
  const h = harness();
  let firstBody: IosAttestKeyInput | null = null;
  const failed = createIosAppAttestProofProvider({
    ...h.options,
    registerKey: async input => { firstBody = input; throw new Error("lost response"); },
  })!;
  await assert.rejects(failed(request), /lost response/);
  assert.equal(h.assertions.length, 0);
  const restarted = createIosAppAttestProofProvider(h.options)!;
  await restarted(request);
  assert.deepEqual(h.registrations[0], firstBody);
  assert.equal(h.state().generatedKeys, 1);
  assert.equal(h.state().attestations, 1);
});

test("concurrent iOS operations generate only one key/registration", async () => {
  const h = harness();
  const provider = createIosAppAttestProofProvider(h.options)!;
  await Promise.all([provider(request), provider(request), provider(request)]);
  assert.equal(h.state().generatedKeys, 1);
  assert.equal(h.registrations.length, 1);
  assert.equal(h.assertions.length, 3);
});

test("iOS remains closed for browser, unsupported devices, wrong origins, corrupt storage and stale challenges", async () => {
  assert.equal(createIosAppAttestProofProvider({ ...base, platform: "web" }), undefined);
  assert.equal(createIosAppAttestProofProvider({ ...base, platform: "android" }), undefined);
  const h = harness();
  const unsupported = createIosAppAttestProofProvider({
    ...h.options, loadNativeApi: async () => ({ ...await h.options.loadNativeApi(), isSupported: false }),
  })!;
  await assert.rejects(unsupported(request), /ondersteunt App Attest niet/);
  assert.equal(h.state().generatedKeys, 0);
  const provider = createIosAppAttestProofProvider(h.options)!;
  await assert.rejects(provider({ ...request, path: "https://other.example.test" + request.path }));
  await assert.rejects(provider({ ...request, path: request.path + "?token=x" }));
  const corrupt = createIosAppAttestProofProvider({
    ...h.options, storage: { ...h.options.storage, read: async () => '{"version":99}' },
  })!;
  await assert.rejects(corrupt(request), /niet bruikbaar/);
  const expired = createIosAppAttestProofProvider({
    ...h.options, createChallenge: async () => ({ ...challenge(), expiresAt: new Date(0).toISOString() }),
  })!;
  await assert.rejects(expired(request), /eenmalige beveiligingschallenge/);
  assert.equal(h.state().attestations, 0);
});

test("the iOS default transport uses the generated API client for challenge and registration", async t => {
  setBaseUrl("https://staging.example.test");
  t.after(() => setBaseUrl(null));
  const h = harness();
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(url);
    if (url.endsWith("/proofs/challenges")) return Response.json(challenge());
    if (url.endsWith("/proofs/ios/keys")) return Response.json({
      requestId: "test", contractVersion: "1", registered: true,
    });
    throw new Error("Unexpected network request");
  });
  const { createChallenge: _challenge, registerKey: _register, ...options } = h.options;
  await createIosAppAttestProofProvider(options)!(request);
  assert.deepEqual(urls.map(url => new URL(url).pathname), [
    "/api/booking/v1/proofs/challenges", "/api/booking/v1/proofs/ios/keys",
    "/api/booking/v1/proofs/challenges",
  ]);
});

test("iOS bootstrap refuses a generated client pointing at a different server before fetch", async t => {
  setBaseUrl("https://wrong.example.test");
  t.after(() => setBaseUrl(null));
  const h = harness();
  let networkCalls = 0;
  t.mock.method(globalThis, "fetch", async () => { networkCalls++; return Response.json(challenge()); });
  const { createChallenge: _challenge, registerKey: _register, ...options } = h.options;
  await assert.rejects(createIosAppAttestProofProvider(options)!(request), /ingestelde staging-API/);
  assert.equal(networkCalls, 0);
  assert.equal(h.state().attestations, 0);
});

function hash(value: string) { return createHash("sha256").update(value).digest("hex"); }

test("large App Attest registrations use verified small SecureStore chunks and preserve the previous snapshot on failure", async () => {
  const values = new Map<string, string>();
  let writesBeforeFailure = Infinity;
  const driver = {
    isAvailableAsync: async () => true,
    getItemAsync: async (key: string) => values.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => {
      if (writesBeforeFailure-- <= 0) throw new Error("storage interrupted");
      assert.ok(Buffer.byteLength(value) <= 1800);
      values.set(key, value);
    },
    deleteItemAsync: async (key: string) => { values.delete(key); },
  };
  const storage = createAppAttestKeyStorage(driver, async value => hash(value));
  const first = JSON.stringify({ keyId, pending: "a".repeat(12_000) });
  await storage.write(first);
  assert.equal(await storage.read(), first);
  writesBeforeFailure = 2;
  await assert.rejects(storage.write(JSON.stringify({ keyId, pending: "b".repeat(12_000) })), /interrupted/);
  assert.equal(await storage.read(), first);
  writesBeforeFailure = Infinity;
  const registered = JSON.stringify({ keyId, registered: true });
  await storage.write(registered);
  assert.equal(await createAppAttestKeyStorage(driver, async value => hash(value)).read(), registered);
  const chunkKey = [...values.keys()].find(key => key.includes(hash(registered)))!;
  values.set(chunkKey, "corrupt");
  await assert.rejects(storage.read(), /gecontroleerd/);
});
