import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { ProofChallenge, ProofChallengeInput } from "@workspace/api-client-react";
import { canonicalBookingJson, playIntegrityRequestHashInput } from "@workspace/cab4sure-shared/booking-proof";
import { createAndroidPlayIntegrityProofProvider } from "./play-integrity";

const CHALLENGE: ProofChallenge = {
  requestId: "request-id",
  contractVersion: "1",
  challengeId: "01234567-89ab-4cde-8fab-0123456789ab",
  challenge: "c".repeat(43),
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};
const BODY = {
  clientChannel: "android",
  query: "Schiphol",
  sessionId: "0123456789abcdef",
  language: "nl",
};

test("Android provider requests a fresh challenge and binds Play Integrity to the exact request", async () => {
  const challengeInputs: ProofChallengeInput[] = [];
  const requestHashes: string[] = [];
  let prepared = 0;
  const provider = createAndroidPlayIntegrityProofProvider({
    baseUrl: "https://staging.example.test/api/booking/v1",
    environment: "staging",
    platform: "android",
    cloudProjectNumber: "996777708381",
    digestHex: async value => createHash("sha256").update(value).digest("hex"),
    createChallenge: async input => {
      challengeInputs.push(input);
      return CHALLENGE;
    },
    loadNativeApi: async () => ({
      prepareIntegrityTokenProviderAsync: async projectNumber => {
        assert.equal(projectNumber, "996777708381");
        prepared += 1;
      },
      requestIntegrityCheckAsync: async requestHash => {
        requestHashes.push(requestHash);
        return `encrypted-play-integrity-token-${requestHashes.length}`;
      },
    }),
  });
  assert.ok(provider);

  const first = await provider({
    method: "POST",
    path: "/api/booking/v1/places/search",
    body: BODY,
  });
  const second = await provider({
    method: "POST",
    path: "/api/booking/v1/places/search",
    body: BODY,
  });

  const bodyHash = createHash("sha256").update(canonicalBookingJson(BODY)).digest("hex");
  assert.equal(challengeInputs.length, 2);
  assert.deepEqual(challengeInputs[0], {
    platform: "android",
    method: "POST",
    path: "/api/booking/v1/places/search",
    bodyHash,
    idempotencyKey: null,
  });
  assert.equal(requestHashes[0], createHash("sha256").update(playIntegrityRequestHashInput({
    challengeId: CHALLENGE.challengeId,
    challenge: CHALLENGE.challenge,
    method: "POST",
    path: "/api/booking/v1/places/search",
    bodyHash,
    idempotencyKey: null,
  })).digest("hex"));
  assert.equal(prepared, 1);
  assert.equal(first["X-Cab4Sure-Proof-Mode"], "android-play-integrity");
  assert.equal(first["X-Cab4Sure-Proof"], "encrypted-play-integrity-token-1");
  assert.equal(first["X-Cab4Sure-Body-Hash"], bodyHash);
  assert.equal(second["X-Cab4Sure-Proof"], "encrypted-play-integrity-token-2");
});

test("Android proof provider fails closed when not Android or the public project number is absent", async () => {
  assert.equal(createAndroidPlayIntegrityProofProvider({
    platform: "web",
  }), undefined);
  assert.equal(createAndroidPlayIntegrityProofProvider({
    platform: "ios",
  }), undefined);

  let challengeRequested = false;
  const provider = createAndroidPlayIntegrityProofProvider({
    baseUrl: "https://staging.example.test/api/booking/v1",
    environment: "staging",
    platform: "android",
    createChallenge: async () => {
      challengeRequested = true;
      return CHALLENGE;
    },
  });
  assert.ok(provider);
  await assert.rejects(provider({
    method: "POST",
    path: "/api/booking/v1/places/search",
    body: BODY,
  }), /projectnummerconfiguratie ontbreekt/);
  assert.equal(challengeRequested, false);
});

test("Android proof provider rejects malformed or expired server challenges", async () => {
  const provider = createAndroidPlayIntegrityProofProvider({
    baseUrl: "https://staging.example.test/api/booking/v1",
    environment: "staging",
    platform: "android",
    cloudProjectNumber: "996777708381",
    digestHex: async value => createHash("sha256").update(value).digest("hex"),
    createChallenge: async () => ({ ...CHALLENGE, expiresAt: new Date(Date.now() - 1).toISOString() }),
    loadNativeApi: async () => {
      throw new Error("Native API must not run for an expired challenge");
    },
  });
  assert.ok(provider);
  await assert.rejects(provider({
    method: "POST",
    path: "/api/booking/v1/places/search",
    body: BODY,
  }), /geldige eenmalige beveiligingschallenge/);
});
