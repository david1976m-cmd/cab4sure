import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSearchPlaces, type Place } from '@workspace/api-client-react';
import { bookingRequest, clientChannel } from '@/lib/booking-v1/runtime';
import colors from '@/constants/colors';
import { errorMessage, haptic, newKey } from '@/lib/booking';

const c = colors.light;

export function PlaceField({ value, onChange, placeholder, mapsReady, testID, onRemove, accessibilityLabel }: {
  value: Place | null; onChange: (p: Place | null) => void; placeholder: string; mapsReady: boolean | undefined;
  testID: string; onRemove?: () => void; accessibilityLabel: string;
}) {
  const [text, setText] = useState(value?.label ?? '');
  const [debounced, setDebounced] = useState('');
  const [focused, setFocused] = useState(false);
  const session = useMemo(() => newKey(), []);

  useEffect(() => { setText(value?.label ?? ''); }, [value?.placeId, value?.label]);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(text.trim()), 350);
    return () => clearTimeout(t);
  }, [text]);

  const searching = !value && focused && debounced.length >= 3;
  const q = useSearchPlaces({ request: bookingRequest, mutation: { retry: false } });
  const sequence = React.useRef(0);
  const [places, setPlaces] = useState<Place[]>([]);
  const [searchError, setSearchError] = useState<unknown>(null);
  useEffect(() => {
    const current = ++sequence.current;
    setPlaces([]);
    setSearchError(null);
    if (!searching || mapsReady !== true) return;
    q.mutate({ data: { clientChannel, query: debounced, sessionId: session, language: 'nl' } }, {
      onSuccess: result => { if (sequence.current === current) setPlaces(result.places); },
      onError: error => { if (sequence.current === current) setSearchError(error); },
    });
    return () => { sequence.current += 1; };
  }, [debounced, searching, mapsReady, session]);

  return (
    <View>
      <View style={[s.box, focused && s.boxFocus, value && s.boxSet]}>
        <TextInput
          testID={testID} accessibilityLabel={accessibilityLabel}
          value={text} placeholder={placeholder} placeholderTextColor={c.mutedForeground}
          onChangeText={(t) => { setText(t); if (value) onChange(null); }}
          onFocus={() => setFocused(true)} onBlur={() => setTimeout(() => setFocused(false), 150)}
          style={s.input} autoCorrect={false} returnKeyType="search"
        />
        {q.isPending ? <ActivityIndicator size="small" color={c.primary} /> : null}
        {value ? <Feather name="check-circle" size={18} color={c.primary} /> : null}
        {text.length > 0 || onRemove ? (
          <Pressable hitSlop={10} accessibilityRole="button" accessibilityLabel={onRemove ? 'Tussenstop verwijderen' : 'Adres wissen'}
            onPress={() => { haptic.tap(); if (onRemove) onRemove(); else { setText(''); onChange(null); } }}>
            <Feather name="x" size={18} color={c.mutedForeground} />
          </Pressable>
        ) : null}
      </View>
      {searching && mapsReady === false ? (
        <Text style={s.inline} accessibilityRole="alert">Adreszoeken is tijdelijk niet beschikbaar. Probeer het later opnieuw of bel ons direct.</Text>
      ) : null}
      {searching && searchError ? (
        <Text style={s.inline} accessibilityRole="alert">{errorMessage(searchError, 'Zoeken mislukt.')} </Text>
      ) : null}
      {searching && mapsReady && q.isSuccess && places.length === 0 ? (
        <Text style={s.hint}>Geen adressen gevonden. Probeer straat en plaats.</Text>
      ) : null}
      {searching && places.length > 0 ? (
        <View style={s.list}>
          {places.map((p, i) => (
            <Pressable key={p.placeId} testID={`${testID}-option-${i}`} accessibilityRole="button" accessibilityLabel={p.label}
              style={({ pressed }) => [s.item, i > 0 && s.itemBorder, pressed && { backgroundColor: c.primarySoft }]}
              onPress={() => { haptic.tap(); onChange(p); setText(p.label); setFocused(false); }}>
              <Feather name="map-pin" size={15} color={c.primary} />
              <Text style={s.itemText} numberOfLines={2}>{p.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  box: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: c.border, borderRadius: 12, backgroundColor: c.card, paddingHorizontal: 14, minHeight: 50 },
  boxFocus: { borderColor: c.primary },
  boxSet: { backgroundColor: c.placeSet },
  input: { flex: 1, fontFamily: 'Inter_500Medium', fontSize: 15, color: c.text, paddingVertical: 12 },
  list: { marginTop: 6, borderWidth: 1, borderColor: c.border, borderRadius: 12, backgroundColor: c.card, overflow: 'hidden' },
  item: { flexDirection: 'row', gap: 10, alignItems: 'center', paddingHorizontal: 14, paddingVertical: 12 },
  itemBorder: { borderTopWidth: 1, borderTopColor: c.border },
  itemText: { flex: 1, fontFamily: 'Inter_400Regular', fontSize: 14, color: c.text },
  inline: { marginTop: 6, fontFamily: 'Inter_500Medium', fontSize: 13, color: c.destructive },
  hint: { marginTop: 6, fontFamily: 'Inter_400Regular', fontSize: 13, color: c.mutedForeground },
});
