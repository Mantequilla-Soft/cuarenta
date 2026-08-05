import type { ColorValue, ViewProps } from 'react-native';
import type { GameEvent } from './CuarentaViewNativeComponent';

type Props = ViewProps & {
  color?: ColorValue;
  onGameEvent?: (event: { nativeEvent: GameEvent }) => void;
};

export function CuarentaView(_props: Props): never {
  throw new Error(
    "'cuarenta' is only supported on native platforms."
  );
}
