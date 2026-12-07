import {
  CreateQuoteResponse, SubmitBookingRequestBody, GetBookingRequestResponse,
  SubmitBookingRequestResponse, GetBookingConfigResponse, SearchPlacesResponse,
  RecoverBookingAttemptResponse,
} from '@workspace/api-zod';
import type {
  Quote, BookingRequestInput, BookingStatus, BookingAccepted, BookingConfig,
  PlaceSearchResult, BookingRecovery,
} from '@workspace/api-client-react';

// Generated validators coerce ISO instants to Dates. Validate without changing
// the wire shape, so SecureStore and the generated client keep ISO strings.
function wireSchema<T>(validator: { parse(value: unknown): unknown }, nullableExpiresAt = false) {
  return { parse(value: unknown): T {
    validateWireDates(value, nullableExpiresAt);
    validator.parse(value);
    return value as T;
  } };
}

const instantFields = new Set(['issuedAt', 'expiresAt', 'pickupAt', 'acceptedAt', 'updatedAt', 'deleteAfter', 'statusTokenExpiresAt']);
function validateWireDates(value: unknown, nullableExpiresAt: boolean): void {
  if (!value || typeof value !== 'object') return;
  for (const [key, field] of Object.entries(value)) {
    if (instantFields.has(key) && !(nullableExpiresAt && key === 'expiresAt' && field === null)) {
      if (typeof field !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(field) || !Number.isFinite(Date.parse(field))) {
        throw new Error('Ongeldig tijdstip in het serverantwoord.');
      }
    } else if (field && typeof field === 'object') validateWireDates(field, nullableExpiresAt);
  }
}

export const schemas = {
  Quote: wireSchema<Quote>(CreateQuoteResponse),
  BookingInput: wireSchema<BookingRequestInput>(SubmitBookingRequestBody),
  BookingStatus: wireSchema<BookingStatus>(GetBookingRequestResponse),
  Accepted: wireSchema<BookingAccepted>(SubmitBookingRequestResponse),
  Config: wireSchema<BookingConfig>(GetBookingConfigResponse),
  Places: wireSchema<PlaceSearchResult>(SearchPlacesResponse),
  Recovery: wireSchema<BookingRecovery>(RecoverBookingAttemptResponse, true),
};
