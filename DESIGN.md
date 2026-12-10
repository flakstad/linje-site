# Linjes design

Linje er et e-post-API for utviklere. Forsiden viser én hel e-postflyt ved siden av hovedbudskapet. Produktsider åpner med oppgaven besøkende vil løse, og gir dem et konkret eksempel før de går videre til dokumentasjonen eller portalen.

## Visuelt system

- Paletten fra Linje beholdes i begge fargemoduser. Bruk CSS-variablene i `styles.css`.
- Bruk Manrope til overskrifter, navigasjon, knapper og brødtekst. Oxanium hører til ordmerket. IBM Plex Mono brukes til kode og tekniske verdier.
- Hold innholdet innenfor `--canvas`, med `--layout-gap` mellom spalter. Skill seksjoner med en enkel linje og la kodeeksempler og tabeller bære innholdet.
- Bruk Linjes aksent til hovedhandlingen, fokusmarkering og markering av kodeeksempler. Sekundære handlinger er tekstlenker eller knapper med kant.
- Bruk norsk bokmål til navigasjon, grensesnitt og forklaringer. Eksemplene bruker feltnavnene i den faktiske API-kontrakten.

## Interaksjon

Kontroller har synlig tastaturfokus. Sidene er statiske og kan leses uten JavaScript. Innholdet legges i én spalte på små skjermer.
