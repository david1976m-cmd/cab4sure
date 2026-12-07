import * as Haptics from 'expo-haptics';
import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';

export const TZ = 'Europe/Amsterdam';

export function amsterdamNow(): { date: string; time: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const hh = g('hour') === '24' ? '00' : g('hour');
  return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${hh}:${g('minute')}`, minutes: Number(hh) * 60 + Number(g('minute')) };
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

export function defaultPickup(): { date: string; time: string } {
  const now = amsterdamNow();
  let mins = Math.ceil((now.minutes + 30) / 15) * 15;
  let date = now.date;
  if (mins >= 24 * 60) { mins -= 24 * 60; date = addDays(date, 1); }
  return { date, time: toTime(mins) };
}

export const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const fromTime = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

export function pickupError(date: string, time: string): string | null {
  const now = amsterdamNow();
  if (date < now.date || (date === now.date && fromTime(time) < now.minutes + 5)) {
    return 'Kies een ophaalmoment in de toekomst (Nederlandse tijd).';
  }
  return null;
}

const DAYS = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
export function dayParts(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return { dow: DAYS[dt.getUTCDay()], day: d, month: MONTHS[m - 1] };
}
export function formatDateLong(date: string) {
  const p = dayParts(date);
  return `${p.dow} ${p.day} ${p.month}`;
}

export const euro = (n: number) =>
  new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' }).format(n);
export const km = (n: number) => `${n.toLocaleString('nl-NL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
export const minutes = (n: number) => `${Math.round(n)} min`;

export function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const data = (err as { data?: unknown }).data;
    if (data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string') {
      return (data as { message: string }).message;
    }
    const status = (err as { status?: number }).status;
    if (status === 429) return 'Te veel aanvragen. Wacht tot de aangegeven wachttijd is verstreken.';
    if (err instanceof Error && status === undefined) return err.message;
    if (status === undefined) return 'Geen verbinding met de server. Controleer uw internet en probeer opnieuw.';
  }
  return fallback;
}

export function newKey(): string {
  return Crypto.randomUUID();
}

export const haptic = {
  tap: () => { if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => {}); },
  press: () => { if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}); },
  success: () => { if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); },
  error: () => { if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {}); },
};

