import { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { CuarentaView, type GameEvent } from '@mantequilla-soft/cuarenta';
import SkiaPrototype from './SkiaPrototype';
import GameTab from './GameTab';

type Tab = 'spritekit' | 'skia' | 'game';
const LABELS: Record<Tab, string> = {
  spritekit: 'SpriteKit',
  skia: 'Skia prototype',
  game: 'Game',
};

export default function App() {
  const [tab, setTab] = useState<Tab>('spritekit');
  const [lastEvent, setLastEvent] = useState<GameEvent | null>(null);

  return (
    <View style={styles.container}>
      <View style={styles.tabs}>
        {(Object.keys(LABELS) as Tab[]).map((t) => (
          <Pressable
            key={t}
            onPress={() => setTab(t)}
            style={[styles.tab, tab === t && styles.tabActive]}
          >
            <Text style={tab === t ? styles.tabTextActive : undefined}>
              {LABELS[t]}
            </Text>
          </Pressable>
        ))}
      </View>
      {tab === 'game' ? (
        <GameTab />
      ) : tab === 'spritekit' ? (
        <>
          <CuarentaView
            color="#32a852"
            style={styles.box}
            onGameEvent={(e) => setLastEvent(e.nativeEvent)}
          />
          <Text style={styles.label}>
            {lastEvent
              ? `Tap ${lastEvent.type}: ${lastEvent.payload}`
              : 'Tap the table'}
          </Text>
        </>
      ) : (
        <SkiaPrototype />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    paddingTop: 64,
  },
  tabs: { flexDirection: 'row', gap: 8, marginBottom: 16 },
  tab: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#999',
  },
  tabActive: { backgroundColor: '#222', borderColor: '#222' },
  tabTextActive: { color: '#fff' },
  box: {
    width: 320,
    height: 200,
    marginVertical: 20,
  },
  label: {
    marginTop: 12,
  },
});
