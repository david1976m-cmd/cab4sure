import * as SecureStore from 'expo-secure-store';
import { BookingSecureStorage } from './secure-storage';

const options = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
} as const;

export const bookingSecureStorage = new BookingSecureStorage({
  isAvailableAsync: SecureStore.isAvailableAsync,
  getItemAsync: SecureStore.getItemAsync,
  setItemAsync: (key, value) => SecureStore.setItemAsync(key, value, options),
  deleteItemAsync: SecureStore.deleteItemAsync,
});
