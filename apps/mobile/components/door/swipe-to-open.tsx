import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, PanResponder, View } from 'react-native';
import { Icon, Text, spacing, useThemeColors } from '@fit/ui-mobile';
import type { DoorPhase } from '../../hooks/useDoorOpening';

export interface SwipeToOpenProps {
  label: string;
  busyLabel: string;
  state: DoorPhase;
  disabled: boolean;
  onComplete: () => void;
  testID?: string;
  accessibilityHint?: string;
}

const THUMB = 56;
const PAD = spacing[1];

export function SwipeToOpen({
  label,
  busyLabel,
  state,
  disabled,
  onComplete,
  testID,
  accessibilityHint,
}: SwipeToOpenProps) {
  const colors = useThemeColors();
  const [width, setWidth] = useState(0);
  const position = useRef(new Animated.Value(0)).current;
  const reduceMotion = useRef(true);
  const completed = useRef(false);
  const dragging = useRef(false);
  const busy = state === 'locating' || state === 'opening';
  const locked = disabled || state !== 'idle';
  const travel = Math.max(0, width - THUMB - PAD * 2);
  const latest = useRef({ locked, travel, onComplete });
  latest.current = { locked, travel, onComplete };

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (mounted) reduceMotion.current = value;
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
      reduceMotion.current = value;
      if (value) position.stopAnimation();
    });
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, [position]);

  useEffect(() => {
    dragging.current = false;
    completed.current = state !== 'idle';
    position.stopAnimation();
    position.setValue(state === 'idle' ? 0 : travel);
  }, [state, travel, position]);

  const complete = () => {
    if (latest.current.locked || completed.current) return;
    completed.current = true;
    position.stopAnimation();
    position.setValue(latest.current.travel);
    latest.current.onComplete();
  };
  const reset = () => {
    dragging.current = false;
    if (latest.current.locked || completed.current) return;
    if (reduceMotion.current) position.setValue(0);
    else
      Animated.spring(position, {
        toValue: 0,
        useNativeDriver: true,
        overshootClamping: true,
      }).start();
  };
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => !latest.current.locked && !completed.current,
      onMoveShouldSetPanResponder: (_, gesture) =>
        !latest.current.locked && !completed.current && Math.abs(gesture.dx) > Math.abs(gesture.dy),
      onPanResponderGrant: () => {
        dragging.current = true;
        position.stopAnimation();
      },
      onPanResponderMove: (_, gesture) => {
        if (dragging.current && !latest.current.locked)
          position.setValue(Math.max(0, Math.min(latest.current.travel, gesture.dx)));
      },
      onPanResponderRelease: (_, gesture) => {
        if (
          dragging.current &&
          latest.current.travel > 0 &&
          gesture.dx >= latest.current.travel * 0.85
        ) {
          dragging.current = false;
          complete();
        } else reset();
      },
      onPanResponderTerminate: reset,
      onPanResponderTerminationRequest: () => false,
    }),
  ).current;
  const success = state === 'opened';
  const tone = success ? colors.success : colors.accent;

  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="button"
      accessibilityLabel={busy ? busyLabel : label}
      accessibilityHint={accessibilityHint ?? label}
      accessibilityState={{ disabled: locked, busy }}
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'activate') complete();
      }}
      onAccessibilityTap={complete}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{
        width: '100%',
        minHeight: THUMB + PAD * 2,
        borderRadius: (THUMB + PAD * 2) / 2,
        backgroundColor: colors.backgroundMuted,
        overflow: 'hidden',
        opacity: disabled && !busy && !success ? 0.5 : 1,
      }}
    >
      <Animated.View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: PAD,
          bottom: PAD,
          left: PAD - travel,
          width: travel + THUMB,
          borderRadius: THUMB / 2,
          backgroundColor: tone,
          opacity: 0.16,
          transform: [{ translateX: position }],
        }}
      />
      <Animated.View
        pointerEvents="none"
        style={{
          minHeight: THUMB + PAD * 2,
          paddingLeft: busy || success ? spacing[3] : THUMB + spacing[3],
          paddingRight: busy || success ? THUMB + spacing[3] : spacing[3],
          paddingVertical: spacing[2],
          justifyContent: 'center',
          opacity:
            busy || success
              ? 1
              : position.interpolate({
                  inputRange: [0, Math.max(1, travel * 0.75)],
                  outputRange: [1, 0],
                  extrapolate: 'clamp',
                }),
        }}
      >
        <Text variant="bodySmall" style={{ textAlign: 'center' }} accessible={false}>
          {busy ? busyLabel : label}
        </Text>
      </Animated.View>
      <Animated.View
        {...responder.panHandlers}
        testID={testID ? `${testID}-thumb` : undefined}
        accessible={false}
        style={{
          position: 'absolute',
          left: PAD,
          top: PAD,
          width: THUMB,
          height: THUMB,
          borderRadius: THUMB / 2,
          backgroundColor: tone,
          alignItems: 'center',
          justifyContent: 'center',
          transform: [{ translateX: position }],
        }}
      >
        {busy ? (
          <ActivityIndicator color={colors.onAccent} />
        ) : (
          <Icon
            name={success ? 'check' : 'chevronRight'}
            color={success ? 'onSuccess' : 'onAccent'}
            size={24}
          />
        )}
      </Animated.View>
    </View>
  );
}
