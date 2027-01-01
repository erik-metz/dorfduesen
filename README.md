# Dorfdüsen

Next.js-App für den Runclub Nordheim: Community-Statistiken, gemeinsame Strava-Aktivitätsdetails, Arena und Trainingscoach. Angemeldete Mitglieder dürfen die Aktivitätsdetails anderer Mitglieder sehen.

## Einrichtung

```sh
npm ci
cp .env.example .env.local
```

Platzhalter ersetzen; Zugangsdaten gehören nicht in Git.

| Variable | Verwendung |
| --- | --- |
| `DATABASE_URL` | PostgreSQL-Verbindung |
| `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET` | Strava-OAuth-Anwendung |
| `NEXT_PUBLIC_APP_URL` | Öffentliche Basis-URL einschließlich Protokoll |
| `SESSION_SECRET` | Eigener zufälliger Schlüssel mit mindestens 32 Zeichen |
| `CRON_SECRET` | Separater zufälliger Schlüssel mit mindestens 32 Zeichen für den HTTP-Cron-Endpunkt |
| `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` | In Produktion für Hintergrundjobs erforderlich |
| `XAI_API_KEY` | Für den mobilen Coach-Chat erforderlich. Die Planerstellung verwendet ohne Schlüssel den algorithmischen Generator. |
| `XAI_MODEL` | Optionales Modell für die Trainingsplanerstellung und Aktivitätsanalyse. |
| `XAI_COACH_MONTHLY_BUDGET_USD` | Gemeinsames xAI-Budget für Smart Coach und Trainingsplanerstellung pro Kalendermonat (Europe/Berlin). Standard sind 10 USD. |

Zufällige Schlüssel lassen sich mit `openssl rand -hex 32` erzeugen. Fehlende oder beispielhafte Session-Secrets werden abgelehnt; der Cron-Endpunkt ist ohne gültiges Secret deaktiviert (503). Ein Wechsel des Session-Schlüssels meldet bestehende Sitzungen ab.

Strava-Callback: `/api/auth/strava/callback`. Die Domain in der Strava-App passend zur Basis-URL konfigurieren.

```sh
npx prisma migrate deploy
npm run dev
```

Prisma-CLI liest `.env`; für CLI-Kommandos `DATABASE_URL` explizit setzen, wenn die Konfiguration nur in `.env.local` liegt. Für lokale Hintergrundjobs zusätzlich `npx inngest-cli dev` starten. In Produktion `/api/inngest` mit Inngest verbinden.

Ein Seitenbesuch startet im Hintergrund den Strava-Import aller verknüpften Mitglieder. Eine atomare Datenbanksperre verhindert für die folgenden 30 Minuten weitere Auslösungen, unabhängig von Besucherzahl und Serverinstanz. Nach Ablauf startet erst der nächste Besuch einen neuen Import; es gibt keinen festen Sync-Zeitplan. Auch der manuelle Sync und der geschützte HTTP-Cron-Endpunkt beachten diese gemeinsame Sperre. Bei fehlgeschlagener Event-Übermittlung wird sie für einen erneuten Versuch freigegeben.

## Bestehende Datenbank übernehmen

Die erste Migration bildet die bereits vorhandene Struktur ab. **Bei einer bestehenden Datenbank diese Migration nicht ausführen und niemals `migrate reset` verwenden.** Erst Schema-Gleichheit mit der Baseline prüfen, dann die Baseline als bereits angewendet markieren:

```sh
npx prisma migrate resolve --applied 202610080001_baseline
npx prisma migrate deploy
```

Die zweite Migration ergänzt Tabellen für Generierungsversuche und Sync-Fortschritt sowie zwei Indizes. Bestehende Pläne werden in den Zähler übernommen. Keine Anwendungstabellen werden gelöscht. Vor dem Ausrollen des neuen App-Codes Migrationen anwenden. Neue, leere Datenbanken erhalten beide Migrationen über `migrate deploy`.

## Hintergrundjobs und Verhalten

- Der tägliche Sync startet um 04:00 Uhr in `Europe/Berlin` und verteilt einen Job pro Mitglied.
- Erstimporte laden alle Seiten bis zu einem gespeicherten Zeitpunkt. Seitenfortschritt wird dauerhaft gespeichert; ein neuer Job kann einen unterbrochenen Import fortsetzen.
- Nach dem Erstimport werden Aktivitäten seit dem letzten vollständigen Sync plus sieben Tagen Aktualisierungsfenster abgefragt. Das erfasst auch längere Ausfälle; ältere nachträglich geänderte oder gelöschte Strava-Aktivitäten werden dadurch nicht automatisch abgeglichen.
- Jeder Sync verarbeitet eine Seite je Inngest-Schritt. Rate-Limits verschieben Wiederholungen; eine Datenbank-Lease verhindert parallele Syncs desselben Mitglieds.
- Manuelle Syncs und HTTP-Cron-Aufrufe liefern `202` mit `queued: true`. Das bestätigt die Einreihung, nicht den Abschluss. Der Cron-Aufruf benötigt `Authorization: Bearer <CRON_SECRET>`; Secrets in Query-Parametern werden abgelehnt.
- Ein Lauf kann höchstens eine Trainingseinheit abschließen. Analyse-Events enthalten eine stabile ID je Lauf und Plan; die Datenbank prüft die Zuordnung zusätzlich.
- Der bisherige Trainingsplan bleibt während einer Ersatzgenerierung aktiv. Erst nach vollständiger Speicherung wird er pausiert. Fehler führen zu `FAILED`; der Versuch zählt zum Tageslimit von fünf. Das Löschen eines Plans setzt das Tageslimit nicht zurück.
- Wochen- und Monatsgrenzen richten sich nach Berlin. Abschlüsse verwenden einen exklusiven Endzeitpunkt und vergeben Trophäen atomar und höchstens einmal pro Titel und Zeitraum.

Fehlgeschlagene Inngest-Jobs im Inngest-Dashboard prüfen und nach Behebung erneut ausführen. Abgelaufene Sync-Leases werden automatisch wieder freigegeben. Fehlerhafte Planjobs können über die Oberfläche erneut angefordert werden. Datenbank-Backups und Aufbewahrungsfristen für Sync-Logs, Aktivitäten und Gesundheitsdaten gehören zur Betriebsverwaltung.

## Prüfungen

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

Ohne `TEST_DATABASE_URL` laufen isolierte Tests; Datenbanktests werden übersprungen. Für Integrationstests eine separate lokale PostgreSQL-Datenbank mit einem Namen verwenden, der auf `_test` endet:

```sh
DATABASE_URL=postgresql://USER:PASS@localhost:5432/dorfduesen_test npx prisma migrate deploy
TEST_DATABASE_URL=postgresql://USER:PASS@localhost:5432/dorfduesen_test npm test
```

Integrationstests prüfen echte Transaktionen, parallele Planreservierungen und Aktivitätszuordnungen, Rollback bei fehlgeschlagenem Planwechsel, Trophäen-Idempotenz, Sync-Leases und Token-Rotation. Externe APIs werden ersetzt; Testnutzer werden anschließend entfernt. Die GitHub-Checks führen diese Tests mit einer temporären PostgreSQL-Instanz aus und prüfen nach dem Build die echten HTTP-Endpunkte mit `tests/http-smoke.mjs`.

Für lokale HTTP-Prüfungen einen separaten App-Prozess mit der Testdatenbank und einem eigenen `SESSION_SECRET` starten. Anschließend `TEST_BASE_URL`, `TEST_DATABASE_URL` und denselben `SESSION_SECRET` für `node tests/http-smoke.mjs` setzen. Die Prüfungen erzeugen ausschließlich lokale Testnutzer und prüfen auch die beabsichtigte Detailfreigabe unter Mitgliedern.

## Wochen-Highlights ab der laufenden Woche vom 05.10.2026

Die Migration `20261009120000_weekly_goals` vor dem neuen App-Code mit `npx prisma migrate deploy` anwenden. Sie ergänzt ausschließlich persönliche Wochenziele. Abgeschlossene Wochen vor dem 05.10.2026 werden weiter nach den alten Regeln berechnet; vorhandene Trophäen bleiben erhalten.

Lauf- und Radleistung werden getrennt ausgezeichnet (Run/TrailRun/VirtualRun bzw. Ride/MountainBikeRide/GravelRide/VirtualRide/Handcycle/Velomobile; keine E-Bikes). Exakte Gleichstände teilen den Titel. Persönliche Ehrungen gelten für alle Sportarten mit positiver Bewegungszeit: zwei aktive Tage, drei Wochen in Folge mit zwei aktiven Tagen, vor Wochenstart gewähltes Tagesziel und Fortschritt gegenüber vier vollständigen Vorwochen. Mitgliedschaft muss für den Fortschrittsvergleich mindestens seit Beginn dieser vier Wochen bestehen; Nullwochen zählen mit. Ein lokaler Aktivitätstag zählt einmal.

Ziele werden authentifiziert für die jeweils nächste Berliner Kalenderwoche gespeichert und können nur vor deren Beginn geändert werden. Die Arena zeigt sechs kompakte Karten: Sohlen runter., Kette rechts., Sofa hat verloren., Dauer-Düse., Eine Schippe drauf. und Vorgenommen. Durchgezogen. Jede Karte zeigt eine hervorgehobene Person, die Leistung und einen persönlichen Anreiz. Innerhalb persönlicher Kategorien werden weniger oft ausgezeichnete Mitglieder bevorzugt; bei gleichem Stand wechselt die Reihenfolge pro Woche. Soweit möglich wird jede Person nur einmal für persönliche Erfolge hervorgehoben. Ein Klick öffnet alle Qualifizierten und die Regeln in einem Dialog. Das Zielformular befindet sich ausschließlich im eigenen Dashboard unter Trophäen. Dauerhafte Ehrungen werden am Wochenabschluss für jede qualifizierte Person idempotent vergeben, ohne Benachrichtigungen über verlorene persönliche Erfolge.

## OpenRowApp-Trainings an Strava

Strava importiert aus Apple Health nur Workouts der Apple-eigenen Trainings-App. Mitglieder können deshalb im Konto der iPhone-App „OpenRowApp-Trainings an Strava senden“ einschalten (Standard: aus). Das fordert bei Strava zusätzlich `activity:write` an. Nach jedem abgeschlossenen Health-Sync reiht `queueRowingUploads` neue Ruder-Workouts mit Quelle `app.openrowapp` ein, die Inngest-Funktion `strava-upload-rowing` lädt sie als TCX (Distanz, Puls, Watt, Schlagzahl) hoch und stößt danach den Strava-Import an, der beide Einträge zu einer Aktivität verbindet. `StravaUpload` verhindert doppelte Uploads. Watt und Schlagzahl stammen aus dem Workout-Metadatum `OpenRowApp strokes` (vor der Umbenennung der App `RowApp strokes`; `[[Sekunden, Meter, Watt, Schläge/min], …]`, ab OpenRowApp-Build 17).

## Instagram-Feed

Eine Inngest-Funktion versucht alle drei Tage um 06:00 UTC, die zwölf neuesten öffentlichen Beiträge von `@dorfduesen` ohne Anmeldung oder Meta-Token abzurufen. Der tägliche Cron prüft einen festen Drei-Tage-Rhythmus anhand der UTC-Tage seit Unix-Epoch; dadurch gibt es keine verkürzten Intervalle an Monatsgrenzen. Das Event `instagram/feed.sync` erlaubt einen sofortigen manuellen Versuch.

Fotos, Reels/Videos und gemischte Karussells werden unterstützt, soweit Instagram ihre Medienlinks öffentlich ausliefert. Das ist ein Best-Effort-Import über einen undokumentierten öffentlichen Profil-Endpunkt. Bei Sperren, Login-Aufforderungen, Timeouts, leeren oder geänderten Antworten bleibt der letzte erfolgreiche Stand erhalten. Es gibt keine automatischen Wiederholungen eines blockierten Abrufs. Datenbankfehler bleiben als fehlgeschlagene Inngest-Läufe sichtbar.

Aktivierung:
1. Migrationen mit `npx prisma migrate deploy` anwenden.
2. Bestehende Inngest-Anbindung inklusive Signing Key aktivieren und den aktualisierten `/api/inngest`-Endpunkt synchronisieren.
3. In Inngest das Event `instagram/feed.sync` senden und das Ergebnis des Laufs prüfen.

Ohne erfolgreichen Erstimport zeigt die Homepage die bisherige lokale Galerie. Die gespeicherten Beiträge liegen in PostgreSQL; die Homepage liest den Feed über einen Cache mit fünf Minuten Revalidierung. Bereits geöffnete Seiten benötigen ein Neuladen. Instagram-CDN-Links können vor dem nächsten Import ablaufen; die Medien werden nicht lokal archiviert. Private Inhalte und Stories werden nicht importiert. Die früheren Instagram-Token-Variablen werden nicht mehr benötigt, bestehende Token-Spalten bleiben zur Datenerhaltung bestehen, sind künftig optional und werden nicht mehr verwendet.

## Revier – Gebiete durch Rundläufe einnehmen

Die Arena enthält für angemeldete Mitglieder eine Revierkarte mit Gebieten, Flächenrangliste und Lauf-Ergebnissen. Geschlossene Outdoor-Läufe nehmen freie Fläche ein; vollständig umlaufene fremde Gebiete wechseln den Besitzer. Die erste Saison startet mit Migration `20261116120000_territories`, danach jeweils zum UTC-Quartalsbeginn. Vor dem neuen Code die Migration anwenden und anschließend die beiden neuen Inngest-Funktionen synchronisieren. Die mobile App benötigt einen neuen Build mit `react-native-svg`.

[Regeln, Verarbeitung, Betrieb und Tests](docs/revier.md).

## Health zuerst

Hat eine Sitzung ein Workout aus Apple Health oder Health Connect, kommen Distanz, Zeit, Puls, Verlauf und Kilometer-Splits aus Health. Passt ein Strava-Eintrag dazu, bleibt es eine Aktivität: Die Strava-Zeile übernimmt die Health-Werte (`source = HEALTH`, `healthRecordId`), Stravas eigene Werte liegen in `stravaValues`. Strava ergänzt nur, was Health nicht aufzeichnet (Höhe, Strecke, Fotos, Segmente, Kudos), und bleibt die Quelle für Mitglieder und Sitzungen ohne Health. Das Revier bewertet weiter Stravas Strecke mit Stravas Zeit und Distanz.

Jedes Health-Workout wird beim Sync einmal ausgewertet (`WorkoutHealthDetail`: Puls je 15 s, Distanzverlauf, Kilometer-Splits, Drift). Der Coach liest ausschließlich diese Auswertung, eigene Titel (`customName`) und Health-Titel, nie Strava-Daten. Ein eigener Titel lässt sich im Dashboard vergeben; ein leerer Titel stellt den ursprünglichen wieder her.

Einführung:
1. Migration `20261213120000_health_first_activities` mit `npx prisma migrate deploy` anwenden. Sie ergänzt nur Spalten und eine Tabelle.
2. Neuen App-Code ausrollen.
3. Einmalig `node --env-file=.env scripts/backfill-health-activities.mjs --apply` ausführen (ohne `--apply` nur Probelauf). Danach halten Health- und Strava-Sync die Verknüpfung aktuell.
