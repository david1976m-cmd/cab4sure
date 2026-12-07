import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';
import { idempotencyKeyFromBytes } from './crypto-utils';

export { idempotencyKeyFromBytes } from './crypto-utils';

export async function createSecureIdempotencyKey(): Promise<string> {
  if (Platform.OS === 'web') {
    throw new Error('Aanvragen zijn alleen beschikbaar in de native app.');
  }
  return idempotencyKeyFromBytes(await Crypto.getRandomBytesAsync(16));
}
