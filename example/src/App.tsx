import { useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { CuarentaView, type GameEvent } from '@mantequilla-soft/cuarenta';

export default function App() {
  const [lastEvent, setLastEvent] = useState<GameEvent | null>(null);

  return (
    <View style={styles.container}>
      <CuarentaView
        color="#32a852"
        style={styles.box}
        onGameEvent={(e) => setLastEvent(e.nativeEvent)}
      />
      <Text style={styles.label}>
        {lastEvent
          ? `Tap ${lastEvent.type}: ${lastEvent.payload}`
          : 'Tap the box'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  box: {
    width: 60,
    height: 60,
    marginVertical: 20,
  },
  label: {
    marginTop: 12,
  },
});
