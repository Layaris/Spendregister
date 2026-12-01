# Quarta verifica del 1° dicembre 2026 · casi 233-286

Audit sul commit `13a161a` (ramo `claude/friendly-johnson-c89c0f`, ancora fermo lì). Il lavoro parte dalla terza verifica (`5845bfc`, ramo `claude/audit-196-232`, non ancora pubblicata) ed è sul ramo `claude/audit-233-286`.

Ogni correzione ha una prova che fallisce sul codice di prima (copia separata di `5845bfc`, git worktree; per l'interfaccia la stessa copia servita su un'altra porta) e passa con la correzione. Le varianti con la stessa causa stanno in un solo test o in una tabella (`it.each`).

- **Worker e D1 locali**: `tests/integration/audit4.test.ts`. Le corse usano due sessioni dello stesso account (`twoSessions`) e si ripetono `TRIES` volte (8 di base).
- **Logica senza server**: `tests/logic.test.ts` (ricevute, avviso del budget, ricorrenze a mezzanotte).
- **App senza browser** (rete e memoria finte): `tests/web/offline.test.ts`, `tests/web/filters.test.ts`.
- **Chromium**: `tests/e2e/audit-233.mjs`, dentro lo smoke.

«Non riprodotta qui» vuol dire che la corsa descritta dall'audit non è uscita in locale (Worker unico, poche richieste insieme): la correzione è comunque una condizione nella scrittura (una sola istruzione che controlla e scrive), e la prova controlla il risultato finale.

## Esiti

| Caso | Esito | Causa | Prova | Commit |
|---|---|---|---|---|
| 233 | Corretto | Il conto si creava a ogni invio | audit4 «233 conto» (tabella creazioni) e «233 · patrimonio» | `6136996` |
| 234 | Corretto | La prima copia sul telefono teneva righe valide ma di due momenti diversi | web/offline «234» | `2bc5e89` |
| 235 | Corretto | La nota su `attesa-<codice>` partiva prima della spesa e il server rispondeva 404 | web/offline «235», audit4 «235» | `33608c9` |
| 236 | Corretto | Rate, notifiche e dettaglio usavano anche conti archiviati | audit4 «236» | `af5bbe2` |
| 237 | Corretto | Due primi prelievi in parallelo creavano due portafogli contanti | audit4 «237» | `af5bbe2` |
| 238 | Corretto | «Togli» restava attivo durante il salvataggio; le bozze si segnavano per posizione | nessuna prova automatica (serve l'AI vera nell'interfaccia): controllo del codice | `2bc5e89` |
| 239 | Corretto | La valuta abituale contava anche le spese future | audit4 «239» | `770dd52` |
| 240 | Corretto | «credited» non era fra le parole delle entrate | logic «240-243» (tabella) | `3e9e3a2` |
| 241 | Corretto | «password» nascondeva tutta la notifica | logic «240-243» | `3e9e3a2` |
| 242 | Corretto | Si prendeva il primo importo (lordo) e non il totale addebitato | logic «240-243» | `3e9e3a2` |
| 243 | Già corretto | Rifiuti in altre lingue | logic «240-243» | `5b5187b` (terza verifica) |
| 244 | Corretto | Unendo l'ospite i conti iniziali si univano anche con nomi diversi | audit4 «244» | `6136996` |
| 245 | Corretto | Il ripristino partiva con modifiche ancora sul telefono, che poi lo riscrivevano | web/offline «245» | `33608c9` |
| 246 | Corretto (corsa non riprodotta qui) | Due schede creavano lo stesso conto Wallet | audit4 «246» | `6136996` |
| 247 | Corretto | All'Assistente arrivava il residuo senza dire che era parziale | audit4 «247» | `770dd52` |
| 248 | Già corretto | Ultimo pagamento confrontato col giorno UTC dello scarto | logic «248» (quattro orari ai due lati della mezzanotte; fallisce prima di `5b5187b`) | `5b5187b` (terza verifica), prova in `770dd52` |
| 249 | Corretto | Riunire le parti perdeva note ed etichette delle altre | audit4 «249» | `73c4e2e`, prova `1dd5b4c` |
| 250 | Corretto | «Correggi» riscriveva l'ora nel fuso nuovo | Chromium «250» (fuso di Londra) | `770dd52` |
| 251 | Corretto | «Aggiungi» con lo stesso nome sovrascriveva la ricorrente | audit4 «251» | `73c4e2e`, prova `1dd5b4c` |
| 252 | Corretto | Pagine Wallet senza sovrapposizione: un movimento tolto fra due pagine faceva saltare il successivo | audit4 «252» | `6136996`, conteggio `b5c6ceb` |
| 253 | Corretto | Conto imparato per banca, non per telefono | audit4 «253» | `af5bbe2`, carta `b5c6ceb` |
| 254 | Corretto | Eliminando una categoria il budget della destinazione vinceva sugli altri | audit4 «254» | `73c4e2e`, prova `1dd5b4c` |
| 255 | Corretto | Il viaggio indicava in attesa tutto l'importo della valuta | audit4 «255» | `1dd5b4c` |
| 256 | Corretto | «Senza sottocategoria» filtrava anche le figlie | audit4 «256 e 257», web/filters «collegamenti» | `1dd5b4c` |
| 257 | Corretto | Il collegamento delle statistiche non portava il tipo | audit4 «256 e 257», web/filters «collegamenti» | `1dd5b4c` |
| 258 | Corretto | I movimenti senza cambio non erano divisi per tipo | audit4 «258», web/filters «collegamenti» | `1dd5b4c` |
| 259 | Corretto | 99,6% arrotondato a 100 = «superato» | logic «259» (tabella) | `73c4e2e`, arrotondamento `b5c6ceb` |
| 260 | Corretto | Senza movimenti il dialogo non chiedeva dove spostare budget e ricorrenti | Chromium «260» | `73c4e2e`, prova `3598bd4` |
| 261 | Corretto | Senza totale la pagina nascondeva i budget di categoria | Chromium «261» | `770dd52` |
| 262 | Corretto | Viaggi omonimi in luoghi diversi trattati come doppio invio | audit4 «262» | `6136996` |
| 263 | Corretto | Il menu partiva già sul primo viaggio | Chromium «263» | `1dd5b4c` |
| 264 | Corretto | La scelta esplicita nelle date del viaggio non si salvava | audit4 «263 e 264» | `1dd5b4c` |
| 265 | Corretto (corsa non riprodotta qui) | Stesso viaggio salvato due volte | audit4 «265 viaggio» (tabella creazioni) | `6136996` |
| 266 | Corretto (non riprodotta qui) | PUT della categoria riscriveva tutti i campi | audit4 «266» | `af5bbe2` |
| 267 | Corretto | Regola senza condizioni accettata | audit4 «267» | `6136996` |
| 268 | Corretto | «Nessuna entrata» anche con entrate senza cambio | nessuna prova automatica (solo testo) | `1dd5b4c` |
| 269 | Corretto (corsa non riprodotta in 40 prove) | Conferma del cambio non legata ai dati letti | audit4 «269» | `6136996` |
| 270 | Corretto | Lo storico confrontava senza togliere gli accenti maiuscoli | audit4 «270» | `af5bbe2` |
| 271 | Corretto | Il campo della fascia si convertiva a ogni tasto | Chromium «271» | `af5bbe2` |
| 272 | Corretto | «Applica al passato» non controllava la versione della regola | audit4 «272» | `af5bbe2` |
| 273 | Corretto | La correzione collettiva toglieva il dubbio sull'importo | audit4 «273» | `af5bbe2` |
| 274 | Corretto | La categoria scelta a mano scartava la natura della regola | audit4 «274 e 275» | `af5bbe2` |
| 275 | Corretto | La fascia «Chiedimi» non chiedeva nell'inserimento a mano | audit4 «274 e 275» | `af5bbe2` |
| 276 | Corretto | Regola per spese applicata agli accrediti | audit4 «276 e 277» | `af5bbe2` |
| 277 | Corretto | Categorie spente assegnate dalle regole | audit4 «276 e 277» | `af5bbe2` |
| 278 | Corretto | Regola creata a ogni tocco | audit4 «278 regola» (tabella creazioni) | `6136996` |
| 279 | Corretto (non riprodotta qui) | L'editor ricaricava la regola a ogni sincronizzazione | nessuna: la prova in Chromium passava anche sul codice vecchio ed è stata tolta | `af5bbe2` |
| 280 | Corretto | Etichetta nuova creata due volte; la spesa restava senza etichetta | audit4 «280» | `6136996` |
| 281 | Corretto | Etichette sostituite in più istruzioni | audit4 «281» | `af5bbe2` |
| 282 | Corretto | Lo storico cambiava la natura solo se cambiava la categoria | audit4 «282» | `af5bbe2` |
| 283 | Corretto | Importi minuscoli col cambio (0 €) contati come «senza segno» | audit4 «283» | `1dd5b4c` |
| 284 | Corretto | «Sono due» e «Unisci» entrambi accettati | audit4 «284» | `af5bbe2` |
| 285 | Corretto (non riprodotta qui) | PUT della regola riscriveva tutti i campi | audit4 «285» | `af5bbe2` |
| 286 | Corretto | Il modulo convertiva la cifra con il cambio arrivato dopo | web/filters «286» (funzione della valuta del modulo) | `2bc5e89` |

## Fuori dall'elenco

- **Quattro test d'integrazione alla mezzanotte** (Bali al 1° dicembre, UTC al 30 novembre): «correggere il saldo», «spinta VAPID», «48 · riepilogo carte» erano già corretti dalla terza verifica (`0abc896`: budget e avvisi senza la data dell'app usano il giorno nel fuso del bilancio; i test usano il mese di Bali); «82» dal `5b5187b`, ora con la prova a orologio fisso ai due lati della mezzanotte (logic «248»).
- **Colonna id nel CSV**: scelta di prodotto, non toccata.
- **Regressioni trovate dalla suite completa** e corrette in `b5c6ceb`: percentuale dell'avviso arrotondata come prima (93% per 65 € su 70), la carta della banca non si perde col conto imparato per telefono, il ripasso delle pagine Wallet non conta fra i «già presenti». Il backup ora contiene anche le righe `dev:<telefono>|<titolo>` di `capture_sources`.

## Tempi (1 dic 2026, questo ambiente)

| Livello | Prove | Tempo |
|---|---|---|
| `npm run test:unit` | 212 | 1 s |
| `npm run test:integration` | 397 (di cui 35 in audit4) | 2 min 30 s (audit4 da solo 33 s) |
| `npm run test:e2e` (Chromium) | 86 controlli | 1 min 35 s |
| `npm run typecheck`, `npm run build` | — | 2-3 s |
