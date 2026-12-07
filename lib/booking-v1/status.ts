import type { BookingStatus } from '@workspace/api-client-react';

/**
 * Rejects stale polls by the server's version counter. Public status labels
 * are not assumed to be terminal; a higher server version remains authoritative.
 */
export function mergeMonotonicStatus(
  previous: BookingStatus | null,
  next: BookingStatus,
): BookingStatus {
  if (!previous) return next;
  if (previous.bookingId !== next.bookingId) {
    throw new Error('Status hoort bij een andere aanvraag.');
  }
  if (next.statusVersion <= previous.statusVersion) return previous;
  return next;
}

export function statusPollDelay(failures: number, retryAfter: string | null, now = Date.now()) {
  let requested = 0;
  if (retryAfter) {
    requested = /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : Math.max(0, Date.parse(retryAfter) - now);
  }
  return Math.max(Number.isFinite(requested) ? requested : 0, Math.min(30_000, 5000 * 2 ** Math.min(failures, 3)));
}
