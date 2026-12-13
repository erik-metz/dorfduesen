import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, ActivityIndicator, DeviceEventEmitter, Modal, Pressable, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuth } from '../auth/AuthProvider';
import { connectDeviceHealth, DEFAULT_HEALTH_TYPES, deviceHealthProvider, healthCursorKey, HealthReadPermissionError, HEALTH_CONNECTION_CHANGED, HEALTH_SYNC_COMPLETED, importHealthData, importWorkoutDetails, withHealthTimeout, WORKOUT_DETAIL_TYPES, type HealthRecordType, type WorkoutDetailRequest } from '../health/healthSync';

const SYNC_INTERVAL_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const OVERLAP_MS = 2 * 60 * 60 * 1000;
// Workouts and slow-changing vitals are imported once for a year so plans start from the
// athlete's real history. Dense samples (heart rate, steps, distance) stay on the short window.
const HISTORY_DAYS = 365;
const HISTORY_TYPES: HealthRecordType[] = ['workout', 'resting_heart_rate', 'vo2_max', 'body_mass'];
// Pulse, distance and GPS of workouts that still lack them, a few workouts per upload so that
// every finished group counts even if the sync is cut off later.
const DETAIL_GROUP = 3;
const DETAIL_BUDGET_MS = 55_000;

type Connection = { provider: string; consentedTypes: string[]; revokedAt: string | null };

export function HealthConnectPrompt() {
  const { apiFetch, user } = useAuth();
  const userId = user?.id;
  const provider = deviceHealthProvider;
  const providerName = provider === 'APPLE_HEALTH' ? 'Apple Health' : 'Health Connect';
  const cursorKey = userId && provider ? healthCursorKey(userId) : null;
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An existing connection without the newer route scope is asked once to extend it.
  const [upgrade, setUpgrade] = useState(false);
  const upgradeAsked = useRef(false);
  const work = useRef<AbortController | null>(null);
  const lastAttempt = useRef(0);
  const dismissed = useRef(false);

  const sync = useCallback(async (connect = false) => {
    if (!userId || !cursorKey || AppState.currentState === 'background') return;
    // The prompt can show while a background import still runs; the athlete's tap wins over it.
    if (work.current && !connect) return;
    work.current?.abort();
    const startedAt = Date.now();
    if (!connect && startedAt - lastAttempt.current < SYNC_INTERVAL_MS) return;

    const controller = new AbortController();
    work.current = controller;
    lastAttempt.current = startedAt;
    const { signal } = controller;
    const request: typeof apiFetch = (path, init) => {
      if (signal.aborted) throw new Error('Health-Synchronisierung abgebrochen.');
      return apiFetch(path, { ...init, signal });
    };

    if (connect) {
      setBusy(true);
      setError(null);
    }
    try {
      await withHealthTimeout(controller, connect ? 120_000 : 90_000, async () => {
        if (connect) {
          await connectDeviceHealth(request, userId, signal);
        } else {
          const localCursor = await AsyncStorage.getItem(cursorKey).catch(() => null);
          if (signal.aborted) return;
          const pending = localCursor === 'pending';
          const storedCursor = Number(localCursor);
          if (storedCursor > 0 && startedAt - storedCursor < SYNC_INTERVAL_MS) return;
          if (!localCursor && dismissed.current) return;
          const response = await request('/api/mobile/health/status', { cache: 'no-store' });
          if (!response.ok || signal.aborted) return;
          const { connections } = await response.json() as { connections?: Connection[] };
          if (signal.aborted) return;
          const connection = connections?.find(item => item.provider === provider);
          if (connection?.revokedAt) {
            await AsyncStorage.removeItem(cursorKey).catch(() => undefined);
            return;
          }
          const upgradeKey = `${cursorKey}:route-scope-asked`;
          if (connection && connection.consentedTypes.length && !connection.consentedTypes.includes('workout_route')
            && !dismissed.current && !await AsyncStorage.getItem(upgradeKey).catch(() => null)) {
            upgradeAsked.current = true;
            setUpgrade(true);
            setVisible(true);
          }
          if (!connection || !connection.consentedTypes.length || (!pending && !(storedCursor > 0 && storedCursor <= startedAt))) {
            if (!dismissed.current) setVisible(true);
            return;
          }
          const types = DEFAULT_HEALTH_TYPES.filter(type => connection.consentedTypes.includes(type));
          if (!types.length) return;
          await importHealthData(request, types, {
            since: new Date(pending ? startedAt - 7 * DAY_MS : Math.max(storedCursor - OVERLAP_MS, startedAt - 30 * DAY_MS)),
            completeEmpty: pending,
            requestPermissions: false,
            saveConsent: false,
            signal,
            accountId: userId,
          });
          if (signal.aborted) return;
          await AsyncStorage.setItem(cursorKey, String(startedAt));
          const historyKey = `${cursorKey}:history-v1`;
          const historyTypes = HISTORY_TYPES.filter(type => types.includes(type));
          if (historyTypes.length && !await AsyncStorage.getItem(historyKey).catch(() => null)) {
            await importHealthData(request, historyTypes, {
              since: new Date(startedAt - HISTORY_DAYS * DAY_MS),
              requestPermissions: false,
              saveConsent: false,
              signal,
              accountId: userId,
            });
            if (signal.aborted) return;
            await AsyncStorage.setItem(historyKey, String(startedAt));
          }
          // Fill in pulse, distance and GPS for older workouts that the server still lacks.
          const detailTypes = WORKOUT_DETAIL_TYPES.filter(type => connection.consentedTypes.includes(type));
          if (detailTypes.length && Date.now() - startedAt < DETAIL_BUDGET_MS) {
            const attemptedKey = `${cursorKey}:workout-details-attempted-v2`;
            const attempted = new Set<string>(JSON.parse(await AsyncStorage.getItem(attemptedKey).catch(() => null) ?? '[]') as string[]);
            const detailResponse = await request(`/api/mobile/health/workout-details?provider=${provider}`, { cache: 'no-store' });
            const { workouts = [] } = detailResponse.ok ? await detailResponse.json() as { workouts?: WorkoutDetailRequest[] } : {};
            // A workout without any watch pulse or GPS is asked for once per scope, not on every sync.
            const open = workouts.filter(workout => !attempted.has(`${workout.recordId}:${workout.heartRate ? 'hr' : ''}${workout.route ? 'route' : ''}`));
            for (let index = 0; index < open.length && Date.now() - startedAt < DETAIL_BUDGET_MS; index += DETAIL_GROUP) {
              const group = open.slice(index, index + DETAIL_GROUP);
              await importWorkoutDetails(request, detailTypes, group, { signal, accountId: userId });
              if (signal.aborted) return;
              for (const workout of group) attempted.add(`${workout.recordId}:${workout.heartRate ? 'hr' : ''}${workout.route ? 'route' : ''}`);
              await AsyncStorage.setItem(attemptedKey, JSON.stringify([...attempted].slice(-2000))).catch(() => undefined);
            }
          }
          if (!signal.aborted) DeviceEventEmitter.emit(HEALTH_SYNC_COMPLETED, userId);
        }
        if (!signal.aborted) {
          if (connect) {
            upgradeAsked.current = false;
            setUpgrade(false);
          }
          setVisible(upgradeAsked.current);
        }
      });
    } catch (syncError) {
      if (work.current !== controller) return;
      if (connect) setError(syncError instanceof Error ? syncError.message : 'Die Verbindung konnte nicht eingerichtet werden.');
      else if (syncError instanceof HealthReadPermissionError && !dismissed.current) setVisible(true);
      else console.warn('Automatischer Health-Import fehlgeschlagen.');
    } finally {
      if (work.current === controller) {
        work.current = null;
        if (connect) setBusy(false);
      }
    }
  }, [apiFetch, cursorKey, provider, userId]);

  useEffect(() => {
    if (!cursorKey) return;
    void sync();
    let startImport: ReturnType<typeof setTimeout> | undefined;
    const connected = DeviceEventEmitter.addListener(HEALTH_CONNECTION_CHANGED, (accountId: string) => {
      if (accountId !== userId) return;
      clearTimeout(startImport);
      startImport = setTimeout(() => {
        lastAttempt.current = 0;
        void sync();
      }, 0);
    });
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void sync();
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void sync();
    }, SYNC_INTERVAL_MS);
    return () => {
      subscription.remove();
      connected.remove();
      clearTimeout(startImport);
      clearInterval(timer);
      work.current?.abort();
      work.current = null;
      lastAttempt.current = 0;
      dismissed.current = false;
    };
  }, [cursorKey, sync, userId]);

  function defer() {
    if (busy) return;
    dismissed.current = true;
    upgradeAsked.current = false;
    if (upgrade && cursorKey) void AsyncStorage.setItem(`${cursorKey}:route-scope-asked`, '1').catch(() => undefined);
    setVisible(false);
  }

  return <Modal visible={visible} transparent animationType="fade" onRequestClose={defer}>
    <View style={{ flex: 1, justifyContent: 'center', padding: 24, backgroundColor: '#000b' }}>
      <View style={{ backgroundColor: '#18181b', borderColor: '#3f3f46', borderWidth: 1, borderRadius: 20, padding: 20, gap: 12 }}>
        <Text style={{ color: '#fafafa', fontSize: 20, fontWeight: '900' }}>{upgrade ? 'Neu: Strecken aus ' + providerName : `${providerName} koppeln`}</Text>
        <Text style={{ color: '#d4d4d8', fontSize: 14, lineHeight: 21 }}>
          {upgrade
            ? `Dorfdüsen kann jetzt auch die GPS-Strecken und Höhenmeter deiner Workouts aus ${providerName} übernehmen. Dann funktionieren Karte, Höhenprofil und Revier auch ohne Strava. Dein Gerät fragt dich nach der Freigabe für Trainingsrouten. Mit „Strecken freigeben“ stimmst du zu, dass die Strecken in deinem Dorfdüsen-Konto gespeichert werden.`
            : `Kopple ${providerName} mit Dorfdüsen, damit Trainings-, Schlaf- und Vitaldaten in deine persönliche Auswertung einfließen. Dein Gerät fragt dich, welche Daten freigegeben werden dürfen. Mit „${providerName} koppeln“ stimmst du außerdem zu, dass diese Daten in deinem Dorfdüsen-Konto gespeichert werden.`}
          {' '}Health-Workouts erscheinen mit Sportart, Zeit, Distanz, Puls und, falls aufgezeichnet, GPS-Strecke in deiner Aktivitätenliste und der Düsen-Arena. Strecken von Läufen sind wie bei Strava für Clubmitglieder und im Revier sichtbar. Andere Vital- und Gesundheitswerte bleiben privat.
        </Text>
        <Text style={{ color: '#a1a1aa', fontSize: 12, lineHeight: 18 }}>Du kannst die Kopplung später in Physiologie trennen. Bereits abgelehnte Freigaben änderst du direkt in {providerName}.</Text>
        {error ? <Text accessibilityLiveRegion="assertive" style={{ color: '#fca5a5', fontSize: 12 }}>{error}</Text> : null}
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => void sync(true)} style={{ backgroundColor: '#ea580c', borderRadius: 12, minHeight: 48, justifyContent: 'center', alignItems: 'center' }}>
          {busy ? <><ActivityIndicator color="#fff" /><Text style={{ color: '#fff' }}>Verbindung wird eingerichtet …</Text></> : <Text style={{ color: '#fff', fontWeight: '800' }}>{upgrade ? 'Strecken freigeben' : `${providerName} koppeln`}</Text>}
        </Pressable>
        <Pressable accessibilityRole="button" disabled={busy} onPress={defer} style={{ minHeight: 44, justifyContent: 'center', alignItems: 'center' }}>
          <Text style={{ color: '#d4d4d8', fontWeight: '700' }}>Später</Text>
        </Pressable>
      </View>
    </View>
  </Modal>;
}
