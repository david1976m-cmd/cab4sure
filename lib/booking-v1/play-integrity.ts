import {
  createProofChallenge,
  type ProofChallenge,
  type ProofChallengeInput,
  type ProofChallengeInputPath,
} from "@workspace/api-client-react";
import {
  canonicalBookingJson,
  playIntegrityRequestHashInput,
} from "@workspace/cab4sure-shared/booking-proof";
import { resolveStagingBookingBaseUrl, type ProofProvider } from "./configuration";

const ALLOWED_PATHS = new Set<ProofChallengeInputPath>([
  "/api/booking/v1/places/search",
  "/api/booking/v1/quotes",
  "/api/booking/v1/requests",
  "/api/booking/v1/attempts/recover",
]);

type NativeIntegrityApi = {
  prepareIntegrityTokenProviderAsync(cloudProjectNumber: string): Promise<void>;
  requestIntegrityCheckAsync(requestHash: string): Promise<string>;
};

type AndroidPlayIntegrityProviderOptions = {
  baseUrl?: string;
  environment?: string;
  platform: string;
  cloudProjectNumber?: string;
  loadNativeApi?: () => Promise<NativeIntegrityApi>;
  createChallenge?: (input: ProofChallengeInput) => Promise<ProofChallenge>;
  digestHex?: (value: string) => Promise<string>;
};

export function createAndroidPlayIntegrityProofProvider(
  options: AndroidPlayIntegrityProviderOptions,
): ProofProvider | undefined {
  if (options.platform !== "android") return undefined;

  let providerPreparation: Promise<void> | null = null;
  const loadNativeApi = options.loadNativeApi ?? (async () => {
    const integrity = await import("@expo/app-integrity");
    return integrity;
  });
  const makeChallenge = options.createChallenge ?? (input => createProofChallenge(input, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    headers: { "X-Cab4Sure-Contract-Version": "1" },
  }));
  const digestHex = options.digestHex ?? (async value => {
    const Crypto = await import("expo-crypto");
    return Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      value,
      { encoding: Crypto.CryptoEncoding.HEX },
    );
  });

  return async request => {
    const base = resolveStagingBookingBaseUrl(options.baseUrl, options.environment);
    const cloudProjectNumber = options.cloudProjectNumber?.trim();
    if (!cloudProjectNumber || !/^\d{6,20}$/.test(cloudProjectNumber)) {
      throw new Error("De openbare Google Cloud-projectnummerconfiguratie ontbreekt.");
    }

    const method = request.method.toUpperCase();
    const path = new URL(request.path, base).pathname;
    if (method !== "POST" || !ALLOWED_PATHS.has(path as ProofChallengeInputPath)) {
      throw new Error("Voor deze handeling kan geen Play Integrity-bewijs worden aangevraagd.");
    }
    const bodyHash = await digestHex(canonicalBookingJson(request.body));
    if (!/^[a-f0-9]{64}$/.test(bodyHash)) throw new Error("De aanvraag kon niet veilig worden vastgelegd.");
    const idempotencyKey = request.idempotencyKey ?? null;
    const challengeInput: ProofChallengeInput = {
      platform: "android",
      method: "POST",
      path: path as ProofChallengeInputPath,
      bodyHash,
      idempotencyKey,
    };
    const challenge = validateChallenge(await makeChallenge(challengeInput));
    const requestHash = await digestHex(playIntegrityRequestHashInput({
      challengeId: challenge.challengeId,
      challenge: challenge.challenge,
      method,
      path,
      bodyHash,
      idempotencyKey,
    }));
    if (!/^[a-f0-9]{64}$/.test(requestHash)) throw new Error("De beveiligde aanvraaghash is ongeldig.");

    const api = await loadNativeApi();
    const prepare = () => {
      providerPreparation ??= api.prepareIntegrityTokenProviderAsync(cloudProjectNumber)
        .catch(error => {
          providerPreparation = null;
          throw error;
        });
      return providerPreparation;
    };
    await prepare();
    let token: string;
    try {
      token = await api.requestIntegrityCheckAsync(requestHash);
    } catch (error) {
      if (!hasErrorCode(error, "ERR_APP_INTEGRITY_PROVIDER_INVALID")) throw error;
      providerPreparation = null;
      await prepare();
      token = await api.requestIntegrityCheckAsync(requestHash);
    }
    if (typeof token !== "string" || token.length < 20 || token.length > 16_000) {
      throw new Error("Google heeft geen bruikbaar Play Integrity-bewijs teruggegeven.");
    }

    return {
      "X-Cab4Sure-Proof-Mode": "android-play-integrity",
      "X-Cab4Sure-Proof": token,
      "X-Cab4Sure-Challenge-Id": challenge.challengeId,
      "X-Cab4Sure-Challenge": challenge.challenge,
      "X-Cab4Sure-Body-Hash": bodyHash,
    };
  };
}

function validateChallenge(value: ProofChallenge): ProofChallenge {
  const expiresAt = Date.parse(value?.expiresAt);
  if (
    !value ||
    value.contractVersion !== "1" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.challengeId) ||
    !/^[A-Za-z0-9_-]{43}$/.test(value.challenge) ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= Date.now() ||
    expiresAt > Date.now() + 122_000
  ) {
    throw new Error("De server gaf geen geldige eenmalige beveiligingschallenge terug.");
  }
  return value;
}

function hasErrorCode(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === code);
}
