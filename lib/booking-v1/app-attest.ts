import {
  createProofChallenge,
  registerIosAttestKey,
  type IosAttestKeyInput,
  type IosAttestKeyResult,
  type ProofChallenge,
  type ProofChallengeInput,
} from "@workspace/api-client-react";
import { appAttestClientData, canonicalBookingJson } from "@workspace/cab4sure-shared/booking-proof";
import { resolveStagingBookingBaseUrl, type ProofProvider } from "./configuration";
import { createAppAttestKeyStorage } from "./app-attest-storage";

const REGISTRATION_PATH = "/api/booking/v1/proofs/ios/keys";
const PROTECTED_PATHS = new Set([
  "/api/booking/v1/places/search", "/api/booking/v1/quotes",
  "/api/booking/v1/requests", "/api/booking/v1/attempts/recover",
]);
const TRANSPORT = {
  cache: "no-store" as const,
  credentials: "omit" as const,
  redirect: "error" as const,
  headers: { "X-Cab4Sure-Contract-Version": "1" },
};

type NativeAppAttest = {
  isSupported: boolean;
  generateKeyAsync(): Promise<string>;
  attestKeyAsync(keyId: string, challenge: string): Promise<string>;
  generateAssertionAsync(keyId: string, challenge: string): Promise<string>;
};
type StoredKey = {
  version: 1;
  apiOrigin: string;
  keyId: string;
  registered: boolean;
  pending: IosAttestKeyInput | null;
};
type KeyStorage = {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
};
type Options = {
  baseUrl?: string;
  environment?: string;
  platform: string;
  loadNativeApi?: () => Promise<NativeAppAttest>;
  storage?: KeyStorage;
  createChallenge?: (input: ProofChallengeInput) => Promise<ProofChallenge>;
  registerKey?: (input: IosAttestKeyInput) => Promise<IosAttestKeyResult>;
  digestHex?: (value: string) => Promise<string>;
};

export function createIosAppAttestProofProvider(options: Options): ProofProvider | undefined {
  if (options.platform !== "ios") return undefined;
  const loadNativeApi = options.loadNativeApi ?? (() => import("@expo/app-integrity"));
  const bootstrapTransport = {
    ...TRANSPORT,
    async beforeRequest(request: { url: string; method: string }) {
      const base = resolveStagingBookingBaseUrl(options.baseUrl, options.environment);
      const url = new URL(request.url);
      if (url.origin !== new URL(base).origin || url.search || url.hash ||
          request.method !== "POST" ||
          !["/api/booking/v1/proofs/challenges", REGISTRATION_PATH].includes(url.pathname)) {
        throw new Error("App Attest-registratie mag uitsluitend naar de ingestelde staging-API.");
      }
    },
  };
  const makeChallenge = options.createChallenge ?? (input => createProofChallenge(input, bootstrapTransport));
  const registerKey = options.registerKey ?? (input => registerIosAttestKey(input, bootstrapTransport));
  const digestHex = options.digestHex ?? (async value => {
    const crypto = await import("expo-crypto");
    return crypto.digestStringAsync(crypto.CryptoDigestAlgorithm.SHA256, value, {
      encoding: crypto.CryptoEncoding.HEX,
    });
  });
  const storage = options.storage ?? nativeStorage(digestHex);
  // Prevent duplicate attestation/key generation when autocomplete and quoting overlap.
  // The server still enforces atomic counters if network delivery is out of order.
  let queue: Promise<unknown> = Promise.resolve();

  return request => {
    const operation = queue.then(async () => {
      const base = resolveStagingBookingBaseUrl(options.baseUrl, options.environment);
      const pathUrl = new URL(request.path, base);
      if (pathUrl.origin !== new URL(base).origin || pathUrl.search || pathUrl.hash ||
          request.method !== "POST" || !PROTECTED_PATHS.has(pathUrl.pathname)) {
        throw new Error("Voor deze handeling kan geen App Attest-bewijs worden aangevraagd.");
      }
      const api = await loadNativeApi();
      if (!api.isSupported) throw new Error("Dit toestel ondersteunt App Attest niet. Er is niets verstuurd.");
      const origin = new URL(base).origin;
      let key = parseStoredKey(await storage.read(), origin);
      if (!key) {
        const keyId = await api.generateKeyAsync();
        if (!validKeyId(keyId)) throw new Error("Apple gaf geen geldige App Attest-sleutel terug.");
        key = { version: 1, apiOrigin: origin, keyId, registered: false, pending: null };
        await storage.write(JSON.stringify(key));
      }
      if (!key.registered) {
        if (!key.pending) {
          const bodyHash = await checkedHash(digestHex, { keyId: key.keyId });
          const challenge = checkChallenge(await makeChallenge({
            platform: "ios", method: "POST", path: REGISTRATION_PATH,
            bodyHash, idempotencyKey: null,
          }));
          const attestationObject = await api.attestKeyAsync(key.keyId, appAttestClientData({
            purpose: "registration", keyId: key.keyId,
            challengeId: challenge.challengeId, challenge: challenge.challenge,
            method: "POST", path: REGISTRATION_PATH, bodyHash, idempotencyKey: null,
          }));
          if (typeof attestationObject !== "string" || attestationObject.length < 20 ||
              attestationObject.length > 44_000) throw new Error("Apple gaf geen bruikbare attestatie terug.");
          key.pending = {
            keyId: key.keyId, attestationObject,
            challengeId: challenge.challengeId, challenge: challenge.challenge,
          };
          // Persist before registration. A lost response retries this exact body,
          // not a second attestation or a new key.
          await storage.write(JSON.stringify(key));
        }
        const response = await registerKey(key.pending);
        if (response.contractVersion !== "1" || response.registered !== true) {
          throw new Error("De server heeft de App Attest-sleutel niet bevestigd.");
        }
        key = { ...key, registered: true, pending: null };
        await storage.write(JSON.stringify(key));
      }
      const bodyHash = await checkedHash(digestHex, request.body);
      const path = pathUrl.pathname as ProofChallengeInput["path"];
      const idempotencyKey = request.idempotencyKey ?? null;
      const challenge = checkChallenge(await makeChallenge({
        platform: "ios", method: "POST", path, bodyHash, idempotencyKey,
      }));
      const assertion = await api.generateAssertionAsync(key.keyId, appAttestClientData({
        purpose: "assertion", keyId: key.keyId,
        challengeId: challenge.challengeId, challenge: challenge.challenge,
        method: "POST", path, bodyHash, idempotencyKey,
      }));
      if (typeof assertion !== "string" || assertion.length < 20 || assertion.length > 16_000) {
        throw new Error("Apple gaf geen bruikbaar aanvraagbewijs terug.");
      }
      return {
        "X-Cab4Sure-Proof-Mode": "ios-app-attest",
        "X-Cab4Sure-Proof": assertion,
        "X-Cab4Sure-Key-Id": key.keyId,
        "X-Cab4Sure-Challenge-Id": challenge.challengeId,
        "X-Cab4Sure-Challenge": challenge.challenge,
        "X-Cab4Sure-Body-Hash": bodyHash,
      };
    });
    queue = operation.catch(() => undefined);
    return operation;
  };
}

function nativeStorage(digestHex: (value: string) => Promise<string>): KeyStorage {
  const secureStore = () => import("expo-secure-store");
  return createAppAttestKeyStorage({
    async isAvailableAsync() {
      const store = await secureStore();
      return store.isAvailableAsync();
    },
    async getItemAsync(key) {
      return (await secureStore()).getItemAsync(key);
    },
    async setItemAsync(key, value) {
      const store = await secureStore();
      await store.setItemAsync(key, value, { keychainAccessible: store.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    },
    async deleteItemAsync(key) { await (await secureStore()).deleteItemAsync(key); },
  }, digestHex);
}

function parseStoredKey(value: string | null, origin: string): StoredKey | null {
  if (!value) return null;
  const parsed = JSON.parse(value) as StoredKey;
  if (parsed.version !== 1 || parsed.apiOrigin !== origin || !validKeyId(parsed.keyId) ||
      typeof parsed.registered !== "boolean" || (parsed.pending !== null &&
      (!parsed.pending || parsed.pending.keyId !== parsed.keyId ||
       typeof parsed.pending.attestationObject !== "string" ||
       typeof parsed.pending.challengeId !== "string" || typeof parsed.pending.challenge !== "string"))) {
    throw new Error("De opgeslagen App Attest-registratie is niet bruikbaar. Er is niets verstuurd.");
  }
  return parsed;
}

function validKeyId(value: string): boolean {
  return typeof value === "string" && /^[A-Za-z0-9+/]{43}=$/.test(value);
}

async function checkedHash(digest: (value: string) => Promise<string>, value: unknown) {
  const hash = await digest(canonicalBookingJson(value));
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("De aanvraag kon niet veilig worden vastgelegd.");
  return hash;
}

function checkChallenge(value: ProofChallenge): ProofChallenge {
  const expiresAt = Date.parse(value?.expiresAt);
  if (!value || value.contractVersion !== "1" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.challengeId) ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.challenge) ||
      !Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 122_000) {
    throw new Error("De server gaf geen geldige eenmalige beveiligingschallenge terug.");
  }
  return value;
}
