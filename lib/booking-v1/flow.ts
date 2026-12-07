import type { BookingAccepted, BookingRecovery, BookingRequestInput, Quote } from '@workspace/api-client-react';
import { BookingSecureStorage, recoveryUntilForQuote, type PendingBookingAttempt } from './secure-storage';
import { schemas } from './validation';

type BookingApi = {
  submit(attempt: PendingBookingAttempt): Promise<BookingAccepted>;
  recover(attempt: PendingBookingAttempt): Promise<BookingRecovery>;
};

/** One coordinator per application. Persist first, and recover before any retry. */
export class BookingFlow {
  private busy = false;
  constructor(private storage: BookingSecureStorage, private api: BookingApi) {}

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('Een aanvraag wordt al gecontroleerd of verstuurd.');
    this.busy = true;
    try { return await operation(); } finally { this.busy = false; }
  }

  private async accept(result: BookingAccepted) {
    const accepted = schemas.Accepted.parse(result);
    await this.storage.saveStatusCapability({
      bookingId: accepted.status.bookingId,
      statusToken: accepted.statusToken,
      deleteAfter: accepted.deleteAfter,
      statusTokenExpiresAt: accepted.statusTokenExpiresAt,
    });
    await this.storage.saveLatestStatus(accepted.status, accepted.deleteAfter);
    await this.storage.clearPending();
    return accepted;
  }

  async submit(quote: Quote, request: BookingRequestInput, idempotencyKey: string) {
    return this.exclusive(async () => {
      schemas.Quote.parse(quote);
      schemas.BookingInput.parse(request);
      if (Date.parse(quote.expiresAt) <= Date.now()) throw new Error('De prijs is verlopen. Bereken opnieuw.');
      if (request.tripRevision !== quote.tripRevision) throw new Error('De aanvraag hoort niet bij deze prijs.');
      if (await this.storage.loadPending()) {
        throw new Error('Er staat nog een onzekere aanvraag open. Controleer die eerst.');
      }
      const attempt = { quote, request, idempotencyKey, recoverUntil: recoveryUntilForQuote(quote) };
      await this.storage.savePending(attempt);
      return this.accept(await this.api.submit(attempt));
    });
  }

  private async inspect() {
    const attempt = await this.storage.loadPending();
    if (!attempt) return { kind: 'empty' as const };
    const recovery = schemas.Recovery.parse(await this.api.recover(attempt));
    if (recovery.outcome === 'found') {
      const accepted = await this.accept({
        ...recovery, acceptedAt: recovery.status.acceptedAt,
        statusTokenExpiresAt: recovery.statusTokenExpiresAt ?? recovery.deleteAfter,
      });
      return { kind: 'found' as const, accepted };
    }
    // Even an expired or unusable quote is retained until its outcome is
    // resolved. A late first request must never be followed by a new key.
    return {
      kind: 'unresolved' as const, attempt,
      retryable: recovery.quoteUsable && Date.parse(attempt.quote.expiresAt) > Date.now(),
    };
  }

  async recover() { return this.exclusive(() => this.inspect()); }

  async retry() {
    return this.exclusive(async () => {
      const result = await this.inspect();
      if (result.kind === 'found') return result.accepted;
      if (result.kind !== 'unresolved' || !result.retryable) {
        throw new Error('De eerdere aanvraag kan niet veilig opnieuw worden verstuurd. Neem contact op met Cab4Sure.');
      }
      // Identical body, quote capability, trip revision and idempotency key.
      return this.accept(await this.api.submit(result.attempt));
    });
  }
}
