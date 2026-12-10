# Innkommende e-post og svarruting i Node.js

Eksemplet hører til to Linje-guider:

- [Motta e-post og vedlegg i Node.js](https://linje.systems/guides/receive-email-nodejs/)
- [Knytt e-postsvar til riktig ordre](https://linje.systems/guides/reply-to-email-object/)

Du trenger Node.js 24.x. Eksemplet har ingen npm-avhengigheter. Den innebygde
modulen `node:sqlite` kan vise en advarsel om at API-et er eksperimentelt.
Kjør alle kommandoene fra denne mappen.

## Kjør lokalt

```sh
node setup.mjs
DEMO_FAIL_FIRST=1 node --env-file=.env server.mjs
```

Kjør i en ny terminal:

```sh
node --env-file=.env simulate.mjs
node inspect.mjs
node --test example.test.mjs
```

Simulatoren sender én signert testhendelse tre ganger. Med `DEMO_FAIL_FIRST=1`
svarer mottaket først `503`, deretter `200 stored` og `200 duplicate`. SQLite
lagrer én hendelse og ett ordresvar til behandling på demonstrasjonsordren
`order_82921`. Kjører du simulatoren igjen, oppretter den en ny hendelse og
dermed en ny rad. Start mottaket på nytt uten `DEMO_FAIL_FIRST` for ekte
levering.

Vedlegget i testhendelsen inneholder bare metadata. For å motta en ekte fil,
opprett en Linje-innboks, legg den genererte ID-en i `.env`, aktiver en offentlig
HTTPS-webhook for innboksen og send en e-post med et lite vedlegg. Den første
guiden viser API-kallene. Serveren lytter på en lokal adresse. Sett en tunnel
eller HTTPS-proxy foran den.

Finn meldings- og vedleggs-ID-en i inspeksjonsutskriften, og last ned vedlegget:

```sh
export LINJE_PROJECT_TOKEN='your-project-token'
node download.mjs INBOUND_ID ATTACHMENT_ID ./attachment.bin
```

Skriptet bruker prosjektets autentiserte API-endepunkt. Det tar bare imot
vedleggs-ID-er fra lokalt verifiserte og lagrede hendelser, avviser
omdirigeringer og eksisterende målfiler og begrenser nedlastingen til 10 MiB.
Mottaket støtter webhook-forespørsler opptil 4 MiB. Tilpass grensene til
vedleggsreglene i appen og størrelsen på hendelsene fra Linje.

## Lagring og behandling

Mottaket verifiserer HMAC over tidsstempel + `.` + de opprinnelige
forespørselsbytene. Det godtar tidsstempler innenfor fem minutter i begge
retninger og forventer `linje.inbound-email.v1` for den konfigurerte innboksen.
Hold klokken synkronisert. Mottaket lagrer hendelsen og et eventuelt svar til
behandling i samme transaksjon før det returnerer HTTP 200. Nøkkelen
`inbound-id` gjør at du kan gjenkjenne hendelsen etter nye forsøk, avspilling
og omstart.

Bare demonstrasjonsordren kan få et svar til behandling i dette eksemplet.
Ukjente objekt-ID-er og vanlige innkommende meldinger blir liggende i
`inbound_events` for gjennomgang. Eksemplet støtter ett prosjekt. Tilpass
oppslaget og unikhetsregelen til prosjekt- og kundemodellen i appen din.
Valider innholdet i e-posten. Metadata i svarruten identifiserer saken.
Bruk appens tilgangsregler før du endrer den. Eksemplet lagrer ren tekst,
inkludert sitert historikk, og lar HTML, vedlegg og ordrestatus være
ubehandlet.

Bruk en disk med varig lagring for SQLite. Beskytt og sikkerhetskopier
databasen, og bestem hvor lenge meldingsinnhold skal lagres. Flere instanser
krever delt, varig lagring og en atomisk unikhetsregel. Bruk en transaksjonell
utkø hvis et svar setter i gang arbeid i et annet system. Hold databasen,
`.env`, nedlastede filer og inspeksjonsutskriften utenfor nettstedets
offentlige filer. Oppbevar API-nøkler i miljøvariabler.

`DEMO_FAIL_FIRST=1` gjør at den første gyldige forespørselen feiler før
lagring. Flagget gjelder per prosess. Simulatoren og testene kan kjøres
uten å kontakte Linje eller sende ekte e-post.

## Filer

- `server.mjs` verifiserer signaturer, lagrer hendelser og knytter svar til ordre
- `setup.mjs` oppretter en lokal `.env` og bevarer en eventuell eksisterende konfigurasjon
- `simulate.mjs` simulerer signert levering, nye forsøk og duplikater
- `inspect.mjs` viser lagrede hendelses-ID-er, ordrekoblinger og filmetadata
- `download.mjs` laster ned ett ekte vedlegg via Linjes autentiserte API
- `example.test.mjs` tester HTTP, omstart, tilbakerulling, duplikater og nedlasting
