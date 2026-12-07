import { recoverBookingAttempt, submitBookingRequest } from '@workspace/api-client-react';
import { BookingFlow } from './flow';
import { bookingRequest } from './runtime';
import { bookingSecureStorage } from './native-secure-storage';

const options = (attempt: { quote: { quoteToken: string }; idempotencyKey: string }) => ({
  ...bookingRequest,
  headers: {
    Authorization: `Quote ${attempt.quote.quoteToken}`,
    'Idempotency-Key': attempt.idempotencyKey,
  },
});
export const bookingFlow = new BookingFlow(bookingSecureStorage, {
  submit: attempt => submitBookingRequest(attempt.request, options(attempt)),
  recover: attempt => recoverBookingAttempt(options(attempt)),
});
