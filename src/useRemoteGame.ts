import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  RemoteGameController,
  type RemoteGameApi,
  type RemoteGameOptions,
  type RemoteGameState,
} from './remote/controller';

export type UseRemoteGameOptions = Omit<RemoteGameOptions, 'onChange'>;

const INITIAL: RemoteGameState = {
  snapshot: null,
  game: null,
  loading: true,
  error: null,
};

/**
 * One game against another player on the server, in the same shape `useGame` gives a renderer:
 * `snapshot` and `onGameEvent`, plus who you play, whose turn it is and the result.
 * Polls while the screen is open and the app is in the foreground.
 */
export function useRemoteGame(
  api: RemoteGameApi,
  gameId: string,
  options: UseRemoteGameOptions = {}
) {
  const [state, setState] = useState<RemoteGameState>(INITIAL);
  const controller = useRef<RemoteGameController | null>(null);
  const { pollMs, animationTimeoutMs, lastSeenSeq } = options;

  useEffect(() => {
    setState(INITIAL);
    const c = new RemoteGameController(api, gameId, {
      ...(pollMs !== undefined ? { pollMs } : {}),
      ...(animationTimeoutMs !== undefined ? { animationTimeoutMs } : {}),
      ...(lastSeenSeq !== undefined ? { lastSeenSeq } : {}),
      onChange: setState,
    });
    controller.current = c;
    void c.start();

    // No polling in the background; catch up when the app comes back.
    let active = AppState.currentState === 'active';
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active' && !active) void c.refresh();
      if (next !== 'active' && active) c.pause();
      active = next === 'active';
    });
    return () => {
      sub.remove();
      c.stop();
      controller.current = null;
    };
    // lastSeenSeq only matters when the game opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, gameId, pollMs, animationTimeoutMs]);

  const onGameEvent = useCallback(
    (e: Parameters<RemoteGameController['onGameEvent']>[0]) =>
      controller.current?.onGameEvent(e),
    []
  );
  const resign = useCallback(() => controller.current?.resign(), []);
  const refresh = useCallback(() => controller.current?.refresh(), []);

  return { ...state, onGameEvent, resign, refresh };
}
