import { useEffect, useState } from 'react';
import * as AppleAuthentication from 'expo-apple-authentication';
import { Redirect } from 'expo-router';
import { ActivityIndicator, Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { API_BASE_URL, useAuth } from '../src/auth/AuthProvider';

export default function IndexScreen() {
  const { status, error, accessNotice, login, loginWithApple, loginWithGoogle, loginWithPassword } = useAuth();
  const [google, setGoogle] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  useEffect(() => {
    if (status !== 'anonymous') return;
    fetch(`${API_BASE_URL}/api/auth/mobile/identity`).then(response => response.json())
      .then((methods: { google?: boolean }) => setGoogle(methods.google === true)).catch(() => undefined);
  }, [status]);

  if (status === 'loading') {
    return (
      <View style={styles.center}>
        <ActivityIndicator color="#fc5200" />
        <Text style={styles.muted}>Sitzung wird geprüft …</Text>
      </View>
    );
  }

  if (status === 'authenticated') return <Redirect href="/(tabs)/dashboard" />;

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Image source={require('../store-assets/icons/app-icon-1024.png')} style={styles.mark} accessibilityLabel="Dorfdüsen Runclub-Logo" />
      <Text style={styles.eyebrow}>RUNCLUB NORDHEIM</Text>
      <Text style={styles.title}>Dorfdüsen</Text>
      <Text style={styles.copy}>Melde dich an, um dein Dashboard und die Düsen-Arena zu öffnen.</Text>
      {accessNotice === 'pending' ? (
        <View accessibilityRole="alert" style={styles.notice}>
          <Text style={styles.noticeTitle}>Wir prüfen deine Anfrage</Text>
          <Text style={styles.noticeText}>Danke für dein Interesse! Die App ist nur für Mitglieder der Dorfdüsen. Ein Admin schaut sich deine Anfrage gleich an. Sobald du freigeschaltet bist, meldest du dich hier einfach noch einmal an.</Text>
        </View>
      ) : accessNotice === 'rejected' ? (
        <View accessibilityRole="alert" style={styles.notice}>
          <Text style={styles.noticeTitle}>Noch kein Zugang</Text>
          <Text style={styles.noticeText}>Die App ist nur für Mitglieder der Dorfdüsen, und dein Zugang ist gerade nicht freigeschaltet. Du läufst bei uns mit? Dann sprich uns beim nächsten Lauf an.</Text>
        </View>
      ) : null}
      {error && !accessNotice ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <View style={styles.methods}>
        {Platform.OS === 'ios' ? <AppleAuthentication.AppleAuthenticationButton
          buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
          buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.WHITE}
          cornerRadius={14} style={styles.apple} onPress={() => void loginWithApple()} /> : null}
        {google ? <Pressable accessibilityRole="button" onPress={() => void loginWithGoogle()} style={({ pressed }) => [styles.button, styles.google, pressed && styles.pressed]}>
          <Text style={[styles.buttonText, styles.googleText]}>Mit Google anmelden</Text>
        </Pressable> : null}
        <Pressable accessibilityRole="button" onPress={() => void login()} style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
          <Text style={styles.buttonText}>Mit Strava anmelden</Text>
        </Pressable>
      </View>
      <Text style={styles.hint}>Du bist schon Mitglied? Melde dich zuerst mit Strava an. Apple und Google kannst du danach im Dashboard verknüpfen.</Text>
      {passwordOpen ? <View style={styles.methods}>
        <TextInput accessibilityLabel="E-Mail" placeholder="E-Mail" placeholderTextColor="#71717a" value={email} onChangeText={setEmail}
          autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="username" style={styles.input} />
        <TextInput accessibilityLabel="Passwort" placeholder="Passwort" placeholderTextColor="#71717a" value={password} onChangeText={setPassword}
          secureTextEntry textContentType="password" style={styles.input} onSubmitEditing={() => void loginWithPassword(email, password)} />
        <Pressable accessibilityRole="button" disabled={!email || !password} onPress={() => void loginWithPassword(email, password)}
          style={({ pressed }) => [styles.button, styles.google, (pressed || !email || !password) && styles.pressed]}>
          <Text style={[styles.buttonText, styles.googleText]}>Anmelden</Text>
        </Pressable>
      </View> : null}
      <View style={styles.links}><Pressable accessibilityRole="link" onPress={() => void Linking.openURL(`${API_BASE_URL}/datenschutz`)}><Text style={styles.link}>Datenschutz</Text></Pressable><Pressable accessibilityRole="link" onPress={() => void Linking.openURL(`${API_BASE_URL}/support`)}><Text style={styles.link}>Support</Text></Pressable>{!passwordOpen ? <Pressable accessibilityRole="button" onPress={() => setPasswordOpen(true)}><Text style={styles.link}>E-Mail-Login</Text></Pressable> : null}</View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, backgroundColor: '#09090b' },
  scroll: { flex: 1, backgroundColor: '#09090b' },
  page: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 28, paddingVertical: 60, width: '100%', maxWidth: 520, alignSelf: 'center' },
  methods: { gap: 12, marginTop: 4 },
  apple: { width: '100%', height: 52 },
  google: { backgroundColor: '#27272a' },
  googleText: { color: '#fafafa' },
  input: { borderWidth: 1, borderColor: '#3f3f46', borderRadius: 14, paddingHorizontal: 16, paddingVertical: 14, color: '#fafafa', fontSize: 15 },
  mark: { width: 76, height: 76, borderRadius: 38, backgroundColor: '#fff', marginBottom: 28 },
  eyebrow: { color: '#fc7a3d', fontSize: 11, fontWeight: '800', letterSpacing: 2.4, marginBottom: 8 },
  title: { color: '#fafafa', fontSize: 38, fontWeight: '900', letterSpacing: -1.2 },
  copy: { color: '#a1a1aa', fontSize: 16, lineHeight: 24, marginTop: 14, marginBottom: 30 },
  button: { alignItems: 'center', paddingVertical: 16, borderRadius: 14, backgroundColor: '#fc5200' },
  pressed: { opacity: 0.7 },
  buttonText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  notice: { borderWidth: 1, borderColor: 'rgba(252,122,61,0.35)', backgroundColor: 'rgba(252,82,0,0.1)', borderRadius: 14, padding: 16, marginBottom: 16, gap: 6 },
  noticeTitle: { color: '#fdba74', fontSize: 16, fontWeight: '800' },
  noticeText: { color: '#e4e4e7', fontSize: 14, lineHeight: 21 },
  error: { color: '#fca5a5', fontSize: 13, lineHeight: 19, marginBottom: 12, textAlign: 'center' },
  hint: { color: '#71717a', fontSize: 12, lineHeight: 18, marginTop: 14, textAlign: 'center' },
  links: { flexDirection: 'row', justifyContent: 'center', gap: 22, marginTop: 26, flexWrap: 'wrap' },
  link: { color: '#fb923c', fontSize: 12, textDecorationLine: 'underline' },
  muted: { color: '#a1a1aa', fontSize: 14 },
});
