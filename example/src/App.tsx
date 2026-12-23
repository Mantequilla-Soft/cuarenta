import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { CuarentaClient } from '@mantequilla-soft/cuarenta';
import GamesScreen from './GamesScreen';
import GameTab from './GameTab';
import LobbyScreen from './LobbyScreen';
import RemoteGameScreen from './RemoteGameScreen';
import SignInScreen from './SignInScreen';
import { Button, colors } from './ui';

type Tab = 'games' | 'lobby';

/**
 * Sign in, then three places: your games, the lobby, and a game. A game opened from either list
 * covers the tabs until you go back. "Play the computer" is the original offline game.
 */
export default function App() {
  const [client, setClient] = useState<CuarentaClient | null>(null);
  const [tab, setTab] = useState<Tab>('games');
  const [gameId, setGameId] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);

  const open = useCallback((id: string) => setGameId(id), []);
  const closeGame = useCallback(() => {
    setGameId(null);
    setTab('games');
  }, []);
  const signOut = () => {
    client?.logout();
    setClient(null);
    setGameId(null);
    setTab('games');
  };

  let body;
  if (offline) {
    body = (
      <>
        <View style={styles.topBar}>
          <Button
            kind="secondary"
            title="‹ Back"
            onPress={() => setOffline(false)}
          />
        </View>
        <GameTab />
      </>
    );
  } else if (!client) {
    body = (
      <SignInScreen
        onSignedIn={setClient}
        onPlayOffline={() => setOffline(true)}
      />
    );
  } else if (gameId) {
    body = (
      <RemoteGameScreen client={client} gameId={gameId} onClose={closeGame} />
    );
  } else {
    body = (
      <>
        <View style={styles.topBar}>
          <Text style={styles.user}>@{client.username}</Text>
          <Button
            kind="secondary"
            title="Play the computer"
            onPress={() => setOffline(true)}
          />
          <Button kind="secondary" title="Sign out" onPress={signOut} />
        </View>
        <View style={styles.content}>
          {tab === 'games' ? (
            <GamesScreen
              client={client}
              onOpen={open}
              onFindMatch={() => setTab('lobby')}
            />
          ) : (
            <LobbyScreen client={client} onOpen={open} />
          )}
        </View>
        <View style={styles.tabs}>
          <Button
            kind={tab === 'games' ? 'primary' : 'secondary'}
            title="Your games"
            onPress={() => setTab('games')}
            style={styles.tab}
          />
          <Button
            kind={tab === 'lobby' ? 'primary' : 'secondary'}
            title="Lobby"
            onPress={() => setTab('lobby')}
            style={styles.tab}
          />
        </View>
      </>
    );
  }

  return <View style={styles.container}>{body}</View>;
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingTop: 64 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 8,
  },
  user: { flex: 1, fontWeight: '700', color: colors.ink },
  content: { flex: 1 },
  tabs: { flexDirection: 'row', gap: 8, padding: 12, paddingBottom: 28 },
  tab: { flex: 1 },
});
