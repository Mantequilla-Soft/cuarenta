import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  Pressable,
  StyleSheet,
  Text,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { ApiError } from '@mantequilla-soft/cuarenta';

export function Button({
  title,
  onPress,
  kind = 'primary',
  disabled,
  style,
}: {
  title: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.btn,
        kind === 'secondary' && styles.btnSecondary,
        kind === 'danger' && styles.btnDanger,
        disabled && styles.btnDisabled,
        style,
      ]}
    >
      <Text
        style={[styles.btnText, kind === 'secondary' && styles.btnTextDark]}
      >
        {title}
      </Text>
    </Pressable>
  );
}

/** What went wrong, in words a player can act on. */
export function explain(e: unknown): string {
  if (!(e instanceof ApiError))
    return e instanceof Error ? e.message : 'Something went wrong.';
  switch (e.code) {
    case 'network':
      return 'Cannot reach the server. Check your connection and the address.';
    case 'unknown_account':
      return 'That Hive account does not exist.';
    case 'invalid_signature':
      return 'That key is not a posting key of this account.';
    case 'unavailable':
      return 'The server cannot reach Hive right now. Try again shortly.';
    case 'rate_limited':
      return 'Too many attempts. Wait a little and try again.';
    case 'same_player':
      return 'You cannot play yourself.';
    case 'limit_reached':
      return 'You have too many of those open already.';
    case 'not_found':
      return 'Not found (it may have expired or been used).';
    case 'bad_request':
      return e.message || 'That did not look right.';
    default:
      return e.message && e.message !== e.code ? e.message : e.code;
  }
}

/**
 * Load something now and again every `ms` while the app is in the foreground.
 * `reload` asks for it immediately. Errors are kept, not thrown, so a flaky connection shows a
 * message instead of crashing.
 */
export function usePoll<T>(load: () => Promise<T>, ms: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const alive = useRef(true);

  const reload = useCallback(async () => {
    try {
      const v = await loadRef.current();
      if (alive.current) {
        setData(v);
        setError(null);
      }
    } catch (e) {
      if (alive.current) setError(explain(e));
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      void reload();
      timer = setInterval(() => void reload(), ms);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    if (AppState.currentState === 'active') start();
    const sub = AppState.addEventListener('change', (s) => {
      stop();
      if (s === 'active') start();
    });
    return () => {
      alive.current = false;
      sub.remove();
      stop();
    };
  }, [reload, ms]);

  return { data, error, reload };
}

/** "in 2 days", "in 5 hours", "in 12 min", "now". */
export function timeLeft(deadline: number | null, now = Date.now()): string {
  if (deadline === null) return '';
  const ms = deadline - now;
  if (ms <= 0) return 'now';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `in ${Math.max(min, 1)} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `in ${h} h`;
  return `in ${Math.round(h / 24)} days`;
}

export const colors = {
  ink: '#1b1b1b',
  mute: '#667',
  line: '#dde',
  accent: '#1f6f43',
  warn: '#b3261e',
  card: '#f4f5f7',
};

const styles = StyleSheet.create({
  btn: {
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 8,
    backgroundColor: '#222',
    alignItems: 'center',
  },
  btnSecondary: { backgroundColor: '#e7e9ee' },
  btnDanger: { backgroundColor: colors.warn },
  btnDisabled: { opacity: 0.45 },
  btnText: { color: '#fff', fontWeight: '600' },
  btnTextDark: { color: colors.ink },
});
