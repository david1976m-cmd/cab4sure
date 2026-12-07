import type {
  BookingRequestInput as BookingInput,
  Quote,
  QuoteInput,
  QuoteTripInput as TripInput,
} from '@workspace/api-client-react';

export type AppPlace = { placeId: string; label: string };
export type AppVehicle = 'normal' | 'luxury' | 'van';
export type NativeChannel = 'ios' | 'android';

export type QuoteDraft = {
  origin: AppPlace;
  destination: AppPlace;
  stops: AppPlace[];
  vehicle: AppVehicle;
  pickupDate: string;
  pickupTime: string;
  utcOffset: string;
  passengers: number;
  luggage: { large: number; small: number; hand: number };
  extras: QuoteInput['trip']['extras'];
};

const TIME_ZONE = 'Europe/Amsterdam';
const AMSTERDAM_OFFSETS = ['+01:00', '+02:00'] as const;

function localDateTimeParts(instant: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    time: `${part('hour')}:${part('minute')}`,
  };
}

/**
 * Returns every valid Europe/Amsterdam offset for a local pickup time.
 * A spring DST gap has no result; the repeated autumn hour has two results.
 */
export function getAmsterdamOffsetChoices(date: string, time: string): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    return [];
  }
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute);

  return AMSTERDAM_OFFSETS.filter((offset) => {
    const sign = offset[0] === '+' ? 1 : -1;
    const offsetMinutes = sign * (
      Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6))
    );
    const candidate = new Date(localAsUtc - offsetMinutes * 60_000);
    const actual = localDateTimeParts(candidate);
    return actual.date === date && actual.time === time;
  });
}

function toContractVehicle(vehicle: AppVehicle): TripInput['vehicle'] {
  return vehicle === 'van' ? 'bus' : vehicle;
}

export function toQuoteInput(
  draft: QuoteDraft,
  clientChannel: NativeChannel,
  language: 'nl' | 'en' = 'nl',
): QuoteInput {
  const validOffsets = getAmsterdamOffsetChoices(draft.pickupDate, draft.pickupTime);
  if (!validOffsets.length) {
    throw new Error('Dit lokale ophaalmoment bestaat niet door de zomer-/wintertijdwissel.');
  }
  if (!validOffsets.includes(draft.utcOffset)) {
    throw new Error('Kies de juiste Nederlandse tijdszone-offset voor dit ophaalmoment.');
  }

  return {
    clientChannel,
    language,
    trip: {
      origin: { placeId: draft.origin.placeId },
      stops: draft.stops.map(({ placeId }) => ({ placeId })),
      destination: { placeId: draft.destination.placeId },
      pickupLocalDate: draft.pickupDate,
      pickupLocalTime: draft.pickupTime,
      timeZone: TIME_ZONE,
      utcOffset: draft.utcOffset,
      vehicle: toContractVehicle(draft.vehicle),
      passengers: draft.passengers,
      luggage: { ...draft.luggage },
      extras: [...draft.extras],
    },
  };
}

export function toBookingInput(input: {
  clientChannel: NativeChannel;
  tripRevision: string;
  fullName: string;
  phone: string;
  email: string;
  comments: string;
  privacyNoticeVersion: string;
}): BookingInput {
  return {
    clientChannel: input.clientChannel,
    tripRevision: input.tripRevision,
    contact: {
      fullName: input.fullName.trim(),
      phone: input.phone.trim(),
      email: input.email.trim(),
    },
    comments: input.comments.trim(),
    privacy: {
      noticeVersion: input.privacyNoticeVersion,
      acknowledged: true,
      optionalConsents: [],
    },
  };
}

export function quoteDisplayValues(quote: Quote) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(quote.trip.pickupAt));
  const part = (name: string) => parts.find(item => item.type === name)!.value;
  return {
    amountEur: quote.amountCents / 100,
    distanceKm: quote.distanceMeters / 1000,
    durationMinutes: quote.durationSeconds / 60,
    pickupDate: `${part('year')}-${part('month')}-${part('day')}`,
    pickupTime: `${part('hour')}:${part('minute')}`,
    origin: quote.trip.origin,
    stops: quote.trip.stops,
    destination: quote.trip.destination,
    vehicle: quote.trip.vehicle,
    passengers: quote.trip.passengers,
    luggage: quote.trip.luggage,
    extras: quote.trip.extras,
    expiresAt: quote.expiresAt,
  };
}

/** Presentation only: currency/unit conversion, never a local fare formula. */
export function toQuoteView(quote: Quote) {
  const display = quoteDisplayValues(quote);
  return {
    raw: quote,
    token: quote.quoteToken,
    expiresAt: quote.expiresAt,
    total: display.amountEur,
    distanceKm: display.distanceKm,
    durationMinutes: display.durationMinutes,
    trip: { ...quote.trip, pickupDate: display.pickupDate, pickupTime: display.pickupTime },
  };
}
export type QuoteView = ReturnType<typeof toQuoteView>;

export function isQuoteExpired(quote: Quote, now = Date.now()): boolean {
  return now >= Date.parse(quote.expiresAt);
}
