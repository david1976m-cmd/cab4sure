import React, { forwardRef } from 'react';
import { Platform, ScrollView, ScrollViewProps } from 'react-native';
import {
  KeyboardAwareScrollView,
  KeyboardAwareScrollViewProps,
} from 'react-native-keyboard-controller';

type Props = KeyboardAwareScrollViewProps & ScrollViewProps;
export type ScrollHandle = { scrollTo: (options: { y: number; animated?: boolean }) => void };

export const KeyboardAwareScrollViewCompat = forwardRef<ScrollHandle, Props>(function KeyboardAwareScrollViewCompat({
  children,
  keyboardShouldPersistTaps = 'handled',
  ...props
}: Props, ref) {
  if (Platform.OS === 'web') {
    return (
      <ScrollView
        ref={ref as React.Ref<React.ElementRef<typeof ScrollView>>}
        keyboardShouldPersistTaps={keyboardShouldPersistTaps}
        {...props}
      >
        {children}
      </ScrollView>
    );
  }
  return (
    <KeyboardAwareScrollView
      ref={ref as never}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}
      {...props}
    >
      {children}
    </KeyboardAwareScrollView>
  );
});
