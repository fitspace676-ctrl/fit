import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Location from 'expo-location';
import { useQueryClient } from '@tanstack/react-query';
import { openMyDoor } from '../lib/api/door';
import { ApiError } from '../lib/http/api-error';
import { queryKeys } from '../lib/query-keys';

export type DoorPhase = 'idle' | 'locating' | 'opening' | 'opened';

export function useDoorOpening(gymId: string) {
  const client = useQueryClient();
  const [phase, setPhase] = useState<DoorPhase>('idle');
  const [error, setError] = useState<string | null>(null);
  const [retryAt, setRetryAt] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!retryAt) return;
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
      setRemaining(seconds);
      if (seconds === 0) {
        setRetryAt(0);
        setPhase((current) => (current === 'opened' ? 'idle' : current));
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [retryAt]);

  const open = async () => {
    if (running.current || blocked || Date.now() < retryAt) return;
    running.current = true;
    setError(null);
    setPhase('locating');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let submitted = false;
    try {
      let permission = await Location.getForegroundPermissionsAsync();
      if (!permission.granted && permission.canAskAgain) {
        permission = await Location.requestForegroundPermissionsAsync();
      }
      if (!permission.granted) throw new Error('permissionDenied');
      if (!mounted.current || AppState.currentState !== 'active') return;
      if (!(await Location.hasServicesEnabledAsync())) throw new Error('servicesDisabled');
      // A stalled GPS fix must not leave the button busy indefinitely. A late
      // result is discarded by Promise.race; it never sends an opening request.
      const position = await Promise.race([
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('locationFailed')), 15000);
        }),
      ]);
      if (!mounted.current || AppState.currentState !== 'active') return;
      const { latitude, longitude, accuracy } = position.coords;
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        accuracy === null ||
        !Number.isFinite(accuracy) ||
        accuracy < 0 ||
        Math.abs(latitude) > 90 ||
        Math.abs(longitude) > 180
      ) {
        throw new Error('DOOR_INVALID_LOCATION');
      }
      setPhase('opening');
      submitted = true;
      // Deliberately not a retrying/offline mutation: opening a physical door
      // must only follow a fresh tap, never a reconnect or automatic retry.
      await openMyDoor({ latitude, longitude, accuracy });
      if (!mounted.current) return;
      setPhase('opened');
      setRetryAt(Date.now() + 5000);
      void client.invalidateQueries({ queryKey: queryKeys.membership(gymId) });
    } catch (failure) {
      if (!mounted.current) return;
      const code = ApiError.is(failure)
        ? failure.code
        : !submitted &&
            failure instanceof Error &&
            ['permissionDenied', 'servicesDisabled', 'DOOR_INVALID_LOCATION'].includes(
              failure.message,
            )
          ? failure.message
          : submitted
            ? 'unknownOutcome'
            : 'locationFailed';
      setError(code);
      setPhase('idle');
      if (code === 'DOOR_CHECK_IN_FAILED') setBlocked(true);
      if (ApiError.is(failure) && code === 'DOOR_RATE_LIMITED') {
        const seconds = failure.retryAfterSec;
        setRetryAt(
          Date.now() +
            (typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(1, seconds) : 10) *
              1000,
        );
      }
    } finally {
      clearTimeout(timer);
      running.current = false;
      if (mounted.current) setPhase((current) => (current === 'locating' ? 'idle' : current));
    }
  };
  return { phase, error, remaining, blocked, open };
}
