import React, { useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useGetBookingRequest, type BookingStatus } from '@workspace/api-client-react';
import colors from '@/constants/colors';
import { Button, Notice } from '@/components/ui';
import { errorMessage, haptic } from '@/lib/booking';
import { bookingEnabled, bookingRequest } from '@/lib/booking-v1/runtime';
import { bookingSecureStorage } from '@/lib/booking-v1/native-secure-storage';
import type { BookingStatusCapability } from '@/lib/booking-v1/secure-storage';
import { mergeMonotonicStatus, statusPollDelay } from '@/lib/booking-v1/status';

const c = colors.light;

const COPY = {
  processing: { icon: 'loader', title: 'Aanvraag wordt verwerkt', note: 'Status wordt automatisch bijgewerkt.' },
  received: { icon: 'inbox', title: 'Aanvraag ontvangen', note: 'Dit is een aanvraag, nog geen bevestigde rit met chauffeur.' },
  needs_review: { icon: 'alert-triangle', title: 'Aanvraag vraagt aandacht', note: 'Er is nog geen rit bevestigd. Bewaar uw referentie.' },
  rejected: { icon: 'x-circle', title: 'Aanvraag niet verwerkt', note: 'Er is geen rit vastgelegd.' },
} as const;
const EMAIL_COPY = {
  not_sent: 'Nog niet aangeboden',
  sending: 'Wordt aangeboden',
  accepted: 'Door Bird aangenomen voor verzending',
  rejected: 'Verzending afgewezen',
  unknown: 'Verzenduitkomst onbekend',
} as const;
const ASSIGNMENT_COPY = {
  sending: 'Nog in verwerking',
  created: 'Opdracht aangemaakt bij MatchMyDriver',
  unknown: 'Uitkomst onbekend, controle nodig',
  rejected: 'Opdracht afgewezen',
  not_created: 'Geen aangemaakte opdracht bekend',
} as const;

export default function ReceiptScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const webTop = Platform.OS === 'web' ? 67 : 0;
  const webBottom = Platform.OS === 'web' ? 34 : 0;
  const [capability, setCapability] = useState<BookingStatusCapability | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const latest = useRef<BookingStatus | null>(null);
  useEffect(() => {
    let mounted = true;
    if (!bookingEnabled) return;
    (async () => {
      try {
        const stored = await bookingSecureStorage.loadStatusCapability(id ?? '');
        const snapshot = stored ? await bookingSecureStorage.loadLatestStatus(stored.bookingId) : null;
        if (mounted) { latest.current = snapshot; setCapability(stored); }
      } catch {
        if (mounted) setStorageError('De beveiligde aanvraaggegevens konden niet worden gelezen.');
      }
    })();
    return () => { mounted = false; };
  }, [id]);
  const q = useGetBookingRequest(id ?? '', {
    request: { ...bookingRequest, headers: capability ? { Authorization: `Booking ${capability.statusToken}` } : {} },
    query: {
      enabled: bookingEnabled && !!capability,
      queryKey: ['booking-status', id],
      retry: false,
      gcTime: 0,
      select: next => {
        latest.current = mergeMonotonicStatus(latest.current, next);
        return latest.current;
      },
      refetchInterval: query => statusPollDelay(
        query.state.data?.status === 'processing' ? query.state.errorUpdateCount : 3,
        (query.state.error as { headers?: Headers } | null)?.headers?.get('Retry-After') ?? null,
      ),
      refetchIntervalInBackground: false,
    },
  });
  useEffect(() => {
    if (q.data && capability) {
      bookingSecureStorage.saveLatestStatus(q.data, capability.deleteAfter)
        .catch(() => setStorageError('De laatste status kon niet veilig worden opgeslagen.'));
    }
  }, [q.data, capability]);
  const status = q.data?.status;
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (status && status !== last.current) {
      if (last.current === 'processing' || last.current === undefined) {
        if (status === 'rejected' || status === 'needs_review') haptic.error(); else if (status === 'received') haptic.success();
      }
      last.current = status;
    }
  }, [status]);

  const copy = status ? COPY[status] : null;
  const tone = status === 'rejected' ? c.destructive : status === 'needs_review' ? c.warnForeground : status === 'received' ? c.success : c.mutedForeground;

  const newTrip = async () => {
    router.replace('/');
  };

  return (
    <View style={[s.root, { paddingTop: insets.top + webTop }]}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + webBottom + 24, gap: 14 }}>
        {!bookingEnabled ? (
          <Notice tone="warn" title="Boeken staat nog uit" text="Status ophalen wordt pas aangezet na aansluiting op de staging-API en verificatie op echte toestellen." />
        ) : storageError ? (
          <Notice tone="error" text={storageError} />
        ) : !id ? (
          <Notice tone="error" text="Deze aanvraag kan niet worden geopend." />
        ) : !capability ? (
          <Notice text="Voor deze aanvraag is geen geldige beveiligde statusbevoegdheid op dit toestel gevonden." />
        ) : q.isLoading ? (
          <View style={s.card} testID="receipt-loading">
            <View style={[s.skel, { width: 56, height: 56, borderRadius: 28 }]} />
            <View style={[s.skel, { width: '70%', height: 22 }]} />
            <View style={[s.skel, { width: '90%', height: 14 }]} />
          </View>
        ) : q.isError ? (
          <Notice tone="error" title="Status ophalen mislukt" text={errorMessage(q.error, 'Probeer het opnieuw.')} action={{ label: 'Opnieuw proberen', onPress: () => q.refetch() }} />
        ) : copy && q.data ? (
          <View style={s.card} testID={`receipt-${status}`}>
            <View style={[s.icon, { borderColor: tone }]}>
              <Feather name={copy.icon} size={26} color={tone} />
            </View>
            <Text style={s.h1}>{copy.title}</Text>
            <Text style={s.msg}>{copy.note}</Text>
            <View style={s.ref} testID="provider-statuses">
              <Text style={s.refK}>Ritopdracht</Text>
              <Text style={s.p}>{ASSIGNMENT_COPY[q.data.assignmentStatus] ?? 'Status onbekend'}</Text>
              <Text style={s.refK}>Aanvraagmail aan Cab4Sure</Text>
              <Text style={s.p}>{EMAIL_COPY[q.data.internalEmailStatus] ?? 'Status onbekend'}</Text>
              <Text style={s.refK}>Ontvangstmail aan u</Text>
              <Text style={s.p}>{EMAIL_COPY[q.data.customerEmailStatus] ?? 'Status onbekend'}</Text>
              <Text style={s.small}>Bezorging, inboxplaatsing en lezen van e-mail worden niet bijgehouden. Een aangemaakte opdracht betekent nog niet dat een chauffeur heeft geaccepteerd; die status wordt niet automatisch opgehaald.</Text>
            </View>
            <View style={s.ref}>
              <Text style={s.refK}>Referentie</Text>
              <Text style={s.refV} selectable>{q.data.bookingId}</Text>
            </View>
          </View>
        ) : null}
        <Button testID="new-trip" variant="ghost" label="Nieuwe prijs berekenen" icon="arrow-left" onPress={newTrip} />
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: c.neutralBg },
  card: { backgroundColor: c.neutralCard, borderRadius: 20, borderWidth: 1, borderColor: c.neutralBorder, padding: 22, gap: 12, alignItems: 'flex-start' },
  icon: { width: 56, height: 56, borderRadius: 28, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  h1: { fontFamily: 'Inter_700Bold', fontSize: 24, color: c.text, letterSpacing: -0.5 },
  p: { fontFamily: 'Inter_400Regular', fontSize: 15, color: c.text, lineHeight: 22 },
  msg: { fontFamily: 'Inter_500Medium', fontSize: 14, color: c.mutedForeground, lineHeight: 20 },
  ref: { alignSelf: 'stretch', borderTopWidth: 1, borderTopColor: c.neutralBorder, paddingTop: 12, marginTop: 4 },
  refK: { fontFamily: 'Inter_500Medium', fontSize: 12, color: c.mutedForeground },
  refV: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: c.text, marginTop: 2 },
  small: { fontFamily: 'Inter_400Regular', fontSize: 12, color: c.mutedForeground },
  skel: { backgroundColor: c.neutralChip, borderRadius: 6 },
});
