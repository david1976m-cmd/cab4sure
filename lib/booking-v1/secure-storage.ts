import { schemas } from './validation';
import type {
  BookingRequestInput as BookingInput,
  BookingStatus,
  Quote,
} from '@workspace/api-client-react';
import { mergeMonotonicStatus } from './status';

const PENDING_MANIFEST_KEY = 'c4s.v1.pending.manifest';
const PENDING_CHUNK_PREFIX = 'c4s.v1.pending';
const STATUS_CAPABILITY_PREFIX = 'c4s.v1.status-capability.';
const STATUS_SNAPSHOT_PREFIX = 'c4s.v1.status-snapshot.';
const LAST_BOOKING_KEY = 'c4s.v1.last-booking-id';
const MAX_CHUNK_CODE_UNITS = 400;
const RECOVERY_GRACE_MS = 24 * 60 * 60 * 1000;
export type PendingBookingAttempt = {
  quote: Quote;
  request: BookingInput;
  idempotencyKey: string;
  recoverUntil: string;
};

export type BookingStatusCapability = {
  bookingId: string;
  statusToken: string;
  deleteAfter: string;
  statusTokenExpiresAt: string;
};

export type SecureKeyValueStore = {
  isAvailableAsync(): Promise<boolean>;
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};

type PendingManifest = {
  version: 1;
  idempotencyKey: string;
  chunks: number;
  recoverUntil: string;
};

type StoredStatusSnapshot = {
  status: BookingStatus;
  deleteAfter: string;
};

function splitPayload(value: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < value.length) {
    let end = Math.min(start + MAX_CHUNK_CODE_UNITS, value.length);
    if (end < value.length) {
      const previous = value.charCodeAt(end - 1);
      const next = value.charCodeAt(end);
      if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        end -= 1;
      }
    }
    chunks.push(value.slice(start, end));
    start = end;
  }
  return chunks;
}

function validIdempotencyKey(value: string) {
  return /^[a-f0-9]{32}$/.test(value);
}

function parsePending(value: unknown): PendingBookingAttempt | null {
  if (!value || typeof value !== 'object') return null;
  const attempt = value as Partial<PendingBookingAttempt>;
  try {
    const quote = schemas.Quote.parse(attempt.quote);
    const request = schemas.BookingInput.parse(attempt.request);
    if (
      typeof attempt.idempotencyKey !== 'string' ||
      !validIdempotencyKey(attempt.idempotencyKey) ||
      request.tripRevision !== quote.tripRevision ||
      typeof attempt.recoverUntil !== 'string' ||
      !Number.isFinite(Date.parse(attempt.recoverUntil)) ||
      new Date(attempt.recoverUntil).getTime() <
        new Date(quote.expiresAt).getTime() + RECOVERY_GRACE_MS
    ) {
      return null;
    }
    return {
      quote,
      request,
      idempotencyKey: attempt.idempotencyKey,
      recoverUntil: attempt.recoverUntil,
    };
  } catch {
    return null;
  }
}

function parseCapability(value: unknown): BookingStatusCapability | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<BookingStatusCapability>;
  if (
    typeof item.bookingId !== 'string' ||
    !/^[a-f0-9-]{36}$/i.test(item.bookingId) ||
    typeof item.statusToken !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(item.statusToken) ||
    typeof item.deleteAfter !== 'string' ||
    !Number.isFinite(Date.parse(item.deleteAfter)) ||
    typeof item.statusTokenExpiresAt !== 'string' ||
    !Number.isFinite(Date.parse(item.statusTokenExpiresAt))
  ) {
    return null;
  }
  return item as BookingStatusCapability;
}

export class BookingSecureStorage {
  private readonly store: SecureKeyValueStore;

  constructor(store: SecureKeyValueStore) {
    this.store = store;
  }

  private async assertAvailable() {
    if (!(await this.store.isAvailableAsync())) {
      throw new Error('Beveiligde opslag is niet beschikbaar op dit toestel.');
    }
  }

  private chunkKey(idempotencyKey: string, index: number) {
    return `${PENDING_CHUNK_PREFIX}.${idempotencyKey}.${index}`;
  }

  private async readManifest(): Promise<PendingManifest | null> {
    const raw = await this.store.getItemAsync(PENDING_MANIFEST_KEY);
    if (!raw) return null;
    try {
      const value = JSON.parse(raw) as Partial<PendingManifest>;
      if (
        value.version !== 1 ||
        typeof value.idempotencyKey !== 'string' ||
        !validIdempotencyKey(value.idempotencyKey) ||
        !Number.isInteger(value.chunks) ||
        (value.chunks ?? 0) < 1 ||
        (value.chunks ?? 0) > 100 ||
        typeof value.recoverUntil !== 'string' ||
        !Number.isFinite(Date.parse(value.recoverUntil))
      ) {
        throw new Error('De herstelset heeft ongeldige opslaggegevens.');
      }
      return value as PendingManifest;
    } catch {
      throw new Error(
        'De beveiligde herstelset is onleesbaar. Er worden geen nieuwe aanvragen verstuurd.',
      );
    }
  }

  private async removeManifestChunks(manifest: PendingManifest | null) {
    if (!manifest) return;
    await Promise.all(
      Array.from({ length: manifest.chunks }, (_, index) =>
        this.store.deleteItemAsync(this.chunkKey(manifest.idempotencyKey, index)),
      ),
    );
  }

  async savePending(attempt: PendingBookingAttempt): Promise<void> {
    await this.assertAvailable();
    const parsed = parsePending(attempt);
    if (!parsed || Date.parse(parsed.recoverUntil) <= Date.now()) {
      throw new Error('De herstelset is ongeldig of verlopen.');
    }

    const serialized = JSON.stringify(parsed);
    const previous = await this.readManifest();
    if (previous) {
      const existing = await this.loadPending();
      if (existing) {
        if (existing.idempotencyKey !== parsed.idempotencyKey) {
          throw new Error(
            'Er staat nog een onzekere aanvraag open. Herstel deze eerst voordat u een nieuwe start.',
          );
        }
        if (JSON.stringify(existing) !== serialized) {
          throw new Error(
            'De bestaande aanvraag blijft ongewijzigd; gebruik dezelfde herstelgegevens.',
          );
        }
        return;
      }
    }

    const chunks = splitPayload(serialized);
    const nextManifest: PendingManifest = {
      version: 1,
      idempotencyKey: parsed.idempotencyKey,
      chunks: chunks.length,
      recoverUntil: parsed.recoverUntil,
    };

    let manifestCommitted = false;
    try {
      await Promise.all(chunks.map((chunk, index) =>
        this.store.setItemAsync(this.chunkKey(parsed.idempotencyKey, index), chunk),
      ));
      const storedChunks = await Promise.all(chunks.map((_, index) =>
        this.store.getItemAsync(this.chunkKey(parsed.idempotencyKey, index)),
      ));
      if (storedChunks.join('') !== serialized) {
        throw new Error('Beveiligde herstelset kon niet worden gecontroleerd.');
      }
      await this.store.setItemAsync(PENDING_MANIFEST_KEY, JSON.stringify(nextManifest));
      if (await this.store.getItemAsync(PENDING_MANIFEST_KEY) !== JSON.stringify(nextManifest)) {
        throw new Error('Beveiligde herstelset kon niet worden vastgelegd.');
      }
      manifestCommitted = true;
      if (
        previous &&
        previous.idempotencyKey !== nextManifest.idempotencyKey
      ) {
        await this.removeManifestChunks(previous);
      }
    } catch {
      if (!manifestCommitted && previous?.idempotencyKey !== nextManifest.idempotencyKey) {
        await Promise.all(chunks.map((_, index) =>
          this.store.deleteItemAsync(this.chunkKey(parsed.idempotencyKey, index)),
        )).catch(() => undefined);
      }
      throw new Error('Opslaan van de beveiligde herstelset is mislukt; er is niets verzonden.');
    }
  }

  async loadPending(now = Date.now()): Promise<PendingBookingAttempt | null> {
    await this.assertAvailable();
    const manifest = await this.readManifest();
    if (!manifest) return null;
    if (now >= Date.parse(manifest.recoverUntil)) {
      await this.removeManifestChunks(manifest);
      await this.store.deleteItemAsync(PENDING_MANIFEST_KEY);
      return null;
    }

    const chunks = await Promise.all(
      Array.from({ length: manifest.chunks }, (_, index) =>
        this.store.getItemAsync(this.chunkKey(manifest.idempotencyKey, index)),
      ),
    );
    if (chunks.some((chunk) => chunk === null)) {
      throw new Error(
        'De beveiligde herstelset is onvolledig. Er worden geen nieuwe aanvragen verstuurd.',
      );
    }
    try {
      const parsed = parsePending(JSON.parse((chunks as string[]).join('')));
      if (
        !parsed ||
        parsed.idempotencyKey !== manifest.idempotencyKey ||
        parsed.recoverUntil !== manifest.recoverUntil
      ) {
        throw new Error('De herstelset wijkt af van de opgeslagen aanvraag.');
      }
      return parsed;
    } catch {
      throw new Error(
        'De beveiligde herstelset is ongeldig. Er worden geen nieuwe aanvragen verstuurd.',
      );
    }
  }

  async clearPending(): Promise<void> {
    await this.assertAvailable();
    const manifest = await this.readManifest();
    await this.removeManifestChunks(manifest);
    await this.store.deleteItemAsync(PENDING_MANIFEST_KEY);
  }

  async saveStatusCapability(capability: BookingStatusCapability): Promise<void> {
    await this.assertAvailable();
    const parsed = parseCapability(capability);
    if (
      !parsed ||
      Date.now() >= Math.min(
        Date.parse(parsed.deleteAfter),
        Date.parse(parsed.statusTokenExpiresAt),
      )
    ) {
      throw new Error('De statusbevoegdheid is ongeldig of verlopen.');
    }
    const key = `${STATUS_CAPABILITY_PREFIX}${parsed.bookingId}`;
    const value = JSON.stringify(parsed);
    await this.store.setItemAsync(key, value);
    if (await this.store.getItemAsync(key) !== value) {
      throw new Error('De beveiligde statusbevoegdheid kon niet worden gecontroleerd.');
    }
    await this.store.setItemAsync(LAST_BOOKING_KEY, parsed.bookingId);
  }

  async completeAcceptedAttempt(capability: BookingStatusCapability): Promise<void> {
    await this.saveStatusCapability(capability);
    await this.clearPending();
  }

  async loadLastStatusCapability(): Promise<BookingStatusCapability | null> {
    await this.assertAvailable();
    const bookingId = await this.store.getItemAsync(LAST_BOOKING_KEY);
    return bookingId ? this.loadStatusCapability(bookingId) : null;
  }

  async loadStatusCapability(
    bookingId: string,
    now = Date.now(),
  ): Promise<BookingStatusCapability | null> {
    await this.assertAvailable();
    if (!/^[a-f0-9-]{36}$/i.test(bookingId)) return null;
    const key = `${STATUS_CAPABILITY_PREFIX}${bookingId}`;
    const raw = await this.store.getItemAsync(key);
    if (!raw) return null;
    try {
      const capability = parseCapability(JSON.parse(raw));
      if (
        !capability ||
        capability.bookingId !== bookingId ||
        now >= Math.min(
          Date.parse(capability.deleteAfter),
          Date.parse(capability.statusTokenExpiresAt),
        )
      ) {
        await this.store.deleteItemAsync(key);
        return null;
      }
      return capability;
    } catch {
      await this.store.deleteItemAsync(key);
      return null;
    }
  }

  async loadLatestStatus(
    bookingId: string,
    now = Date.now(),
  ): Promise<BookingStatus | null> {
    await this.assertAvailable();
    if (!/^[a-f0-9-]{36}$/i.test(bookingId)) return null;
    const key = `${STATUS_SNAPSHOT_PREFIX}${bookingId}`;
    const raw = await this.store.getItemAsync(key);
    if (!raw) return null;
    try {
      const stored = JSON.parse(raw) as Partial<StoredStatusSnapshot>;
      const status = schemas.BookingStatus.parse(stored.status);
      if (
        status.bookingId !== bookingId ||
        typeof stored.deleteAfter !== 'string' ||
        !Number.isFinite(Date.parse(stored.deleteAfter))
      ) {
        throw new Error('Ongeldige statusopslag.');
      }
      if (now >= Date.parse(stored.deleteAfter)) {
        await this.store.deleteItemAsync(key);
        return null;
      }
      return status;
    } catch {
      await this.store.deleteItemAsync(key);
      return null;
    }
  }

  async saveLatestStatus(
    status: BookingStatus,
    deleteAfter: string,
  ): Promise<BookingStatus> {
    await this.assertAvailable();
    const validated = schemas.BookingStatus.parse(status);
    if (!Number.isFinite(Date.parse(deleteAfter)) || Date.now() >= Date.parse(deleteAfter)) {
      throw new Error('De statusopslag is verlopen.');
    }
    const key = `${STATUS_SNAPSHOT_PREFIX}${validated.bookingId}`;
    const previous = await this.loadLatestStatus(validated.bookingId);
    const next = mergeMonotonicStatus(previous, validated);
    if (previous && next === previous) return previous;
    const value = JSON.stringify({ status: next, deleteAfter } satisfies StoredStatusSnapshot);
    await this.store.setItemAsync(key, value);
    if (await this.store.getItemAsync(key) !== value) {
      throw new Error('De status kon niet veilig worden opgeslagen.');
    }
    return next;
  }
}

export function recoveryUntilForQuote(quote: Quote): string {
  return new Date(Date.parse(quote.expiresAt) + RECOVERY_GRACE_MS).toISOString();
}
