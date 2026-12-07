import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { setBaseUrl } from '@workspace/api-client-react';
import { createBookingRequestPolicy, resolveStagingBookingBaseUrl } from './configuration';
import { createAndroidPlayIntegrityProofProvider } from './play-integrity';
import { createIosAppAttestProofProvider } from './app-attest';
import { schemas } from './validation';

const playIntegrityProof = createAndroidPlayIntegrityProofProvider({
  baseUrl: process.env.EXPO_PUBLIC_BOOKING_API_BASE_URL,
  environment: process.env.EXPO_PUBLIC_BOOKING_API_ENV,
  platform: Platform.OS,
  cloudProjectNumber: Constants.expoConfig?.extra?.playIntegrityCloudProjectNumber,
});
const iosAppAttestProof = createIosAppAttestProofProvider({
  baseUrl: process.env.EXPO_PUBLIC_BOOKING_API_BASE_URL,
  environment: process.env.EXPO_PUBLIC_BOOKING_API_ENV,
  platform: Platform.OS,
});
const configuration = {
  baseUrl: process.env.EXPO_PUBLIC_BOOKING_API_BASE_URL,
  environment: process.env.EXPO_PUBLIC_BOOKING_API_ENV,
  platform: Platform.OS,
  proof: playIntegrityProof ?? iosAppAttestProof,
};
let configurationProblem: string | null = null;
try {
  setBaseUrl(new URL(resolveStagingBookingBaseUrl(configuration.baseUrl, configuration.environment)).origin);
} catch (error) {
  configurationProblem = error instanceof Error ? error.message : 'Stagingconfiguratie ontbreekt.';
}
export const bookingBlockers = [
  ...(configurationProblem ? [configurationProblem] : []),
  'Apple App Attest en Google Play Integrity zijn nog niet op echte toestellen geverifieerd.',
  ...(Platform.OS === 'web' ? ['Deze browserpreview kan geen native toestelverificatie uitvoeren.'] : []),
];
// No runtime switch exists to turn a UI flag into proof or enable legacy APIs.
export const bookingEnabled = false;
export const canReadBookingConfig = !configurationProblem && (Platform.OS === 'ios' || Platform.OS === 'android');
export const clientChannel = Platform.OS === 'android' ? 'android' : 'ios';

export const bookingRequest = {
  cache: 'no-store' as const,
  redirect: 'error' as const,
  credentials: 'omit' as const,
  ...createBookingRequestPolicy(configuration),
  validateResponse(value: unknown, url: string) {
    const path = new URL(url).pathname.replace('/api/booking/v1', '');
    if (path === '/config') return schemas.Config.parse(value);
    if (path === '/places/search') return schemas.Places.parse(value);
    if (path === '/quotes') return schemas.Quote.parse(value);
    if (path === '/requests') return schemas.Accepted.parse(value);
    if (path === '/attempts/recover') return schemas.Recovery.parse(value);
    if (/^\/requests\//.test(path)) return schemas.BookingStatus.parse(value);
    throw new Error('Onbekend API-antwoord.');
  },
};
