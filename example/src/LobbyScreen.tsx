import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { CuarentaClient } from '@mantequilla-soft/cuarenta';
import { Button, colors, explain, timeLeft, usePoll } from './ui';

/** How games get started: a random opponent, a friend by Hive name, or a private code. */
export default function LobbyScreen({
  client,
  onOpen,
}: {
  client: CuarentaClient;
  onOpen: (gameId: string) => void;
}) {
  const { data: lobby, error, reload } = usePoll(() => client.lobby(), 4000);
  const [notice, setNotice] = useState<string | null>(null);
  const [friend, setFriend] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  /** Games we had before asking for a random match, to spot the one that appears. */
  const knownGames = useRef<Set<string> | null>(null);

  /** Run an action; show its error; refresh the lobby. */
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setNotice(explain(e));
    } finally {
      setBusy(false);
      void reload();
    }
  };

  // Someone matched with us while we waited: our seek is gone and a game has appeared.
  useEffect(() => {
    if (!lobby || lobby.seek !== null || knownGames.current === null) return;
    const before = knownGames.current;
    knownGames.current = null;
    client
      .games()
      .then((games) => {
        const fresh = games.find((g) => !before.has(g.id));
        if (fresh) onOpen(fresh.id);
        else setNotice('Your search expired. Try again.');
      })
      .catch((e) => setNotice(explain(e)));
  }, [lobby, client, onOpen]);

  const seek = () =>
    run(async () => {
      const before = new Set((await client.games()).map((g) => g.id));
      const r = await client.seek();
      if (r.status === 'matched') return onOpen(r.game.id);
      knownGames.current = before;
    });

  const cancelSeek = () =>
    run(async () => {
      knownGames.current = null;
      await client.cancelSeek();
    });

  const challenge = () =>
    run(async () => {
      const r = await client.challenge(friend.trim());
      if (r.status === 'matched') return onOpen(r.game.id);
      setFriend('');
      setNotice(`Challenge sent to ${r.challenge.with}.`);
    });

  const join = () =>
    run(async () => {
      const r = await client.joinCode(code);
      setCode('');
      onOpen(r.game.id);
    });

  return (
    <ScrollView
      contentContainerStyle={styles.wrap}
      keyboardShouldPersistTaps="handled"
    >
      {error && <Text style={styles.error}>{error}</Text>}
      {notice && <Text style={styles.notice}>{notice}</Text>}

      <Text style={styles.h}>Random opponent</Text>
      {lobby?.seek ? (
        <View style={styles.card}>
          <Text>
            Looking for an opponent… you can close the app; the game will be in
            Your games when someone joins.
          </Text>
          <Text style={styles.mute}>
            Search ends {timeLeft(lobby.seek.expiresAt)}.
          </Text>
          <Button
            kind="secondary"
            title="Cancel"
            onPress={cancelSeek}
            disabled={busy}
          />
        </View>
      ) : (
        <Button title="Find a match" onPress={seek} disabled={busy} />
      )}

      <Text style={styles.h}>Challenge a friend</Text>
      <View style={styles.inline}>
        <TextInput
          style={[styles.input, styles.grow]}
          value={friend}
          onChangeText={setFriend}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="Hive username"
        />
        <Button
          title="Challenge"
          onPress={challenge}
          disabled={busy || friend.trim().length < 3}
        />
      </View>

      {lobby?.incoming.map((c) => (
        <View key={c.id} style={styles.card}>
          <Text style={styles.strong}>{c.with} challenged you</Text>
          <Text style={styles.mute}>Expires {timeLeft(c.expiresAt)}</Text>
          <View style={styles.inline}>
            <Button
              title="Accept"
              disabled={busy}
              onPress={() =>
                run(async () =>
                  onOpen((await client.acceptChallenge(c.id)).game.id)
                )
              }
            />
            <Button
              kind="secondary"
              title="Decline"
              disabled={busy}
              onPress={() =>
                run(async () => void (await client.declineChallenge(c.id)))
              }
            />
          </View>
        </View>
      ))}
      {lobby?.outgoing.map((c) => (
        <View key={c.id} style={styles.card}>
          <Text>Waiting for {c.with} to accept</Text>
          <Text style={styles.mute}>Expires {timeLeft(c.expiresAt)}</Text>
          <Button
            kind="secondary"
            title="Withdraw"
            disabled={busy}
            onPress={() =>
              run(async () => void (await client.cancelChallenge(c.id)))
            }
          />
        </View>
      ))}

      <Text style={styles.h}>Private code</Text>
      <Button
        kind="secondary"
        title="Create a code to share"
        disabled={busy}
        onPress={() => run(async () => void (await client.createCode()))}
      />
      {lobby?.codes.map((c) => (
        <View key={c.code} style={styles.card}>
          <Text style={styles.code}>{c.code}</Text>
          <Text style={styles.mute}>
            Give this to a friend · valid {timeLeft(c.expiresAt)}
          </Text>
          <Button
            kind="secondary"
            title="Cancel code"
            disabled={busy}
            onPress={() =>
              run(async () => void (await client.cancelCode(c.code)))
            }
          />
        </View>
      ))}
      <View style={styles.inline}>
        <TextInput
          style={[styles.input, styles.grow]}
          value={code}
          onChangeText={setCode}
          autoCapitalize="characters"
          autoCorrect={false}
          placeholder="Enter a friend's code"
        />
        <Button
          title="Join"
          onPress={join}
          disabled={busy || code.trim().length < 4}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 16, gap: 10 },
  h: { fontSize: 17, fontWeight: '700', marginTop: 14 },
  error: { color: colors.warn },
  notice: { color: colors.accent },
  mute: { color: colors.mute },
  strong: { fontWeight: '600' },
  card: { padding: 14, borderRadius: 10, backgroundColor: colors.card, gap: 8 },
  inline: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  grow: { flex: 1 },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
  },
  code: { fontSize: 28, fontWeight: '700', letterSpacing: 4 },
});
