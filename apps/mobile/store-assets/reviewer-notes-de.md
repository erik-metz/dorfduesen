# Prüferhinweise – App Stores

Der Prüferzugang (E-Mail und Passwort) steht nur in App Store Connect und als `REVIEW_LOGIN_EMAIL` und `REVIEW_LOGIN_HASH`
bei Vercel. Das Konto hat die Rolle `REVIEWER`, eigene Beispieldaten und zählt nicht in Mitgliederlisten, Ranglisten und
Clubzielen. Nach einer Kontolöschung entsteht es bei der nächsten Anmeldung neu (`lib/auth/reviewer.ts`).

## Text für App Store Connect

This app is intended for unlisted distribution: it is for members of one running club.

Dorfdüsen is the app of a local running club in Nordheim, Germany. New people are approved by a club admin, so please use the demo account instead of creating a new one.

HOW TO SIGN IN
1. On the start screen tap "E-Mail-Login" at the bottom.
2. Enter the email and password from the App Review sign-in information and tap "Anmelden".
No third-party account, code or approval is needed. The account has 12 weeks of sample data.

WHAT TO CHECK
- Dashboard: activities, health overview (tab "Gesundheit"), training zones, trophies
- Apple Health: Dashboard > "Gesundheit". The app only reads data, after the iOS permission and separate in-app consent.
- Smart Coach (tab "Coach"): asks for explicit consent before any data is sent to the AI provider xAI.
- Arena: club goals, rankings and territory map
- Account deletion: Dashboard > "Konto löschen". The demo account is recreated at the next sign-in, so you can test this.

Sign in with Apple and Google sign-in are available. Strava is optional. The app is free, has no purchases and no ads, and is not a medical device.
