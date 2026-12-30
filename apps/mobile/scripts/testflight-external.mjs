#!/usr/bin/env node
// Releases an uploaded iOS build to every external TestFlight group (Beta App Review included).
// Internal testers get each upload automatically; external testers only get builds released here.
// Usage: ASC_KEY_ID=… ASC_ISSUER_ID=… node scripts/testflight-external.mjs <build> "Was ist neu" [--dry-run]
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BUNDLE_ID = 'de.dorfduesen.app';
const dryRun = process.argv.includes('--dry-run');
const [version, whatsNew] = process.argv.slice(2).filter(arg => arg !== '--dry-run');
const { ASC_KEY_ID: keyId, ASC_ISSUER_ID: issuerId } = process.env;

function fail(text) {
  console.error(`Abgebrochen: ${text}`);
  process.exit(1);
}
if (!/^\d+$/.test(version ?? '') || !whatsNew) fail('Bitte Build-Nummer und Text angeben.');
if (!keyId || !issuerId) fail('ASC_KEY_ID und ASC_ISSUER_ID fehlen.');

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const unsigned = `${encode({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${encode({ iss: issuerId, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`;
const key = createPrivateKey(readFileSync(join(homedir(), `.appstoreconnect/private_keys/AuthKey_${keyId}.p8`)));
const token = `${unsigned}.${sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;

async function api(path, method = 'GET', data) {
  const response = await fetch(`https://api.appstoreconnect.apple.com/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify({ data }) : undefined,
  });
  const payload = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) fail(`${method} ${path}: ${response.status} ${payload.errors?.map(error => error.detail).join(' ') ?? ''}`);
  return payload;
}

const app = (await api(`apps?filter[bundleId]=${BUNDLE_ID}`)).data[0];
if (!app) fail('App nicht gefunden.');
const build = (await api(`builds?filter[app]=${app.id}&filter[version]=${version}`)).data[0];
if (!build) fail(`Build ${version} nicht gefunden.`);
if (build.attributes.processingState !== 'VALID' || build.attributes.expired) fail(`Build ${version} ist noch nicht bereit oder abgelaufen.`);
const groups = (await api(`betaGroups?filter[app]=${app.id}&limit=200`)).data.filter(group => !group.attributes.isInternalGroup);
if (!groups.length) fail('Keine externe Testgruppe vorhanden.');

const reviewDetail = (await api(`apps/${app.id}/betaAppReviewDetail`)).data?.attributes ?? {};
const contact = ['contactFirstName', 'contactLastName', 'contactEmail', 'contactPhone'];
const missing = contact.filter(field => !reviewDetail[field]);
if (missing.length) fail(`Angaben für die Beta-Prüfung fehlen: ${missing.join(', ')}.`);
console.log(`Demo-Zugang nötig: ${reviewDetail.demoAccountRequired}, hinterlegt: ${Boolean(reviewDetail.demoAccountName && reviewDetail.demoAccountPassword)}`);
console.log(`Build ${version} für: ${groups.map(group => group.attributes.name).join(', ')}`);
if (dryRun) { console.log('Probelauf: nichts geändert.'); process.exit(0); }

const texts = (await api(`builds/${build.id}/betaBuildLocalizations`)).data;
if (texts.length) {
  for (const text of texts) await api(`betaBuildLocalizations/${text.id}`, 'PATCH', { type: 'betaBuildLocalizations', id: text.id, attributes: { whatsNew } });
} else {
  await api('betaBuildLocalizations', 'POST', {
    type: 'betaBuildLocalizations', attributes: { locale: 'de-DE', whatsNew },
    relationships: { build: { data: { type: 'builds', id: build.id } } },
  });
}
await api(`builds/${build.id}/relationships/betaGroups`, 'POST', groups.map(({ id }) => ({ type: 'betaGroups', id })));

const state = async () => (await api(`builds/${build.id}/buildBetaDetail`)).data.attributes.externalBuildState;
if (await state() === 'READY_FOR_BETA_SUBMISSION') {
  await api('betaAppReviewSubmissions', 'POST', { type: 'betaAppReviewSubmissions', relationships: { build: { data: { type: 'builds', id: build.id } } } });
}
console.log(`Status für externe Tester: ${await state()}`);
