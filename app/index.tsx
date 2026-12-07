import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Image } from 'expo-image';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  useCreateQuote, useGetBookingConfig,
  type ExtraItem as BookingInputExtrasItem, type Place, type QuoteTripInputVehicle as TripInputVehicle,
} from '@workspace/api-client-react';
import { bookingBlockers, bookingEnabled, bookingRequest, canReadBookingConfig, clientChannel } from '@/lib/booking-v1/runtime';
import { getAmsterdamOffsetChoices, toBookingInput, toQuoteInput, toQuoteView, type QuoteView as Quote } from '@/lib/booking-v1/mapping';
import { createSecureIdempotencyKey } from '@/lib/booking-v1/crypto';
import { bookingFlow } from '@/lib/booking-v1/native-flow';
import { bookingSecureStorage } from '@/lib/booking-v1/native-secure-storage';
import colors from '@/constants/colors';
import { KeyboardAwareScrollViewCompat, type ScrollHandle } from '@/components/KeyboardAwareScrollViewCompat';
import { PlaceField } from '@/components/PlaceField';
import { Button, Label, Notice, PressScale } from '@/components/ui';
import {
  addDays, amsterdamNow, dayParts, defaultPickup, errorMessage, euro, formatDateLong, fromTime, haptic,
  km, minutes, newKey, pickupError, toTime,
} from '@/lib/booking';

const c = colors.light;
type Stage = 'calc' | 'form' | 'review';

const VEHICLES: { id: TripInputVehicle; name: string; sub: string; max: number; icon: keyof typeof MaterialCommunityIcons.glyphMap }[] = [
  { id: 'normal', name: 'Normale taxi', sub: 'max. 4 personen', max: 4, icon: 'car-side' },
  { id: 'luxury', name: 'Luxe taxi', sub: 'max. 4 personen', max: 4, icon: 'crown-outline' },
  { id: 'bus', name: 'Bus-taxi', sub: 'max. 8 personen', max: 8, icon: 'van-passenger' },
];
const EXTRAS: { id: BookingInputExtrasItem; label: string }[] = [
  { id: 'kinderwagen', label: 'Kinderwagen' }, { id: 'rollator', label: 'Rollator' }, { id: 'skitas', label: 'Skitas' },
  { id: 'golftas', label: 'Golftas' }, { id: 'huisdier', label: 'Huisdier' }, { id: 'fiets', label: 'Fiets' }, { id: 'rolstoel', label: 'Rolstoel' },
];
const LUGGAGE = [
  { id: 'large' as const, label: 'Grote koffers' }, { id: 'small' as const, label: 'Kleine koffers' }, { id: 'hand' as const, label: 'Handbagage' },
];

export default function CalculatorScreen() {
  const insets = useSafeAreaInsets();
  const webTop = Platform.OS === 'web' ? 67 : 0;
  const webBottom = Platform.OS === 'web' ? 34 : 0;

  const config = useGetBookingConfig({
    query: { enabled: canReadBookingConfig, retry: false },
    request: bookingRequest,
  });
  const placesReady = config.data?.placesSearchAvailable === true;
  const mapsReady = bookingEnabled && config.data?.quotationAvailable === true;

  // trip
  const init = useMemo(() => defaultPickup(), []);
  const [origin, setOrigin] = useState<Place | null>(null);
  const [destination, setDestination] = useState<Place | null>(null);
  const [stops, setStops] = useState<{ key: string; place: Place | null }[]>([]);
  const [vehicle, setVehicle] = useState<TripInputVehicle>('normal');
  const [date, setDate] = useState(init.date);
  const [time, setTime] = useState(init.time);
  const [utcOffset, setUtcOffset] = useState('');
  const offsets = getAmsterdamOffsetChoices(date, time);
  const [calcError, setCalcError] = useState<string | null>(null);

  const [quote, setQuote] = useState<Quote | null>(null);
  const [stage, setStage] = useState<Stage>('calc');
  const [, setTick] = useState(0);
  const createQuote = useCreateQuote({ request: bookingRequest, mutation: { retry: false } });

  // request form
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [passengers, setPassengers] = useState(1);
  const [luggage, setLuggage] = useState({ large: 0, small: 0, hand: 0 });
  const [extras, setExtras] = useState<BookingInputExtrasItem[]>([]);
  const [comments, setComments] = useState('');
  const [consent, setConsent] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const submitting = useRef(false);
  const [submitPending, setSubmitPending] = useState(false);
  const [existingId, setExistingId] = useState<string | null>(null);
  const [showBlockers, setShowBlockers] = useState(false);

  const scrollRef = useRef<ScrollHandle>(null);
  const scrollTarget = useRef<string | null>(null);
  const scrollIfTarget = (name: string) => (e: { nativeEvent: { layout: { y: number } } }) => {
    if (scrollTarget.current === name) {
      scrollTarget.current = null;
      const y = Math.max(0, e.nativeEvent.layout.y - 12);
      setTimeout(() => scrollRef.current?.scrollTo({ y, animated: true }), 60);
    }
  };
  const inputVersion = useRef(0);
  const [recovery, setRecovery] = useState<'checking' | 'error' | 'idle'>('checking');
  const [recoveryNote, setRecoveryNote] = useState<string | null>(null);
  const [canRetryAttempt, setCanRetryAttempt] = useState(false);
  const blocked = recovery !== 'idle' || !bookingEnabled;

  const runRecovery = async (retry = false) => {
    if (!bookingEnabled) { setRecovery('idle'); return; }
    setRecovery('checking');
    try {
      if (retry) {
        const accepted = await bookingFlow.retry();
        router.replace({ pathname: '/aanvraag/[id]', params: { id: accepted.status.bookingId } });
        return;
      }
      const res = await bookingFlow.recover();
      if (res.kind === 'found') {
        haptic.success();
        router.replace({ pathname: '/aanvraag/[id]', params: { id: res.accepted.status.bookingId } });
        return;
      }
      if (res.kind === 'unresolved') {
        setCanRetryAttempt(res.retryable);
        setRecoveryNote(res.retryable
          ? 'Er is nog geen aanvraag gevonden. U kunt alleen exact dezelfde opgeslagen aanvraag hervatten.'
          : 'De uitkomst van uw eerdere aanvraag is niet definitief opgelost. Neem contact op met Cab4Sure voordat u opnieuw boekt.');
        setRecovery('error');
        return;
      }
      setCanRetryAttempt(false);
      setRecovery('idle');
    } catch (e) {
      haptic.error();
      setRecoveryNote(errorMessage(e, 'Controleren van uw vorige aanvraag is niet gelukt.'));
      setRecovery('error');
    }
  };

  useEffect(() => {
    if (bookingEnabled) {
      bookingSecureStorage.loadLastStatusCapability()
        .then(capability => setExistingId(capability?.bookingId ?? null))
        .catch(() => { setRecovery('error'); setRecoveryNote('Beveiligde opslag kon niet worden gelezen. Er wordt niets verstuurd.'); });
    }
    runRecovery();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 15000); return () => clearInterval(t); }, []);

  const invalidate = () => {
    inputVersion.current += 1;
    if (quote) haptic.tap();
    setQuote(null); setStage('calc'); setCalcError(null); setSubmitError(null);
  };
  const tripSet = <T,>(fn: (v: T) => void) => (v: T) => { fn(v); invalidate(); };

  const quoteExpired = quote ? new Date(quote.expiresAt).getTime() <= Date.now() : false;
  const minsLeft = quote ? Math.max(0, Math.ceil((new Date(quote.expiresAt).getTime() - Date.now()) / 60000)) : 0;
  const vMax = VEHICLES.find((v) => v.id === vehicle)!.max;

  const onCalculate = () => {
    setCalcError(null);
    if (blocked) { haptic.error(); setCalcError('Even geduld: we controleren eerst uw vorige aanvraag.'); return; }
    if (!origin || !destination) { haptic.error(); setCalcError('Kies een ophaaladres en bestemming uit de suggesties.'); return; }
    if (stops.some((s) => !s.place)) { haptic.error(); setCalcError('Kies een adres voor elke tussenstop of verwijder deze.'); return; }
    const pe = pickupError(date, time);
    if (pe) { haptic.error(); setCalcError(pe); return; }
    if (!mapsReady) { haptic.error(); setCalcError('Prijsberekening wacht op de staging-API en toestelverificatie.'); return; }
    const selectedOffset = offsets.length === 1 ? offsets[0] : utcOffset;
    if (!offsets.includes(selectedOffset)) { setCalcError('Kies een geldig ophaalmoment en bij een dubbele wintertijd de juiste tijdzone.'); return; }
    if (passengers > vMax) { setCalcError('Kies Bus-taxi voor meer dan vier personen.'); return; }
    const version = inputVersion.current;
    createQuote.mutate(
      { data: toQuoteInput({
        origin, destination, stops: stops.map(s => s.place!),
        vehicle: vehicle === 'bus' ? 'van' : vehicle,
        pickupDate: date, pickupTime: time, utcOffset: selectedOffset,
        passengers, luggage, extras,
      }, clientChannel) },
      {
        onSuccess: (q) => {
          if (version !== inputVersion.current) return;
          haptic.success(); scrollTarget.current = 'quote'; setQuote(toQuoteView(q)); setRecoveryNote(null);
        },
        onError: (e) => {
          if (version !== inputVersion.current) return; haptic.error(); setCalcError(errorMessage(e, 'Prijs berekenen is niet gelukt. Probeer opnieuw.')); },
      },
    );
  };

  const validateForm = (): string | null => {
    if (fullName.trim().length < 2) return 'Vul uw volledige naam in.';
    if (phone.replace(/[^\d+]/g, '').length < 7) return 'Vul een geldig telefoonnummer in.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'Vul een geldig e-mailadres in.';
    if (passengers > vMax) return `Een ${vehicle === 'luxury' ? 'luxe' : 'normale'} taxi heeft plaats voor maximaal 4 personen. Kies zelf Bus-taxi bovenaan en bereken de prijs opnieuw.`;
    if (!config.data?.privacy.url) return 'De privacyverklaring is niet beschikbaar; aanvragen is daarom tijdelijk niet mogelijk.';
    if (!consent) return 'Geef toestemming voor het verwerken van uw gegevens.';
    return null;
  };

  const toReview = () => {
    const e = validateForm();
    setFormError(e);
    if (e) { haptic.error(); return; }
    haptic.press(); scrollTarget.current = 'review'; setStage('review');
  };

  const onSubmit = async () => {
    if (submitting.current || !quote) return;
    if (blocked) { setSubmitError('Even geduld: we controleren eerst uw vorige aanvraag.'); return; }
    if (new Date(quote.expiresAt).getTime() <= Date.now()) { haptic.error(); setSubmitError('Deze prijs is verlopen. Bereken de prijs opnieuw.'); return; }
    const fe = validateForm();
    if (fe) { haptic.error(); setFormError(fe); setStage('form'); return; }
    if (!bookingEnabled || !config.data?.submissionAvailable) {
      setSubmitError('Aanvragen zijn nog geblokkeerd totdat staging en echte toestelverificatie beschikbaar zijn.');
      return;
    }
    submitting.current = true;
    setSubmitPending(true);
    setSubmitError(null);
    try {
      const result = await bookingFlow.submit(quote.raw, toBookingInput({
        clientChannel, tripRevision: quote.raw.tripRevision,
        fullName, phone, email, comments, privacyNoticeVersion: config.data.privacy.version,
      }), await createSecureIdempotencyKey());
      haptic.success();
      router.replace({ pathname: '/aanvraag/[id]', params: { id: result.status.bookingId } });
    } catch (error) {
      haptic.error();
      setCanRetryAttempt(false);
      setRecovery('error');
      setRecoveryNote(errorMessage(error, 'Uitkomst onbekend. Controleer eerst uw vorige aanvraag.'));
    } finally {
      submitting.current = false;
      setSubmitPending(false);
    }
  };

  const blockers = [
    ...bookingBlockers,
    ...(config.data && !config.data.submissionAvailable ? ['De gedeelde boekingsdienst is nog niet gereed.'] : []),
  ];

  return (
    <View style={[s.root, { paddingTop: insets.top + webTop }]}>
      <KeyboardAwareScrollViewCompat
        ref={scrollRef}
        contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + webBottom + 32, gap: 14 }}
        bottomOffset={24}
      >
        <View style={s.top}>
          <View style={s.brand}>
            <Image source={require('@/assets/images/cab4sure-logo.png')} style={s.logo} contentFit="contain" accessibilityLabel="Cab4Sure logo" />
            <Text style={s.brandTitle} numberOfLines={1}>Prijscalculator</Text>
          </View>
          {existingId ? <Button testID="open-existing" label="Mijn aanvraag" variant="ghost"
            onPress={() => router.push({ pathname: '/aanvraag/[id]', params: { id: existingId } })} /> : null}
        </View>

        {!bookingEnabled ? (
          <Notice tone="warn" testID="booking-safety-block" title="Veilige voorbereiding, boeken staat nog uit"
            text="Uw rit wordt straks door dezelfde server als de website berekend. Er worden nu geen prijsaanvragen, boekingen of berichten verstuurd." />
        ) : null}
        {recovery === 'checking' ? (
          <Notice testID="recovery-checking" text="We controleren of uw vorige aanvraag is aangekomen. Nieuwe aanvragen zijn even geblokkeerd." />
        ) : null}
        {recovery === 'error' ? (
          <Notice tone="error" testID="recovery-error" title="Vorige aanvraag niet gecontroleerd"
            text={`${recoveryNote ?? ''} Om dubbele aanvragen te voorkomen kunt u pas verder als dit gelukt is.`}
            action={{ label: canRetryAttempt ? 'Zelfde aanvraag hervatten' : 'Opnieuw controleren',
              onPress: () => { setRecoveryNote(null); runRecovery(canRetryAttempt); } }} />
        ) : null}
        {recovery === 'idle' && recoveryNote ? <Notice tone="warn" testID="recovery-note" text={recoveryNote} /> : null}

        <View style={s.card}>
          <View style={s.introRow}>
            <Text style={s.lede}>Weet wat uw rit kost voordat u een aanvraag doet.</Text>
            <View style={s.tag}><Text style={s.tagText}>Vooraf duidelijk</Text></View>
          </View>

          <View style={{ gap: 14, marginTop: 18 }}>
            <View>
              <Label icon="map-pin">Ophaaladres</Label>
              <PlaceField testID="origin-input" accessibilityLabel="Ophaaladres" value={origin} onChange={tripSet(setOrigin)} placeholder="Straat, huisnummer of plaats" mapsReady={placesReady} />
            </View>

            {stops.map((st, i) => (
              <View key={st.key}>
                <Label icon="more-vertical">{`Tussenstop ${i + 1}`}</Label>
                <PlaceField testID={`stop-input-${i}`} accessibilityLabel={`Tussenstop ${i + 1}`} value={st.place} mapsReady={placesReady} placeholder="Adres tussenstop"
                  onChange={(p) => { setStops((arr) => arr.map((x) => x.key === st.key ? { ...x, place: p } : x)); invalidate(); }}
                  onRemove={() => { setStops((arr) => arr.filter((x) => x.key !== st.key)); invalidate(); }} />
              </View>
            ))}
            {stops.length < 3 ? (
              <PressScale testID="add-stop" accessibilityLabel="Tussenstop toevoegen" style={s.addStop}
                onPress={() => { setStops((a) => [...a, { key: newKey(), place: null }]); invalidate(); }}>
                <Feather name="plus" size={16} color={c.mutedForeground} />
                <Text style={s.addStopText}>Tussenstop toevoegen</Text>
              </PressScale>
            ) : null}

            <View>
              <Label icon="navigation">Bestemming</Label>
              <PlaceField testID="destination-input" accessibilityLabel="Bestemming" value={destination} onChange={tripSet(setDestination)} placeholder="Waar wilt u naartoe?" mapsReady={placesReady} />
            </View>

            <View>
              <Label icon="truck">Voertuigtype</Label>
              <View style={s.vehicles} accessibilityRole="radiogroup">
                {VEHICLES.map((v) => {
                  const on = v.id === vehicle;
                  return (
                    <PressScale key={v.id} testID={`vehicle-${v.id}`} accessibilityRole="radio" accessibilityLabel={`${v.name}, ${v.sub}`}
                      accessibilityState={{ selected: on }} onPress={() => { if (!on) { setVehicle(v.id); invalidate(); } }}
                      style={[s.vehicle, on && s.vehicleOn]}>
                      <MaterialCommunityIcons name={v.icon} size={26} color={on ? c.primary : c.text} />
                      <Text style={s.vName} numberOfLines={1}>{v.name}</Text>
                      <Text style={[s.vSub, on && { color: c.primary }]}>{v.sub}</Text>
                    </PressScale>
                  );
                })}
              </View>
            </View>

            <DateTimePicker date={date} time={time} onDate={tripSet(setDate)} onTime={tripSet(setTime)} />
            {offsets.length === 0 ? <Notice tone="warn" text="Dit tijdstip bestaat niet door de overgang naar zomertijd. Kies een ander tijdstip." /> : null}
            {offsets.length > 1 ? <View style={{ gap: 8 }}>
              <Text style={s.small}>Dit tijdstip komt twee keer voor. Kies de Nederlandse tijdzone.</Text>
              {offsets.map(offset => <Button key={offset} testID={`offset-${offset}`} variant={utcOffset === offset ? 'primary' : 'ghost'}
                label={`UTC${offset}`} onPress={() => { setUtcOffset(offset); invalidate(); }} />)}
            </View> : null}
            <View style={s.group}>
              <Counter label="Personen" value={passengers} min={1} max={8} onChange={tripSet(setPassengers)} testID="passengers" />
              {passengers > vMax ? <Notice tone="warn" text="Kies Bus-taxi voor meer dan vier personen." /> : null}
            </View>
            <View style={s.group}>
              <Text style={s.groupTitle}>Bagage</Text>
              {LUGGAGE.map(item => <Counter key={item.id} label={item.label} value={luggage[item.id]} min={0} max={20}
                testID={`luggage-${item.id}`} onChange={value => { setLuggage(old => ({ ...old, [item.id]: value })); invalidate(); }} />)}
            </View>
            <View style={s.chips}>
              {EXTRAS.map(item => <PressScale key={item.id} testID={`extra-${item.id}`} accessibilityLabel={item.label}
                onPress={() => { setExtras(old => old.includes(item.id) ? old.filter(x => x !== item.id) : [...old, item.id]); invalidate(); }}
                style={[s.chip, extras.includes(item.id) && s.chipOn]}>
                <Text style={s.chipText}>{item.label}</Text>
              </PressScale>)}
            </View>

            {calcError ? <Notice tone="error" text={calcError} testID="calc-error" /> : null}

            {!quote ? (
              <Button testID="calculate" label="Bereken prijs" icon="hash" loading={createQuote.isPending || recovery === 'checking'} disabled={blocked} onPress={onCalculate} />
            ) : null}
          </View>
        </View>

        {quote ? (
          <View onLayout={scrollIfTarget('quote')}>
          <QuoteCard quote={quote} expired={quoteExpired} minsLeft={minsLeft} onRecalc={onCalculate} recalculating={createQuote.isPending || blocked} />
          </View>
        ) : null}

        {quote && !quoteExpired && stage === 'calc' ? (
          <Button testID="start-request" label="Aanvraag indienen" icon="arrow-right" disabled={blocked} onPress={() => { scrollTarget.current = 'form'; setStage('form'); }} />
        ) : null}

        {quote && stage === 'form' ? (
          <View style={s.sheet} onLayout={scrollIfTarget('form')}>
            <Text style={s.h2}>Uw gegevens</Text>
            <Text style={s.sub}>Nodig zodat de centrale uw aanvraag kan beoordelen en u kan bereiken.</Text>
            <Field icon="user" testID="name-input" label="Volledige naam" value={fullName} onChange={setFullName} autoComplete="name" />
            <Field icon="phone" testID="phone-input" label="Telefoonnummer" value={phone} onChange={setPhone} keyboard="phone-pad" autoComplete="tel" />
            <Field icon="mail" testID="email-input" label="E-mailadres" value={email} onChange={setEmail} keyboard="email-address" autoComplete="email" />

            <TextInput testID="comments-input" accessibilityLabel="Opmerkingen" value={comments} onChangeText={setComments} multiline maxLength={2000}
              placeholder="Opmerkingen (optioneel)" placeholderTextColor={c.mutedForeground} style={[s.input, { minHeight: 90, textAlignVertical: 'top' }]} />

            {config.data?.privacy.url ? (
              <Pressable testID="consent" accessibilityRole="checkbox" accessibilityState={{ checked: consent }} style={s.consent}
                onPress={() => { haptic.tap(); setConsent((v) => !v); }}>
                <View style={[s.box, consent && s.boxOn]}>{consent ? <Feather name="check" size={14} color={c.primaryForeground} /> : null}</View>
                <Text style={s.consentText}>
                  Ik ga akkoord met het verwerken van mijn gegevens voor deze aanvraag volgens de{' '}
                  <Text style={s.link} onPress={() => Linking.openURL(config.data!.privacy.url)}>privacyverklaring</Text>.
                </Text>
              </Pressable>
            ) : (
              <Notice tone="warn" text="De privacyverklaring is nog niet ingesteld. Aanvragen versturen is daarom tijdelijk niet mogelijk." />
            )}

            {formError ? <Notice tone="error" text={formError} testID="form-error" /> : null}
            <View style={s.row}>
              <View style={{ flex: 1 }}><Button testID="to-review" label="Controleren" icon="eye" onPress={toReview} /></View>
              <Button testID="cancel-form" variant="ghost" label="Annuleren" onPress={() => { setStage('calc'); setFormError(null); }} />
            </View>
          </View>
        ) : null}

        {quote && stage === 'review' ? (
          <View style={s.sheet} testID="review" onLayout={scrollIfTarget('review')}>
            <Text style={s.h2}>Controleer uw aanvraag</Text>
            <Text style={s.sub}>Na versturen beoordeelt de centrale uw aanvraag. Dit is nog geen bevestigde rit.</Text>
            <Review k="Ophalen" v={`${formatDateLong(quote.trip.pickupDate)}, ${quote.trip.pickupTime}`} />
            <Review k="Van" v={quote.trip.origin.label} />
            {quote.trip.stops.map((p, i) => <Review key={p.placeId + i} k={`Stop ${i + 1}`} v={p.label} />)}
            <Review k="Naar" v={quote.trip.destination.label} />
            <Review k="Voertuig" v={VEHICLES.find((v) => v.id === quote.trip.vehicle)!.name} />
            <Review k="Personen" v={String(passengers)} />
            <Review k="Bagage" v={`${luggage.large} groot, ${luggage.small} klein, ${luggage.hand} hand`} />
            {extras.length ? <Review k="Extra" v={extras.map((x) => EXTRAS.find((e) => e.id === x)!.label).join(', ')} /> : null}
            <Review k="Naam" v={fullName.trim()} />
            <Review k="Telefoon" v={phone.trim()} />
            <Review k="E-mail" v={email.trim()} />
            {comments.trim() ? <Review k="Opmerking" v={comments.trim()} /> : null}
            <View style={s.reviewTotal}>
              <Text style={s.reviewTotalK}>Indicatieve prijs</Text>
              <Text style={s.reviewTotalV}>{euro(quote.total)}</Text>
            </View>
            {quoteExpired ? <Notice tone="error" text="Deze prijs is verlopen. Bereken de prijs opnieuw voordat u verstuurt." /> : null}
            {submitError ? <Notice tone="error" text={submitError} testID="submit-error" /> : null}
            <View style={s.row}>
              <View style={{ flex: 1 }}>
                <Button testID="submit" label="Verstuur aanvraag" icon="send" loading={submitPending} disabled={quoteExpired || blocked} onPress={onSubmit} />
              </View>
              <Button testID="edit-form" variant="ghost" label="Wijzigen" disabled={submitPending || blocked} onPress={() => { scrollTarget.current = 'form'; setStage('form'); }} />
            </View>
          </View>
        ) : null}

        {blockers.length > 0 || config.isError ? (
          <Pressable testID="config-status" accessibilityRole="button" onPress={() => { haptic.tap(); setShowBlockers((v) => !v); }} style={s.status}>
            <View style={s.dot} />
            <Text style={s.statusText}>{config.isError ? 'Serverstatus onbekend' : 'Beperkte beschikbaarheid'}</Text>
            <Feather name={showBlockers ? 'chevron-up' : 'chevron-down'} size={14} color={c.mutedForeground} />
          </Pressable>
        ) : null}
        {showBlockers ? (
          <View style={{ gap: 4 }}>
            {config.isError ? <Notice tone="warn" text="De configuratie kon niet geladen worden."
              action={canReadBookingConfig ? { label: 'Opnieuw proberen', onPress: () => config.refetch() } : undefined} /> : null}
            {blockers.map((b) => <Text key={b} style={s.blocker}>{b}</Text>)}
          </View>
        ) : null}
      </KeyboardAwareScrollViewCompat>
    </View>
  );
}

function QuoteCard({ quote, expired, minsLeft, onRecalc, recalculating }: { quote: Quote; expired: boolean; minsLeft: number; onRecalc: () => void; recalculating: boolean }) {
  const a = useRef(new Animated.Value(0)).current;
  useEffect(() => { a.setValue(0); Animated.spring(a, { toValue: 1, useNativeDriver: true, speed: 14, bounciness: 5 }).start(); }, [quote.token, a]);
  return (
    <Animated.View testID="quote-card" style={[s.card, { padding: 0, overflow: 'hidden', opacity: a, transform: [{ translateY: a.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }] }]}>
      <View style={s.priceBand}>
        <Text style={s.priceLabel}>Uw ritprijs</Text>
        <Text style={s.price} accessibilityLabel={`Totaalprijs ${euro(quote.total)}`}>{euro(quote.total)}</Text>
        <Text style={s.priceSub}>totaal, na aftrek van kortingen</Text>
      </View>
      <View style={{ padding: 16, gap: 12 }}>
        <View testID="quote-trip" style={{ gap: 6 }}>
          <TripLine icon="map-pin" k="Van" v={quote.trip.origin.label} />
          {quote.trip.stops.map((p, i) => <TripLine key={p.placeId + i} icon="more-vertical" k={`Stop ${i + 1}`} v={p.label} />)}
          <TripLine icon="navigation" k="Naar" v={quote.trip.destination.label} />
          <TripLine icon="truck" k="Voertuig" v={VEHICLES.find((v) => v.id === quote.trip.vehicle)?.name ?? quote.trip.vehicle} />
        </View>
        <View style={s.row}>
          <Stat icon="git-commit" v={km(quote.distanceKm)} k="Afstand" />
          <Stat icon="clock" v={minutes(quote.durationMinutes)} k="Reistijd" />
        </View>
        <Text style={s.small}>{`${formatDateLong(quote.trip.pickupDate)} om ${quote.trip.pickupTime} (Nederlandse tijd)`}</Text>
        {expired ? (
          <Notice tone="error" title="Prijs verlopen" text="Een prijs is 15 minuten geldig. Bereken opnieuw voor een actuele prijs."
            action={recalculating ? undefined : { label: 'Opnieuw berekenen', onPress: onRecalc }} />
        ) : (
          <Text style={s.small}>{`Prijs nog ${minsLeft} min geldig. Wijzigt u de rit, dan berekent u opnieuw.`}</Text>
        )}
        <Text style={s.disclaimer}>Dit is een indicatieve serverprijs exclusief eventuele wachttijd. Tarieven en kortingen worden uitsluitend door Cab4Sure berekend.</Text>
      </View>
    </Animated.View>
  );
}

function DateTimePicker({ date, time, onDate, onTime }: { date: string; time: string; onDate: (d: string) => void; onTime: (t: string) => void }) {
  const today = amsterdamNow().date;
  const days = useMemo(() => Array.from({ length: 30 }, (_, i) => addDays(today, i)), [today]);
  const err = pickupError(date, time);
  const step = (d: number) => { const m = (fromTime(time) + d + 1440) % 1440; onTime(toTime(m)); };
  return (
    <View>
      <Label icon="calendar">Vertrekdatum</Label>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }} keyboardShouldPersistTaps="handled">
        {days.map((d, i) => {
          const on = d === date; const p = dayParts(d);
          return (
            <PressScale key={d} testID={`date-${d}`} accessibilityRole="radio" accessibilityLabel={formatDateLong(d)} accessibilityState={{ selected: on }}
              onPress={() => { if (!on) onDate(d); }} style={[s.day, on && s.dayOn]}>
              <Text style={[s.dow, on && { color: c.primaryForeground }]}>{i === 0 ? 'vandaag' : i === 1 ? 'morgen' : p.dow}</Text>
              <Text style={[s.dnum, on && { color: c.primaryForeground }]}>{p.day}</Text>
              <Text style={[s.dow, on && { color: c.primaryForeground }]}>{p.month}</Text>
            </PressScale>
          );
        })}
      </ScrollView>
      <View style={{ height: 14 }} />
      <Label icon="clock">Vertrektijd</Label>
      <View style={s.timeRow}>
        <TimeBtn label="-1 uur" onPress={() => step(-60)} />
        <TimeBtn label="-15" onPress={() => step(-15)} />
        <Text style={s.time} testID="time-value" accessibilityLabel={`Vertrektijd ${time}`} accessibilityLiveRegion="polite">{time}</Text>
        <TimeBtn label="+15" onPress={() => step(15)} />
        <TimeBtn label="+1 uur" onPress={() => step(60)} />
      </View>
      {err ? <Text style={s.fieldErr} accessibilityRole="alert">{err}</Text> : <Text style={s.small}>Tijd in Nederland (Europe/Amsterdam)</Text>}
    </View>
  );
}

function TimeBtn({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <PressScale accessibilityLabel={`Tijd ${label}`} testID={`time-${label}`} onPress={onPress} style={s.timeBtn}>
      <Text style={s.timeBtnText}>{label}</Text>
    </PressScale>
  );
}

function TripLine({ icon, k, v }: { icon: keyof typeof Feather.glyphMap; k: string; v: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
      <Feather name={icon} size={14} color={c.primary} style={{ marginTop: 3 }} />
      <View style={{ flex: 1 }}>
        <Text style={s.tripK}>{k}</Text>
        <Text style={s.tripV}>{v}</Text>
      </View>
    </View>
  );
}

function Stat({ icon, v, k }: { icon: keyof typeof Feather.glyphMap; v: string; k: string }) {
  return (
    <View style={s.stat}>
      <Feather name={icon} size={16} color={c.primary} />
      <Text style={s.statV}>{v}</Text>
      <Text style={s.small}>{k}</Text>
    </View>
  );
}

function Field({ icon, label, value, onChange, keyboard, testID, autoComplete }: {
  icon: keyof typeof Feather.glyphMap; label: string; value: string; onChange: (v: string) => void;
  keyboard?: 'phone-pad' | 'email-address'; testID: string; autoComplete?: 'name' | 'tel' | 'email';
}) {
  return (
    <View style={s.fieldBox}>
      <Feather name={icon} size={16} color={c.mutedForeground} />
      <TextInput testID={testID} accessibilityLabel={label} value={value} onChangeText={onChange} placeholder={`${label} *`}
        placeholderTextColor={c.mutedForeground} keyboardType={keyboard} autoComplete={autoComplete}
        autoCapitalize={keyboard ? 'none' : 'words'} style={s.fieldInput} />
    </View>
  );
}

function Counter({ label, value, min, max, onChange, testID }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void; testID: string }) {
  return (
    <View style={s.counter}>
      <Text style={s.counterLabel}>{label}</Text>
      <PressScale testID={`${testID}-minus`} accessibilityLabel={`${label} minder`} disabled={value <= min} onPress={() => onChange(value - 1)} style={[s.cBtn, value <= min && { opacity: 0.35 }]}>
        <Feather name="minus" size={16} color={c.text} />
      </PressScale>
      <Text style={s.cVal} testID={`${testID}-value`}>{value}</Text>
      <PressScale testID={`${testID}-plus`} accessibilityLabel={`${label} meer`} disabled={value >= max} onPress={() => onChange(value + 1)} style={[s.cBtn, value >= max && { opacity: 0.35 }]}>
        <Feather name="plus" size={16} color={c.text} />
      </PressScale>
    </View>
  );
}

function Review({ k, v }: { k: string; v: string }) {
  return (
    <View style={s.review}>
      <Text style={s.reviewK}>{k}</Text>
      <Text style={s.reviewV}>{v}</Text>
    </View>
  );
}

const n = colors.light;
const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: c.background },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 2 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 },
  logo: { width: 52, height: 52 },
  brandTitle: { flexShrink: 1, fontFamily: 'Outfit_700Bold', fontSize: 22, color: c.text, letterSpacing: -0.5 },
  existing: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, backgroundColor: c.card, borderWidth: 1, borderColor: c.border },
  existingText: { fontFamily: 'Inter_600SemiBold', fontSize: 13, color: c.text },
  card: { backgroundColor: c.card, borderRadius: colors.radius, borderWidth: 1, borderColor: c.border, padding: 18 },
  introRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tag: { backgroundColor: c.yellow, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  tagText: { fontFamily: 'Inter_700Bold', fontSize: 11, color: c.text },
  lede: { flex: 1, fontFamily: 'Inter_400Regular', fontSize: 14, color: c.mutedForeground },
  addStop: { flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderStyle: 'dashed', borderColor: c.border, borderRadius: 12, paddingVertical: 12 },
  addStopText: { fontFamily: 'Inter_500Medium', fontSize: 14, color: c.mutedForeground },
  vehicles: { flexDirection: 'row', gap: 8 },
  vehicle: { flex: 1, alignItems: 'center', gap: 4, paddingVertical: 14, paddingHorizontal: 4, borderRadius: 14, borderWidth: 1.5, borderColor: c.border, backgroundColor: c.card },
  vehicleOn: { borderColor: c.primary, backgroundColor: c.primarySoft },
  vName: { fontFamily: 'Inter_600SemiBold', fontSize: 13, color: c.text },
  vSub: { fontFamily: 'Inter_400Regular', fontSize: 11, color: c.mutedForeground },
  day: { width: 62, alignItems: 'center', paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: c.border, backgroundColor: c.card },
  dayOn: { backgroundColor: c.primary, borderColor: c.primary },
  dow: { fontFamily: 'Inter_500Medium', fontSize: 11, color: c.mutedForeground },
  dnum: { fontFamily: 'Inter_700Bold', fontSize: 20, color: c.text, marginVertical: 1 },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  time: { flex: 1, textAlign: 'center', fontFamily: 'Inter_700Bold', fontSize: 28, color: c.text, fontVariant: ['tabular-nums'] },
  timeBtn: { paddingHorizontal: 10, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.card },
  timeBtnText: { fontFamily: 'Inter_600SemiBold', fontSize: 12, color: c.text },
  fieldErr: { marginTop: 6, fontFamily: 'Inter_500Medium', fontSize: 13, color: c.destructive },
  tripK: { fontFamily: 'Inter_400Regular', fontSize: 12, color: c.mutedForeground },
  tripV: { fontFamily: 'Inter_500Medium', fontSize: 14, color: c.text },
  small: { fontFamily: 'Inter_400Regular', fontSize: 12, color: c.mutedForeground, marginTop: 4 },
  priceBand: { backgroundColor: c.primarySoft, padding: 18, borderBottomWidth: 1, borderBottomColor: c.border },
  priceLabel: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: c.primary },
  price: { fontFamily: 'Inter_700Bold', fontSize: 42, color: c.text, letterSpacing: -1.2, marginTop: 2 },
  priceSub: { fontFamily: 'Inter_400Regular', fontSize: 13, color: c.mutedForeground },
  badge: { backgroundColor: c.gold, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  badgeText: { fontFamily: 'Inter_600SemiBold', fontSize: 12, color: c.text },
  row: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  stat: { flex: 1, alignItems: 'center', paddingVertical: 14, backgroundColor: c.background, borderRadius: 12, gap: 2 },
  statV: { fontFamily: 'Inter_700Bold', fontSize: 20, color: c.text, marginTop: 4 },
  disclaimer: { fontFamily: 'Inter_400Regular', fontSize: 12, color: c.mutedForeground, lineHeight: 17, textAlign: 'center' },
  sheet: { backgroundColor: n.neutralCard, borderRadius: colors.radius, borderWidth: 1, borderColor: n.neutralBorder, padding: 18, gap: 12 },
  h2: { fontFamily: 'Outfit_700Bold', fontSize: 20, color: c.text },
  sub: { fontFamily: 'Inter_400Regular', fontSize: 13, color: c.mutedForeground, marginTop: -6 },
  fieldBox: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: n.neutralBorder, borderRadius: 12, paddingHorizontal: 14, backgroundColor: n.neutralCard },
  fieldInput: { flex: 1, fontFamily: 'Inter_500Medium', fontSize: 15, color: c.text, paddingVertical: 14 },
  input: { borderWidth: 1, borderColor: n.neutralBorder, borderRadius: 12, padding: 14, fontFamily: 'Inter_400Regular', fontSize: 15, color: c.text },
  group: { borderWidth: 1, borderColor: n.neutralBorder, borderRadius: 14, padding: 12, gap: 8 },
  groupTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 12, color: c.mutedForeground, textTransform: 'uppercase', letterSpacing: 0.6 },
  counter: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  counterLabel: { flex: 1, fontFamily: 'Inter_500Medium', fontSize: 15, color: c.text },
  cBtn: { width: 38, height: 38, borderRadius: 10, borderWidth: 1, borderColor: n.neutralBorder, alignItems: 'center', justifyContent: 'center' },
  cVal: { width: 26, textAlign: 'center', fontFamily: 'Inter_700Bold', fontSize: 16, color: c.text },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: n.neutralBorder },
  chipOn: { backgroundColor: c.neutralChip, borderColor: c.text },
  chipText: { fontFamily: 'Inter_500Medium', fontSize: 13, color: c.text },
  consent: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: c.mutedForeground, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  boxOn: { backgroundColor: c.text, borderColor: c.text },
  consentText: { flex: 1, fontFamily: 'Inter_400Regular', fontSize: 13, color: c.text, lineHeight: 19 },
  link: { textDecorationLine: 'underline', fontFamily: 'Inter_600SemiBold' },
  review: { flexDirection: 'row', gap: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: n.neutralBorder },
  reviewK: { width: 82, fontFamily: 'Inter_500Medium', fontSize: 13, color: c.mutedForeground },
  reviewV: { flex: 1, fontFamily: 'Inter_500Medium', fontSize: 14, color: c.text },
  reviewTotal: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 4 },
  reviewTotalK: { fontFamily: 'Inter_600SemiBold', fontSize: 15, color: c.text },
  reviewTotalV: { fontFamily: 'Inter_700Bold', fontSize: 22, color: c.text },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'center', paddingVertical: 6 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: c.gold },
  statusText: { fontFamily: 'Inter_500Medium', fontSize: 12, color: c.mutedForeground },
  blocker: { fontFamily: 'Inter_400Regular', fontSize: 12, color: c.mutedForeground, textAlign: 'center' },
});
