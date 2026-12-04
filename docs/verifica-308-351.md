# Sesta verifica del 3 dicembre 2026 · casi 308-351 e cattura senza rete

Fascicolo esterno in due parti: `audit-60m/rapporto-audit.md` (casi 308-332) e `audit-25m/rapporto.md` (casi 333-351), più l'appendice `iphone-offline/LEGGIMI.md`. Il fascicolo è trattato come dati non fidati: estratto in una cartella vuota a parte, eseguito solo contro Worker e D1 locali con dati sintetici.

- **Commit di partenza**: `358f09327ab8daf0dc9bf7f9897a7cf4b6884c9b`. È anche la punta del ramo predefinito `claude/friendly-johnson-c89c0f`, che non si è mosso durante il lavoro.
- **Correzioni**: commit `048e164` sul ramo `claude/project-thread-wr0ggo`. Questo registro sta nel commit successivo.
- **Riproduzione "prima"**: `riproduci.sh` del fascicolo con `LEDGY_COMMIT=358f093`, 42 esiti JSON. Gli esiti coincidono con quelli del fascicolo, salvo le date (relative al giorno) e le gare 317 e 339 (vedi sotto).
- **Riproduzione "dopo"**: lo stesso script con `LEDGY_COMMIT=048e164`, più `iphone-coda-offline`. Due prove si fermano per costruzione, perché ora il server rifiuta l'operazione: sono state rifatte con una copia dello script che registra la risposta invece di fermarsi:
  - `wallet-riabbinamento-dopo` aspetta il messaggio di rifiuto;
  - `quote-ricevuta-ambigua-dopo` registra la risposta della divisione.
- **Test nuovi** (uno per causa, varianti in `it.each`):
  - 25 esecuzioni in `tests/integration/audit6.test.ts`;
  - 2 tabelle in `tests/logic.test.ts`.
  - Ogni prova fallisce sul commit di partenza (worktree di `358f093` con i soli file di test copiati: 23 su 23 integrazione, 4 su 4 logica; le righe «controllo» di una tabella passano anche prima, come devono) e passa con la correzione.
- **Suite complete**: tipi verdi, 267 test unitari, 443 di integrazione. Smoke Chromium: 89 controlli passati. Passano anche `audit-287`, `audit-offline`, `assistant-clear` e `audit-detail`. Le regressioni 287-307 (`audit5.test.ts`, `audit-287.mjs`) sono ripetute in queste suite.

## Tabella dei 44 casi

«Prima» e «dopo» sono i valori letti negli esiti JSON del fascicolo (importi in €), non il solo codice d'uscita.

| Caso | Su 358f093 | Prima (riproduci) | Dopo (riproduci) | Atteso | Correzione | Test |
|---|---|---|---|---|---|---|
| 308 | Presente | Avviso «in attesa», poi ricevuta: `duplicate`, nessun movimento, saldo 500 | `review`, un movimento −80, saldo 420 (anche «rifiutato poi contabilizzato») | Una spesa da 80 | `worker/capture.ts` (`bankVariant`: seconda prenotazione `rrn|rif|valuta|importo`) | audit6 «308» |
| 309 | Presente | Stesso codice in due banche: 35 + `duplicate`, saldo 465 | `created`, `created`: 35 e 12, saldo 453 | Due spese | `worker/capture.ts` | audit6 «309» (con il reinvio della stessa ricevuta che resta una) |
| 310 | Presente | Saldo prima della spesa: −800 CNY | −30 CNY in tutte e tre le varianti | −30 | `shared/notification.ts` (saldo 余额, totale 消费金额, negozio 商户) | logic «310» |
| 311 | Presente | «Masuk ke aplikasi» rendeva entrata +125.000 IDR | Spesa −125.000 IDR; l'accredito vero resta entrata | Spesa | `shared/notification.ts` (`LOGIN_HINT`) | logic «311» |
| 312 | Presente | Cambio destinazione: totale 200 (100 + 100) | Rifiuto con messaggio «… è già importato in “Uso corrente”…», totale 100 | Patrimonio non raddoppiato | `worker/wallet.ts` (409; il collegamento si sposta solo da un conto archiviato) | riproduci (UI Wallet finto) |
| 313 | Presente | Spesa retrodatata persa: 102 movimenti, saldo iniziale 920 | Seconda passata: 103 movimenti, carburante presente, saldo iniziale 1.000 | Come l'import stabile | `worker/wallet.ts` (`/page` con totale, `/prune`), `src/pages/WalletImport.tsx` (due passate) | riproduci (fornitore Wallet retrodatato) |
| 314 | Presente | Reinvio dopo «Svuota»: la spesa da 9 torna, saldo 491 | Nessun movimento, saldo 500 | Scartata | `worker/index.ts`, `worker/transactions.ts` (`WIPED_CLIENT`), `src/pages/More.tsx` | audit6 «314» |
| 315 | Presente | Il conto attivo finiva nell'omonimo archiviato | Conto attivo 480 separato; l'archiviato resta senza movimenti | Conto attivo distinto | `worker/guest.ts`, `worker/backup.ts` | audit6 «315» |
| 316 | Presente | «No» al rinnovo, poi cron: rata non registrata, saldo 460 | Rata registrata, saldo 420 | 420 | `worker/recurring.ts` (cron e `replaceAutoTwin` escludono i «No») | audit6 «316» |
| 317 | Non riprodotto qui | 8 coppie concorrenti: `[200, 409]`, rata 30 | Uguale, rata 30 | Una sola vince | `worker/recurring.ts` (scrittura condizionata `WHERE ? = 0 OR status <> 'confirmed'` e 409) | riproduci (gara: vedi «Prove instabili») |
| 318 | Presente | Si svuotava la chat durante il salvataggio | Svuota disattivo con salvataggi in corso; voci finali complete, saldo 400 | Nessuna perdita | `src/pages/Assistant.tsx` | riproduci (Chromium) |
| 319 | Presente | Rata di Casa «pagata» da un acquisto su Ufficio | `due` prima del cron, dopo cron Casa 450 / Ufficio 450 | 450 / 450 | `shared/recurring.ts`, `worker/recurring.ts` | audit6 «319 e 336» |
| 320 | Presente | Prima rata scaduta mostrata il mese dopo (1 gen) | `due`, 1 dic | 1 dic | `shared/recurring.ts` (`firstDue`) | audit6 «320» |
| 321 | Presente | Il «No» si perdeva col backup: 1 proposta | 0 proposte, decisione legata al movimento tradotto | 0 | `worker/backup.ts` (`rejected_tx` tradotti) | riproduci |
| 322 | Presente | Riunire quote TH/MY: tutto TH | Rifiuto 400, quote invariate (TH 60, MY 40) | Nessuna perdita del paese | `worker/transactions.ts` (unsplit) | riproduci |
| 323 | Presente | Dopo il ripristino la Home rimandava l'avviso chiuso | L'avviso del backup ricompare e resta (`ancoraChiusoNelProfilo` false) | Stato del backup | `src/pages/Home.tsx` | riproduci (Chromium) |
| 324 | Presente | «30 notifiche» su 36 | «36 notifiche, 36 salvate da sole» | 36 | `worker/capture.ts` (`/capture/summary`), `src/pages/Capture.tsx` | riproduci (Chromium) |
| 325 | Presente | Telefono appena collegato: «nessun segnale da oltre un giorno» | «In attesa del primo segnale…» | Nessun falso allarme | `src/pages/Capture.tsx` | riproduci (Chromium) |
| 326 | Presente | Quota da 40 senza icona dell'abbonamento: `[1, 0]` | `[1, 1]` | Entrambe | `src/pages/Recurring.tsx`, `src/pages/Movements.tsx` | riproduci (Chromium) |
| 327 | Presente | Due filtri «🇹🇭 Thailandia» | «Paese 🇹🇭 Thailandia» e «Valuta THB» | Nomi distinti | `src/pages/Movements.tsx` | riproduci (Chromium) |
| 328 | Presente | TH e MY: un viaggio solo (reinvio) | Due viaggi; il reinvio identico resta uno | Due | `worker/trips.ts` | audit6 «328» |
| 329 | Presente | Stessa ricevuta in due profili: −80 −80, saldo 340 (unione e backup) | −80 una volta, saldo 420; ricevute diverse restano −80 −80 | 420 | `worker/capture.ts` (`markReceiptTwins`), `worker/guest.ts`, `worker/backup.ts` | audit6 «329» (unione e backup) |
| 330 | Presente | La sincronizzazione ricaricava la bozza di regola | Nome, condizione e natura restano quelli scritti | Bozza intatta | `src/pages/Rules.tsx` | riproduci (Chromium) |
| 331 | Presente | Regola solo natura: 0 cambiati | 1 cambiato, natura `want`, categoria conservata | 1 | `worker/catalog.ts` | audit6 «331» |
| 332 | Presente | «Sostituisci» con file della versione precedente: «Ripristino incompleto: 5 movimenti mancano…», 6 movimenti rimasti | «Backup ripristinato», 5 movimenti = file, movimento del profilo tolto | Esattamente il file | `shared/restore.ts` (`translatorFor` per suffisso) | riproduci; l'annullamento non scatta più in questa prova (vedi «Da verificare») |
| 333 | Presente | Intero + quota: saldo 360 | Saldo 400, solo l'intero | 400 | `worker/backup.ts` | audit6 «333» |
| 334 | Presente | Rata divisa o annotata addebitata due volte | Saldo 400 in tutte le varianti (alias, nota, divisa, notifica v7) | 400 | `worker/recurring.ts` (`replaceAutoTwin`: nota e nome su tutte le quote) | riproduci |
| 335 | Presente | La ricevuta «Aurora Fibra» sostituiva la rata di «Aurora Fibra Studio» | La rata dell'altro contratto resta, saldo 412 | 412 | `worker/recurring.ts` (proprietario esatto) | audit6 «335» |
| 336 | Presente | «Conto principale»: rata saltata o cancellata | Casa 450 / Studio 450 prima e dopo il cron | 450 / 450 | `shared/recurring.ts`, `shared/local.ts`, `worker/recurring.ts` | audit6 «319 e 336» |
| 337 | Presente | Unione nomi: restava la proposta scartata, rata attiva cancellata, saldo 490 dopo cron | Resta la rata confermata (40 €, automatica), cron 450 | Rata attiva | `worker/merchants.ts` | audit6 «337» |
| 338 | Presente | Solo l'ora: +70 → +65 (Arrivo B 170 → 165) | −65 / +70, B 170 | Due cambi | `worker/transactions.ts` | audit6 «338» |
| 339 | Non riprodotto qui | 8 coppie: 0 errate (nel fascicolo 2/8 e 5/8) | 8 coppie: 0 errate | Copia recuperata | `worker/transactions.ts` (quota rimasta scelta nella stessa scrittura) | audit6 «339» (6 ricevute, fallisce su 358f093) |
| 340 | Presente | Seconda quota già «Elimina davvero»: saldo 440 | Seconda quota chiede la conferma, saldo 400 | 400 | `src/pages/TxDetail.tsx` | riproduci (Chromium) |
| 341 | Presente | Categoria confermata: conto approvato, stato `confirmed` | `review`, motivo del conto archiviato, A 440 / B 500 | Resta da rivedere | `worker/transactions.ts` (conferma, conferma in blocco, ricategorizza, divisione) | audit6 «341» |
| 342 | Presente | Sostituzione della rata: paese e viaggio persi | Paese TH e viaggio 100 conservati | Conservati | `worker/recurring.ts` | riproduci |
| 343 | Presente | «Sì» dopo un «No»: alias permanente, rifiutata rinominata | Alias non permanente, rifiutata col suo nome | Nessuna unione | `worker/recurring.ts` | audit6 «343» |
| 344 | Presente | Modulo con Thailandia dopo «Nessuno»: SG → TH | Modulo «Nessuno», SG 13 | SG | `src/pages/Trips.tsx` | riproduci (Chromium) |
| 345 | Presente | Una spesa divisa: 3 spese e un soggiorno | 1 spesa, nessun soggiorno; 3 pagamenti veri: soggiorno | 1 | `shared/countries.ts` | audit6 «345» |
| 346 | Presente | Divisione: quote confermate; correzione: resta «Separatore ambiguo» | Divisione rifiutata 400 (resta da rivedere); correzione 1,23 e conferma: `confirmed` | Decisione sull'importo | `worker/transactions.ts` | audit6 «346» |
| 347 | Presente | Campione della carta sulla spesa riunita o su riga tolta | Campione tolto (`null`), stima 5% conservata | Nessun campione invalido | `worker/transactions.ts` (unsplit) | audit6 «347» (quota 1 e 2) |
| 348 | Presente | Rimborso Spotify in Streaming (uscita); gruppo spento ancora usato | Entrata senza categoria di uscita; gruppo spento non usato | Categoria attiva e del tipo | `worker/transactions.ts` (`classify`: `usableCategory` anche per le predefinite) | audit6 «348» |
| 349 | Presente | Separare «%20» toglieva «emporio isola» | Toglie «emporio%20isola», l'altro resta | Quella scelta | `worker/merchants.ts` | audit6 «349» |
| 350 | Presente | In coda «Prima correzione temporanea», salvata sul server | Coda vuota, server «Nota originale» | Originale | `src/pages/TxDetail.tsx`, `src/outbox.ts` (`dropEditField`) | riproduci (Chromium) |
| 351 | Presente | Minuti corretti da Londra: 00:35 UTC | 00:35 +08:00 (16:35 UTC del 19) | +08:00 | `src/pages/Add.tsx` (`movedOccurredAt`) | riproduci (Chromium) |

## Cattura iPhone senza rete (appendice)

**Stato del comando firmato.** `public/ledgy.shortcut` è la versione 7 firmata (sha256 `ab9427c2…e444499`, invariato). `SHORTCUT_VERSION` resta 7. Il generatore produce ancora la 7 di base, quindi file firmato, generatore e indicatore in Cattura coincidono.

**Server** (`worker/capture.ts`, `shared/shortcutQueue.ts`):

- Stessa identità su invio diretto e coda. Il diretto con `ref` e la coda con lo stesso `ref` danno un movimento solo: nell'esito `stessa-ref` due risposte `duplicate`, saldo 85.
- Una consegna dello stesso codice ancora in corso risponde `in_flight`. Non conta come presa in carico, perché può ancora fallire e liberare la prenotazione.
- `/batch` per i comandi v5-v7 manda `count` solo se ogni spesa del file è registrata o messa in `inbound_queue`. Un file con un pezzo illeggibile o una consegna in corso non riceve `count`, quindi resta sul telefono e i reinvii non duplicano grazie al codice.
- Una spesa con il segno giusto e il testo ma senza codice prende un codice stabile dal suo testo (`auto-…`). Nell'esito `misto` ora risultano 2 movimenti invece di 1, quindi non si perde.
- Con `v=8` la risposta porta `ok`, `refs` (i codici presi in carico) e `keep` (il testo originale delle spese da tenere, illeggibili comprese).

**Prototipo v8** (non firmato, non distribuito). Si genera con `python3 tools/shortcut/build_shortcut.py <cartella> --v8`; la variante con scrittura prima dell'invio usa in più `--scrivi-prima`.

- Codice e ora presi una volta all'ingresso e usati nell'invio diretto, nel file e in ogni reinvio.
- Senza nessuna rete la spesa va nel file, come nella 7.
- Dopo l'invio diretto il comando manda prima gli arretrati (`/batch?v=8`) e solo dopo chiede ad Apple Intelligence. Traccia: azione 38 `batch` prima della 49 `askllm`.
- Il file si riscrive sostituendo il testo mandato con `keep`. Così una spesa aggiunta da un'altra esecuzione nel frattempo resta.
- La variante `--scrivi-prima` aggiunge la spesa al file **prima** dell'invio diretto, all'azione 32. Copre il Wi-Fi senza internet, ma è la scrittura obbligatoria che nelle v4/v5 fermava le automazioni a telefono bloccato. Non va distribuita prima della prova 1 della scheda qui sotto.

**Confronto con i casi precedenti.**

- 188: un file troppo grande o letto a metà non riceve mai `count`.
- 304: il riferimento della banca vale più del codice della coda.
- 308 e 309: lo stato della ricevuta e i codici uguali fra banche passano dalla seconda prenotazione, che vale anche per la coda.

**Limiti rimasti.** Senza scrittura prima dell'invio, un Wi-Fi senza internet perde ancora la spesa di quella notifica, come nella 7. Resta poi una finestra fra la seconda lettura del file e la sua riscrittura: una spesa aggiunta proprio in quell'istante da un'altra automazione si perderebbe. È più stretta della 7 ma non è chiusa, perché Comandi non ha scritture atomiche.

### Scheda di prova su iPhone (da fare: nessun iPhone disponibile qui)

Annota versione di iOS, comando installato e automazione usata. Usa un profilo dimostrativo con un conto da 100 €.

1. **Scrittura a telefono bloccato** (decide se `--scrivi-prima` si può distribuire). Installa la variante e blocca il telefono dopo il primo sblocco. Fai partire l'automazione con una notifica di prova. In `Ledgy-coda.txt` deve comparire la voce e la spesa deve arrivare una volta. Ripeti prima del primo sblocco dopo un riavvio e annota l'esito a parte.
2. **Rete regolare, telefono bloccato.** Spesa da 15 €: saldo 85 €, una volta, nessuna notifica mostrata.
3. **Modalità aereo**, poi separatamente **Wi-Fi senza internet** e **dati cellulari spenti**. La voce resta nel file. Riattivata la rete, al primo avvio arriva una volta con l'ora della cattura. Con la v8 senza `--scrivi-prima` il caso «Wi-Fi senza internet» resta scoperto.
4. **Risposta persa.** Interrompi la rete subito dopo l'invio (ad esempio con un proxy che chiude la risposta). Il reinvio dalla coda dà `duplicate`, la voce sparisce dal file, resta un movimento solo e nessuna revisione.
5. **Due notifiche ravvicinate** (15 € e 9 €, la seconda durante l'invio della prima): saldo 76 €, entrambi i codici nel registro «Ultime richieste dal telefono», nessuna voce tolta in anticipo.
6. **Apple Intelligence non disponibile, file con una voce rovinata, indirizzo revocato.** Gli arretrati partono lo stesso. La voce rovinata resta nel file. Con l'indirizzo revocato (401) il file resta intero e riparte dopo «Nuovo indirizzo».

Dopo le prove: firma con HubSign la variante scelta, sostituisci `public/ledgy.shortcut` e porta `VERSION`/`SHORTCUT_VERSION` a 8 nello stesso commit.

## Android (MacroDroid)

**L'emulatore non si può avviare qui.** Il contenitore cloud non ha `/dev/kvm` né le estensioni di virtualizzazione della CPU (vmx/svm), e il proxy rifiuta `dl.google.com` (403), da cui si scaricano SDK e immagini di sistema. Le prove Android restano da fare su un telefono o su un PC con Android Studio.

**Server.** `parseMacroBody` legge anche il formato 2 (`ledgy-md2`), che ha in più codice e ora dopo il titolo. Così i reinvii di MacroDroid non duplicano, come la v8. Un testo magico non sostituito (`{…}` o `[…]`) si ignora, quindi una macro sbagliata si comporta come il formato 1 e non usa mai lo stesso codice per tutte le spese. Prova: logic «macro formato 2».

**Macro distribuita (4 dic 2026).** Dopo la prova di Codex sull'emulatore (report del 3 dic, A1-A11) Altro › Cattura genera le sue due macro MD2 al posto della macro unica del formato 1 (`buildMacros`, modelli in `shared/macrodroid-md2/`). Analisi dei punti aperti: A5, la notifica da 11 € non è mai arrivata al listener (MacroDroid bloccato e chiuso da Android alle 17:34:12), non è un difetto delle macro; A9, l'ordine 7, 1-6, 8 è giusto, perché la 7 è arrivata al Worker prima che l'8 fosse pubblicata e il file 8 è comparso dopo l'invio della 6. Restano da provare su un telefono vero installazione, primo invio e chiusura di MacroDroid da parte di Android.

### Piano di prova Android

Le istruzioni date a Codex per la prova sull'emulatore (preparazione, prove A1-A11, report) erano in `docs/prova-android-codex.md`, tolto il 4 dic 2026 dopo la prova: restano nella storia di git.

1. Importa `Ledgy.macro` da Altro › Cattura e verifica che la notifica di prova arrivi come movimento. Questo controllo non è mai stato fatto su un telefono vero.
2. Nel menu «…» dell'azione HTTP annota i testi magici per data e ora (ISO) e per un numero casuale o l'identificativo della notifica. Poi cambia il corpo in `ledgy-md2`, pacchetto, titolo, codice, ora, testo.
3. Ripeti la stessa notifica due volte (stesso codice): un movimento solo.
4. Senza rete: la richiesta HTTP di MacroDroid fallisce. Aggiungi all'azione «Blocca le azioni successive finché non finisce» e salva il codice di risposta. Se non è 200, scrivi la richiesta in un file con «Scrivi su file» e rimandala con un trigger «Connettività cambiata». Verifica che la spesa arrivi una volta.
5. Risparmio energetico e app chiusa: con MacroDroid escluso dall'ottimizzazione della batteria, la notifica arriva anche a schermo spento.

## Problemi d'ambiente

- Emulatore Android impossibile (vedi sopra).
- Le prove d'integrazione usano la porta 8799: due esecuzioni insieme si bloccano a vicenda («porta già occupata»).
- Lo smoke Chromium ha bisogno dei cambi fissi (`--var FX_FIXED:…`): senza, la Grab non entra nella fascia «chiedimi» e lo smoke si ferma su «Ristoranti».
- `riproduci.sh` si ferma alla prima prova fallita. Per il «dopo» si è usata una copia che continua e annota `PROVA FALLITA`.

## Prove instabili

- **317**: due «Aggiungi» simultanei. In questo ambiente le due richieste arrivano in ordine anche sul codice di partenza (8 coppie su 8 `[200, 409]`). La gara del fascicolo non si riproduce, quindi non c'è una prova automatica che fallisca prima. La correzione rende la scrittura condizionata nel database.
- **339**: con 2 ricevute la gara non si riproduce. Con 6 ricevute e 12 eliminazioni parallele fallisce su `358f093` e passa ora (audit6 «339»).

## Da verificare su un dispositivo o con il proprietario

- iPhone: scheda sopra (prove 1-6), firma della v8.
- Android: piano sopra.
- 332, annullamento: con la correzione il ripristino riesce, quindi l'annullamento non scatta più nella prova del fascicolo. Il percorso di annullamento resta coperto dalle prove precedenti (`restoreGaps`, `rollbackTarget`), ma non è stato rifatto con il file della versione precedente.
- 312: ora l'app rifiuta il cambio di destinazione con un messaggio. Se il proprietario preferisce spostare il collegamento al nuovo conto e lasciare il vecchio senza allineamento, è una scelta da fare.

## Dati già danneggiati

`tools/verifica/controlli-308-351.sql` contiene solo `SELECT`, quindi si può eseguire e ripetere senza effetti. Elenca:

- ricevute contate due volte dopo un'unione (329);
- copie che puntano a quote tolte (339);
- ricevute vere scartate come `duplicate` senza movimento (308);
- campioni della carta su righe tolte (347);
- nomi uniti che hanno perso l'abbonamento attivo (337);
- spese confermate su conti archiviati (341, da leggere a mano: comprende spese vecchie legittime);
- divisioni nate da importi ambigui (346).

Nessuna migrazione né riparazione è inclusa. Si decide dopo aver letto i risultati, con un punto di ripristino di D1 (Time Travel) preso prima.
