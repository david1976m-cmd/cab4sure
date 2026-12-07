export type PlayIntegrityRequestBinding = {
  challengeId: string;
  challenge: string;
  method: string;
  path: string;
  bodyHash: string;
  idempotencyKey: string | null;
};

/**
 * Stable JSON used for hashes shared between Expo clients and the API server.
 * This preserves the exact canonicalization rules used by booking fingerprints.
 */
export function canonicalBookingJson(value: unknown): string {
  return canonicalize(value, new Set());
}

export function playIntegrityRequestHashInput(binding: PlayIntegrityRequestBinding): string {
  return canonicalBookingJson({
    purpose: "cab4sure-play-integrity-v1",
    challengeId: binding.challengeId,
    challenge: binding.challenge,
    method: binding.method.toUpperCase(),
    path: binding.path,
    bodyHash: binding.bodyHash,
    idempotencyKey: binding.idempotencyKey,
  });
}

/** Expo App Integrity hashes this UTF-8 string internally. Do not hash it twice in the client. */
export function appAttestClientData(
  binding: PlayIntegrityRequestBinding & { keyId: string; purpose: "registration" | "assertion" },
): string {
  return canonicalBookingJson({
    purpose: `cab4sure-app-attest-${binding.purpose}-v1`,
    keyId: binding.keyId,
    challengeId: binding.challengeId,
    challenge: binding.challenge,
    method: binding.method.toUpperCase(),
    path: binding.path,
    bodyHash: binding.bodyHash,
    idempotencyKey: binding.idempotencyKey,
  });
}

function canonicalize(value: unknown, ancestors: Set<object>): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Cannot canonicalize a non-finite number");
    return JSON.stringify(value);
  }
  if (typeof value !== "object") throw new TypeError("Cannot canonicalize an unsupported value");
  if (ancestors.has(value)) throw new TypeError("Cannot canonicalize a circular value");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map(item => canonicalize(item, ancestors)).join(",")}]`;
    }
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key =>
      `${JSON.stringify(key)}:${canonicalize(object[key], ancestors)}`
    ).join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}
