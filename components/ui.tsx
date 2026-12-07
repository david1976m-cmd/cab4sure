import React, { useRef } from 'react';
import { ActivityIndicator, Animated, StyleProp, Pressable, StyleSheet, Text, View, ViewStyle } from 'react-native';
import { Feather } from '@expo/vector-icons';
import colors from '@/constants/colors';
import { haptic } from '@/lib/booking';

const c = colors.light;

export function PressScale({ children, onPress, disabled, style, testID, accessibilityLabel, accessibilityState, accessibilityRole = 'button', hapticKind = 'tap' }: {
  children: React.ReactNode; onPress?: () => void; disabled?: boolean; style?: StyleProp<ViewStyle>;
  testID?: string; accessibilityLabel?: string; accessibilityState?: object; accessibilityRole?: 'button' | 'radio' | 'checkbox';
  hapticKind?: 'tap' | 'press' | 'none';
}) {
  const s = useRef(new Animated.Value(1)).current;
  const to = (v: number) => Animated.spring(s, { toValue: v, useNativeDriver: true, speed: 40, bounciness: 6 }).start();
  return (
    <Pressable
      testID={testID} accessibilityLabel={accessibilityLabel} accessibilityRole={accessibilityRole}
      accessibilityState={{ disabled: !!disabled, ...accessibilityState }} disabled={disabled}
      onPressIn={() => to(0.97)} onPressOut={() => to(1)}
      onPress={() => { if (hapticKind === 'tap') haptic.tap(); else if (hapticKind === 'press') haptic.press(); onPress?.(); }}
    >
      <Animated.View style={[{ transform: [{ scale: s }] }, style]}>{children}</Animated.View>
    </Pressable>
  );
}

export function Button({ label, icon, onPress, disabled, loading, variant = 'primary', testID }: {
  label: string; icon?: keyof typeof Feather.glyphMap; onPress: () => void; disabled?: boolean; loading?: boolean;
  variant?: 'primary' | 'ghost' | 'dark'; testID?: string;
}) {
  const bg = variant === 'primary' ? c.primary : variant === 'dark' ? c.text : c.card;
  const fg = variant === 'ghost' ? c.text : c.primaryForeground;
  return (
    <PressScale testID={testID} accessibilityLabel={label} onPress={onPress} disabled={disabled || loading} hapticKind="press"
      style={[st.btn, { backgroundColor: bg, opacity: disabled ? 0.45 : 1 }, variant === 'ghost' ? st.ghost : {}]}>
      {loading ? <ActivityIndicator color={fg} /> : icon ? <Feather name={icon} size={18} color={fg} /> : null}
      <Text style={[st.btnText, { color: fg }]}>{label}</Text>
    </PressScale>
  );
}

export function Notice({ tone = 'info', title, text, testID, action }: {
  tone?: 'info' | 'error' | 'warn'; title?: string; text: string; testID?: string; action?: { label: string; onPress: () => void };
}) {
  const bg = tone === 'error' ? c.destructiveSoft : tone === 'warn' ? c.warnSoft : c.primarySoft;
  const fg = tone === 'error' ? c.destructive : c.text;
  const icon = tone === 'error' ? 'alert-circle' : tone === 'warn' ? 'alert-triangle' : 'info';
  return (
    <View testID={testID} accessibilityRole="alert" style={[st.notice, { backgroundColor: bg }]}>
      <Feather name={icon} size={16} color={tone === 'warn' ? c.warnForeground : fg} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: 2 }}>
        {title ? <Text style={[st.noticeTitle, { color: fg }]}>{title}</Text> : null}
        <Text style={[st.noticeText, { color: fg }]}>{text}</Text>
        {action ? (
          <Pressable onPress={action.onPress} accessibilityRole="button" hitSlop={8}>
            <Text style={st.noticeAction}>{action.label}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function Label({ icon, children }: { icon: keyof typeof Feather.glyphMap; children: string }) {
  return (
    <View style={st.label}>
      <Feather name={icon} size={14} color={c.primary} />
      <Text style={st.labelText}>{children}</Text>
    </View>
  );
}

const st = StyleSheet.create({
  btn: { minHeight: 54, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 18 },
  ghost: { borderWidth: 1, borderColor: c.border },
  btnText: { fontFamily: 'Inter_600SemiBold', fontSize: 16 },
  notice: { flexDirection: 'row', gap: 10, padding: 12, borderRadius: 12 },
  noticeTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 14 },
  noticeText: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 18 },
  noticeAction: { fontFamily: 'Inter_600SemiBold', fontSize: 13, color: c.primary, marginTop: 4 },
  label: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  labelText: { fontFamily: 'Inter_600SemiBold', fontSize: 13, color: c.text, letterSpacing: 0.2 },
});
