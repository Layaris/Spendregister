# Quinta verifica del 1° dicembre 2026 · casi 287-307

Audit sul commit `e48f675`. Correzioni nel commit `40b8e23` (ramo `claude/audit-287-307`). Ogni prova nuova fallisce su `e48f675` (copia separata, git worktree; per Chromium la stessa copia servita su un'altra porta) e passa con la correzione. Le prove dei casi con la stessa causa stanno insieme.

- **Worker e D1 locali**: `tests/integration/audit5.test.ts`; 293 è nella tabella del 252 in `audit4.test.ts`.
- **Logica**: tabella delle ricevute in `tests/logic.test.ts` (297, 298, 299) e riferimento della banca (289).
- **App senza browser**: `tests/web/offline.test.ts` (303, accanto al 245).
- **Chromium**: `tests/e2e/audit-287.mjs` (307), dentro lo smoke.
- Gli aiuti del backup (`exportFile`, `addFile`) sono passati da `audit3.test.ts` a `helpers.ts`, per usarli senza copiarli.

| Caso | Esito | Causa | Prova (prima → dopo) | File |
|---|---|---|---|---|
| 287 | Corretto | La rata portata da un backup teneva l'id della ricorrente dell'altro profilo | audit5 «287»: 300 € → 400 € | `worker/backup.ts`, `worker/recurring.ts` |
| 288 | Corretto | Un pagamento dello stesso negozio da un altro conto valeva come rata pagata | audit5 «288»: 500/450 → 450/450 | `worker/recurring.ts` |
| 289 | Corretto | «Original transaction ID» del rimborso era preso come riferimento della ricevuta | audit5 «289 e 304», logic «289» | `shared/dedupe.ts` |
| 290 | Corretto | La protezione durava 60 s; un conto archiviato e ricreato riusava l'id archiviato | audit5 «290» (la variante dei 65 s non è provata: richiederebbe di aspettare oltre un minuto) | `worker/catalog.ts`, `src/pages/More.tsx` |
| 291 | Corretto | I conti già abbinati nei blocchi precedenti non contavano come presi | audit5 «291 e 302»: 1 conto 70 € → 90 € e 180 € | `worker/backup.ts` |
| 292 | Corretto | Due conti dell'ospite si abbinavano allo stesso conto | audit5 «292»: 40 € → 70 € e 170 € | `worker/guest.ts` |
| 293 | Corretto | Più di 10 movimenti tolti fra due pagine superavano la sovrapposizione | audit4 «293» (tabella con il 252) | `worker/wallet.ts`, `tests/integration/wallet-fake.ts` |
| 294 | Corretto | Un conto ricordava una sola fonte Wallet | audit5 «294» | `worker/wallet.ts` |
| 295 | Corretto | Cambiare l'importo riportava l'accredito all'ora dell'uscita | audit5 «295»: 06:00 → 22:00 | `worker/transactions.ts` |
| 296 | Corretto | Il conto deciso da una regola non era controllato | audit5 «296» | `worker/transactions.ts` |
| 297 | Corretto | Annullati, da approvare e in attesa erano letti come pagamenti | logic «297» (3 righe) | `shared/notification.ts` |
| 298 | Corretto | «Salary» nel nome del negozio rendeva l'acquisto un'entrata | logic «298» | `shared/notification.ts` |
| 299 | Corretto | La parola OTP bastava a scartare la ricevuta | logic «299» | `shared/notification.ts` |
| 300 | Corretto | Il conto si imparava per telefono, non per carta | audit5 «300» | `shared/apps.ts`, `worker/capture.ts`, `worker/transactions.ts` |
| 301 | Corretto | Nota ed etichette della rata si perdevano quando la rata veniva sostituita | audit5 «301» | `worker/recurring.ts` |
| 302 | Corretto | Le categorie si abbinavano per nome senza guardare il tipo | audit5 «291 e 302» | `worker/backup.ts` |
| 303 | Corretto | Il blocco del ripristino contava le modifiche degli altri profili | web/offline «303» | `src/backup.ts` |
| 304 | Corretto | Nel file della coda il codice locale veniva prima del riferimento della banca | audit5 «289 e 304»: −160 € → −80 € | `worker/capture.ts` |
| 305 | Corretto | La prenotazione della ricevuta restava dopo «Sostituisci» | audit5 «305» | `worker/backup.ts`, `worker/capture.ts` |
| 306 | Corretto, senza prova automatica | La valuta si fissava al primo carattere, non all'apertura del modulo | da provare a mano; la funzione della valuta del modulo è già provata (web/filters «286») | `src/pages/Recurring.tsx` |
| 307 | Corretto | Il dettaglio mostrava e salvava il movimento di prima finché quello nuovo non arrivava | Chromium «307»: 35/40 → 60/35 | `src/pages/TxDetail.tsx` |

Fuori dall'elenco: il controllo Chromium del caso 225 dipendeva dai tempi e su GitHub è fallito. Ora ferma la sincronizzazione della pagina fino al tocco (`tests/e2e/audit-196.mjs`).

## Dati già alterati (prima della correzione)

Le correzioni valgono per i dati nuovi. Le scelte qui sotto spettano al proprietario: nessuna è automatica.

- **287**: rata e spesa vera entrambe presenti dopo un backup portato in un altro profilo. Si riconoscono dalle rate con `external_id` `rec:<id>:…` il cui id non è una ricorrente dell'account, con una spesa dello stesso negozio vicina. Da ora una rata del genere viene riconosciuta dal negozio se una sola ricorrente automatica corrisponde. Le coppie già doppie vanno tolte a mano.
- **288**: le rate saltate perché pagate da un altro conto non si ricreano da sole. Vanno aggiunte a mano.
- **289, 304**: rimborsi scartati come doppioni si rimandano dal telefono. I doppi addebiti con lo stesso RRN si trovano cercando il riferimento nei movimenti; va tolto uno dei due.
- **290, 291, 292, 294, 302**: conti doppi o uniti per errore e categorie fuse vanno separati a mano (Altro › Conti, Categorie).
- **295**: le rettifiche nate dall'ora sbagliata vanno controllate.
- **297, 298, 299, 300**: movimenti annullati registrati, segno invertito, ricevute perse e conto sbagliato vanno corretti nel dettaglio del movimento.
- **301**: le etichette della rata tolta restano nel database e si possono recuperare. La nota era stata sovrascritta.

## Da provare su un iPhone vero

- Comando v7: il passaggio dall'invio diretto al file della coda (304 è provato con le richieste del comando, non con Comandi).
- 306: con la valuta di visualizzazione in SGD aprire «Aggiungi una spesa ricorrente» mentre il cambio arriva. Scrivere 100 accanto a «EUR»: la rata deve essere 100 €.

## Tempi

Prove rapide 222 (1 s), integrazione 410 (2 min 33 s), Chromium 87 controlli (1 min 46 s), tipi e build pochi secondi.
