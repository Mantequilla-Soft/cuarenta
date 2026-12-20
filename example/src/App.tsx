import { View, StyleSheet } from 'react-native';
import GameTab from './GameTab';

export default function App() {
  return (
    <View style={styles.container}>
      <GameTab />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingTop: 64,
  },
});
