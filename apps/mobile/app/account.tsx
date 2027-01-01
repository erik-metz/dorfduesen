import { Redirect, Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { API_BASE_URL, useAuth } from '../src/auth/AuthProvider';
import { appVersionLabel, useUpdateCheck } from '../src/updates/AppUpdates';

function Row({ label, value, onPress, destructive, external, last }: {
  label: string; value?: string; onPress?: () => void; destructive?: boolean; external?: boolean; last?: boolean;
}) {
  return <Pressable accessibilityRole={external ? 'link' : onPress ? 'button' : undefined} disabled={!onPress} onPress={onPress}
    style={({ pressed }) => [styles.row, !last && styles.rowDivider, pressed && styles.rowPressed]}>
    <Text style={[styles.rowLabel, destructive && styles.destructive]}>{label}</Text>
    <View style={styles.rowEnd}>
      {value ? <Text style={styles.rowValue}>{value}</Text> : null}
      {onPress ? <Svg width={16} height={16} viewBox="0 0 24 24" accessible={false}>
        <Path d={external ? 'M7 17 17 7M8 7h9v9' : 'm9 6 6 6-6 6'} stroke={destructive ? '#f87171' : '#71717a'} strokeWidth={2}
          strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </Svg> : null}
    </View>
  </Pressable>;
}

function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return <View style={styles.section}>
    {title ? <Text style={styles.sectionTitle}>{title}</Text> : null}
    <View style={styles.group}>{children}</View>
  </View>;
}

type UploadStatus = { enabled: boolean; last?: { status: string; error: string | null; updatedAt: string } | null };

/** OpenRowApp workouts from Apple Health, passed on to Strava (Strava itself only imports Apple's own Workout app). */
function StravaUploadSection() {
  const { apiFetch, allowStravaUpload } = useAuth();
  const [upload, setUpload] = useState<UploadStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async () => {
    const response = await apiFetch('/api/mobile/strava-upload', { cache: 'no-store' });
    return response.ok ? await response.json() as UploadStatus : null;
  }, [apiFetch]);
  useEffect(() => {
    let active = true;
    read().then(status => { if (active) setUpload(status); }, () => undefined);
    return () => { active = false; };
  }, [read]);

  const put = (enabled: boolean) => apiFetch('/api/mobile/strava-upload', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
  });

  async function change(enabled: boolean) {
    setBusy(true);
    try {
      let response = await put(enabled);
      if (response.status === 409) {
        await allowStravaUpload();
        response = await put(enabled);
        if (response.status === 409) {
          Alert.alert('Noch nicht erlaubt', 'Lass in der Strava-Anfrage den Haken beim Hochladen von Aktivitäten gesetzt und versuche es noch einmal.');
          return;
        }
      }
      if (!response.ok) throw new Error();
      setUpload(await read());
    } catch {
      Alert.alert('Nicht gespeichert', 'Bitte versuche es erneut.');
    } finally {
      setBusy(false);
    }
  }

  if (!upload) return null;
  const last = upload.last;
  const when = last ? new Date(last.updatedAt).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  return <>
    <Section title="STRAVA">
      <View style={styles.row}>
        <Text style={[styles.rowLabel, { flex: 1 }]}>OpenRowApp-Trainings an Strava senden</Text>
        {busy ? <ActivityIndicator color="#fc7a3d" /> : <Switch accessibilityLabel="OpenRowApp-Trainings an Strava senden" value={upload.enabled}
          onValueChange={value => void change(value)} trackColor={{ true: '#fc7a3d', false: '#3f3f46' }} />}
      </View>
    </Section>
    <Text style={styles.hint}>{upload.enabled && last
      ? last.status === 'DONE' ? `Zuletzt gesendet: ${when}.` : last.status === 'FAILED' ? `Letzter Versuch ${when} fehlgeschlagen: ${last.error ?? 'unbekannter Fehler'}` : 'Ein Training wird gerade gesendet.'
      : 'Neue Ruder-Workouts aus Apple Health landen mit Distanz, Puls, Watt und Schlagzahl bei Strava, sobald du Dorfdüsen öffnest.'}</Text>
  </>;
}

export default function AccountScreen() {
  const { status, user, logout, deleteAccount, loginWithApple, loginWithGoogle } = useAuth();
  const router = useRouter();
  const { checking, checkForUpdate } = useUpdateCheck();
  const [busy, setBusy] = useState(false);

  if (status === 'anonymous') return <Redirect href="/" />;
  if (!user) return <View style={styles.page}><ActivityIndicator color="#fc7a3d" style={{ marginTop: 40 }} /></View>;

  const name = [user.firstname, user.lastname].filter(Boolean).join(' ') || user.username || 'Dorfdüse';
  const hasStrava = /^\d+$/.test(user.stravaAthleteId);
  const identities = user.identities ?? [];
  const canLink = user.role !== 'REVIEWER';
  const methods = [
    ...(hasStrava ? [{ key: 'strava', label: 'Strava', linked: true, link: undefined }] : []),
    ...(Platform.OS === 'ios' || identities.includes('apple')
      ? [{ key: 'apple', label: 'Apple', linked: identities.includes('apple'), link: () => void loginWithApple(true) }] : []),
    ...(user.googleAvailable || identities.includes('google')
      ? [{ key: 'google', label: 'Google', linked: identities.includes('google'), link: () => void loginWithGoogle(true) }] : []),
  ];

  function confirmLogout() {
    Alert.alert('Abmelden?', 'Du kannst dich jederzeit wieder anmelden.', [
      { text: 'Abbrechen', style: 'cancel' },
      { text: 'Abmelden', style: 'destructive', onPress: () => void logout() },
    ]);
  }

  function confirmAccountDeletion() {
    Alert.alert(
      'Konto dauerhaft löschen?',
      'Dein Dorfdüsen-Konto, deine gespeicherten Aktivitäten, Gesundheitsdaten und Trainingsdaten werden gelöscht. Verbindungen zu Strava und Apple werden widerrufen, soweit die Dienste erreichbar sind. Diese Aktion kann nicht rückgängig gemacht werden.',
      [
        { text: 'Abbrechen', style: 'cancel' },
        { text: 'Konto löschen', style: 'destructive', onPress: () => {
          setBusy(true);
          void deleteAccount()
            .catch((deleteError) => Alert.alert('Löschen fehlgeschlagen', deleteError instanceof Error ? deleteError.message : 'Bitte versuche es erneut.'))
            .finally(() => setBusy(false));
        } },
      ],
    );
  }

  return <>
    <Stack.Screen options={{ headerShown: true, title: 'Konto', headerBackTitle: 'Zurück', headerStyle: { backgroundColor: '#09090b' }, headerTintColor: '#fafafa' }} />
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <View style={styles.profile}>
        {user.profile ? <Image source={{ uri: user.profile }} style={styles.avatar} accessibilityIgnoresInvertColors alt="" />
          : <View style={[styles.avatar, styles.avatarPlaceholder]}><Text style={styles.initial}>{name.slice(0, 1)}</Text></View>}
        <View style={{ flex: 1 }}>
          <Text style={styles.name} numberOfLines={1}>{name}</Text>
          <Text style={styles.meta} numberOfLines={1}>{[hasStrava ? 'Verifiziert via Strava' : 'Clubmitglied', user.city].filter(Boolean).join(' · ')}</Text>
        </View>
      </View>

      {user.role === 'ADMIN' ? <Section title="ADMIN">
        <Row label="Zugangsanfragen" last onPress={() => router.push('/admin')} />
      </Section> : null}

      {canLink && methods.length ? <Section title="ANMELDEMETHODEN">
        {methods.map((method, index) => <Row key={method.key} label={method.label} last={index === methods.length - 1}
          value={method.linked ? 'Verknüpft' : 'Verknüpfen'} onPress={method.linked ? undefined : method.link} />)}
      </Section> : null}
      {canLink && methods.some(method => !method.linked) ? <Text style={styles.hint}>Mit einer weiteren Anmeldemethode meldest du dich auch ohne Strava an. Dein Konto und deine Daten bleiben gleich.</Text> : null}

      {hasStrava && canLink && Platform.OS === 'ios' ? <StravaUploadSection /> : null}

      <Section title="HILFE & RECHTLICHES">
        <Row label="Support" external onPress={() => void Linking.openURL(`${API_BASE_URL}/support`)} />
        <Row label="Datenschutz" external last onPress={() => void Linking.openURL(`${API_BASE_URL}/datenschutz`)} />
      </Section>

      <Section title="APP">
        <Row label={checking ? 'Suche nach Updates …' : 'Nach Updates suchen'} last onPress={checking ? undefined : () => void checkForUpdate()} />
      </Section>

      <Section>
        <Row label="Abmelden" last onPress={confirmLogout} />
      </Section>

      <Section>
        <Row label={busy ? 'Konto wird gelöscht …' : 'Konto löschen'} destructive last onPress={busy ? undefined : confirmAccountDeletion} />
      </Section>

      <Text style={styles.footer}>Dorfdüsen {appVersionLabel()}</Text>
    </ScrollView>
  </>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#09090b' },
  content: { padding: 16, paddingBottom: 48, gap: 22 },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 4 },
  avatar: { width: 56, height: 56, borderRadius: 28 },
  avatarPlaceholder: { backgroundColor: '#27272a', alignItems: 'center', justifyContent: 'center' },
  initial: { color: '#fafafa', fontSize: 22, fontWeight: '800' },
  name: { color: '#fafafa', fontSize: 18, fontWeight: '800' },
  meta: { color: '#a1a1aa', fontSize: 13, marginTop: 2 },
  section: { gap: 8 },
  sectionTitle: { color: '#71717a', fontSize: 11, fontWeight: '800', letterSpacing: 0.8, paddingHorizontal: 4 },
  group: { backgroundColor: '#18181b', borderRadius: 14, borderWidth: 1, borderColor: '#27272a', overflow: 'hidden' },
  row: { minHeight: 50, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  rowDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#3f3f46' },
  rowPressed: { backgroundColor: '#27272a' },
  rowLabel: { color: '#fafafa', fontSize: 15, fontWeight: '600' },
  rowEnd: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rowValue: { color: '#a1a1aa', fontSize: 14 },
  destructive: { color: '#f87171' },
  hint: { color: '#71717a', fontSize: 12, lineHeight: 17, paddingHorizontal: 4, marginTop: -12 },
  footer: { color: '#52525b', fontSize: 11, textAlign: 'center' },
});
