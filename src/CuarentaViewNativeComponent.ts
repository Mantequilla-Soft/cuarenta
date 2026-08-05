import {
  codegenNativeComponent,
  type ColorValue,
  type ViewProps,
  type CodegenTypes,
} from 'react-native';

export interface GameEvent {
  type: string;
  payload: string;
}

interface NativeProps extends ViewProps {
  color?: ColorValue;
  onGameEvent?: CodegenTypes.DirectEventHandler<GameEvent>;
}

export default codegenNativeComponent<NativeProps>('CuarentaView');
