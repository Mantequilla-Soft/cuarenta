import { useState } from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { CuarentaClient } from '@mantequilla-soft/cuarenta';
import { makeSigner } from './signer';
import { Button, colors, explain } from './ui';

const DEPLOYED = 'https://menosoft.xyz/cuarenta';
const LOCAL = Platform.select({
  android: 'http://10.0.2.2:3000',
  default: 'http://127.0.0.1:3000',
})!;

/**
 * Sign in with a Hive account. This example signs in-process (a pasted posting key, or the public
 * test key a local dev server accepts); Snapie would pass Keychain's signer to `CuarentaClient`
 * instead. The key is held in memory only and is never stored or sent: only a signature is.
 */
export default function SignInScreen({
  onSignedIn,
  onPlayOffline,
}: {
  onSignedIn: (client: CuarentaClient) => void;
  onPlayOffline: () => void;
}) {
  const [server, setServer] = useState(DEPLOYED);
  const [username, setUsername] = useState('');
  const [devKey, setDevKey] = useState(false);
  const [wif, setWif] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const name = username.trim().toLowerCase().replace(/^@/, '');
  const ready = name.length >= 3 && (devKey || wif.trim().length > 0);

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const sign = makeSigner(
        devKey ? { kind: 'dev', username: name } : { kind: 'posting', wif }
      );
      const client = new CuarentaClient({
        baseUrl: server.trim(),
        username: name,
        sign,
      });
      await client.games(); // signs in; fails here if the key or the server is wrong
      setWif('');
      onSignedIn(client);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={styles.wrap}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.title}>Cuarenta</Text>
      <Text style={styles.note}>
        Sign in with your Hive account to play others.
      </Text>

      <Text style={styles.label}>Server</Text>
      <TextInput
        style={styles.input}
        value={server}
        onChangeText={setServer}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
      />
      <View style={styles.row}>
        <Button
          kind="secondary"
          title="Deployed"
          onPress={() => {
            setServer(DEPLOYED);
            setDevKey(false);
          }}
        />
        <Button
          kind="secondary"
          title="Local dev"
          onPress={() => {
            setServer(LOCAL);
            setDevKey(true);
          }}
        />
      </View>

      <Text style={styles.label}>Hive username</Text>
      <TextInput
        style={styles.input}
        value={username}
        onChangeText={setUsername}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="alice"
      />

      <View style={styles.switchRow}>
        <Text style={styles.switchText}>
          Public test key (a local dev server only, any name works)
        </Text>
        <Switch value={devKey} onValueChange={setDevKey} />
      </View>

      {!devKey && (
        <>
          <Text style={styles.label}>Posting key</Text>
          <TextInput
            style={styles.input}
            value={wif}
            onChangeText={setWif}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="5K…"
          />
          <Text style={styles.note}>
            Use your posting key, never the owner or active key. It stays on
            this device, in memory, and only a signature is sent.
          </Text>
        </>
      )}

      {error && <Text style={styles.error}>{error}</Text>}
      <Button
        title={busy ? 'Signing in…' : 'Sign in'}
        onPress={signIn}
        disabled={!ready || busy}
        style={styles.gap}
      />
      <Button
        kind="secondary"
        title="Play the computer instead"
        onPress={onPlayOffline}
        style={styles.gap}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 20, gap: 8 },
  title: { fontSize: 28, fontWeight: '700' },
  note: { color: colors.mute },
  label: { marginTop: 10, fontWeight: '600' },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
  },
  row: { flexDirection: 'row', gap: 8 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 10,
  },
  switchText: { flex: 1, color: colors.mute },
  error: { color: colors.warn, marginTop: 6 },
  gap: { marginTop: 12 },
});
