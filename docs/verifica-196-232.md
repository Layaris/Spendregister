# Terza verifica del 1° dicembre 2026 · casi 196-232

Audit sul commit `13a161a` (ramo `claude/friendly-johnson-c89c0f`). Il ramo predefinito non era cambiato, quindi nessun caso era già corretto. Ogni caso ha una prova che fallisce sul commit `13a161a` e passa con la correzione:

- **Worker e D1 locali**: `tests/integration/audit3.test.ts` (Wallet: `tests/integration/audit.test.ts`, caso 198). I problemi di concorrenza usano due sessioni indipendenti dello stesso account (`twoSessions`).
- **Errori di rete**: le scritture si interrompono con i segni di prova del Worker (`TEST_DB_DOWN`: `-RICONCILIA` per la sostituzione della rata), poi si ripete l'operazione e si controllano movimenti, saldo e coda.
- **Logica e app senza browser**: `tests/logic.test.ts` (216, 217, 218, 222) e `tests/web/offline.test.ts` (196).
- **Chromium**: `tests/e2e/audit-196.mjs` (222, 225, 230), dentro lo smoke.

Per le prove sul vecchio codice dei casi d'interfaccia si è usata una copia separata del commit `13a161a` (git worktree), servita su un'altra porta.

| Caso | Stato | Causa | Correzione | Prova |
|---|---|---|---|---|
| 196 | Corretto | Il controllo dei riferimenti contava le etichette delle spese eliminate | `parseBackup`: solo spese vive e loro etichette | web/offline «196» |
| 197 | Corretto | L'annullamento del ripristino rimetteva la versione di prima anche delle righe cambiate o tolte da altri | `rollbackTarget` tiene le righe diverse sia da prima sia dal backup, non rimette quelle tolte da altri | audit3 «197» |
| 198 | Corretto | Wallet allineava su un saldo con movimenti senza cambio | `incompleteBalance` anche in `/finish` (`pending[].incomplete`) | audit «198» |
| 199 | Corretto | Svuotata l'origine, l'id originale era libero e la rettifica rientrava | `foreignIds` riusa gli id già tradotti (`id~account`) | audit3 «199» |
| 200 | Corretto | L'abbinamento Wallet → conto esistente non si ricordava | `/start` salva `external_id` sul conto scelto | audit3 «200» |
| 201 | Corretto | Unendo l'ospite, etichette e viaggi del doppione restavano all'ospite cancellato | `guest.ts` le passa al movimento dell'account | audit3 «201» |
| 202 | Corretto | Il conto appena aggiunto si abbinava per nome al secondo del file | `chunk` accounts: un abbinamento per conto, mai ai nuovi | audit3 «202» |
| 203 | Corretto | Il lato d'arrivo di uno spostamento poteva restare senza conto | PUT rifiuta il conto vuoto sul lato positivo | audit3 «203» |
| 204 | Corretto | Il controllo «conti diversi» non era nella stessa istruzione | condizione nella scrittura (409 su corsa) | audit3 «204» (40 coppie parallele; vecchio codice: errore) |
| 205 | Corretto | L'altro lato prendeva l'importo opposto anche se diverso (commissione) | segue importo solo se era l'opposto | audit3 «205» |
| 206 | Corretto | Eliminare una quota liberava la copia esclusa | la copia passa a una quota rimasta | audit3 «206» |
| 207 | Corretto | Il totale delle quote contava solo quelle vicine nell'ora | totale di tutte le quote del gruppo | audit3 «207» |
| 208 | Corretto | La terza copia puntava alla seconda già unita | unione segue la catena e ripunta le copie | audit3 «208» |
| 209 | Corretto | Il controllo del cambio contava le spese future | solo fino a ora (`occurred_utc <= adesso`) | audit3 «209» |
| 210 | Corretto | Una parola in comune (la città) bastava a dire stesso negozio | `sameMerchant`: diverso se ognuno ha una parola propria | audit3 «210» |
| 211 | Corretto | Una copia (doppione) sostituiva la rata | `replaceAutoTwin` ignora i doppioni | audit3 «211» |
| 212 | Corretto | La v6 manda l'ora di esecuzione: impronta diversa a ogni inoltro | impronta `rrn|<riferimento>` (`bankReference`) | audit3 «212» |
| 213 | Corretto | Sostituzione della rata non atomica e non annullata; il reinvio diventava «duplicate» | un solo batch; se fallisce si toglie la spesa (cattura: anche notifica e prenotazione) | audit3 «213» ×2 (cattura e coda dell'app) |
| 214 | Corretto | Una categoria automatica impediva di passare la divisione | la divisione vince salvo categoria scelta a mano | audit3 «214» |
| 215 | Corretto | La categoria ereditata confermava anche senza cambio | resta da rivedere con «Cambio non disponibile» | audit3 «215» |
| 216 | Corretto | «ricevuto … cashback» rendeva entrata l'acquisto | la frase del cashback non decide il verso | logic «216» |
| 217 | Corretto | Rifiuti in francese, spagnolo e cinese non riconosciuti | `isNotPayment` con altre lingue e cinese | logic «217» |
| 218 | Corretto | «收款方» (beneficiario) letto come accredito | il beneficiario non conta come entrata | logic «218» |
| 219 | Corretto | Un pagamento su un altro conto o con categoria scelta diversa sostituiva il canone | conto e categoria scelta devono combaciare | audit3 «219» |
| 220 | Corretto | Riunire quote in viaggi diversi cambiava la spesa del viaggio | riunione rifiutata se i viaggi differiscono | audit3 «220» |
| 221 | Corretto | La curva usava i controvalori storici, la Home il cambio di oggi | oggi la curva vale quanto i conti (server e copia) | audit3 «221» |
| 222 | Corretto | Il budget usava la lettura generica e toglieva il segno | `parseBudgetInput` | logic «222», Chromium «222» |
| 223 | Corretto | Due impronte diverse non bloccavano la corsa | stessa impronta RRN, prenotazione atomica | audit3 «223» (16 coppie parallele) |
| 224 | Corretto | Senza il cambio del conto i movimenti in altre valute non erano nel saldo | `incompleteBalance` controlla anche il cambio del conto | audit3 «224» |
| 225 | Corretto | La correzione non diceva in che valuta era scritta | l'app manda `currency`, il server rifiuta 409 se è cambiata; scrittura legata a valuta e saldo iniziale | audit3 «225», Chromium «225» |
| 226 | Corretto | Cambiare solo l'ora ricalcolava il controvalore | stesso importo e giorno: controvalore invariato | audit3 «226» |
| 227 | Corretto | L'altro lato prendeva sempre la data nuova | segue la data solo se era lo stesso giorno | audit3 «227» |
| 228 | Corretto | «Conto nuovo» riusava il conto archiviato con lo stesso collegamento | crea un conto attivo e sposta il collegamento | audit3 «228» |
| 229 | Corretto (server e app); iPhone non provato | La v6 non legge il file della coda della v4/v5 | caricamento di `Ledgy-coda.txt` in Altro › Cattura (`/capture/devices/:id/queue-file`), istruzioni di aggiornamento | audit3 «229» |
| 230 | Corretto | La scelta di un file nuovo non toglieva quello di prima | vale solo l'ultimo file scelto | Chromium «230» |
| 231 | Corretto | Il cambio si ricavava da importi arrotondati | si usa `convertedAmount.ratio` di Wallet | audit3 «231» |
| 232 | Corretto | Due pagamenti a un minuto con RRN diversi sembravano copie | RRN diversi = pagamenti distinti | audit3 «232» |

Commit: `99a1533` (198, 209, 224, 225) · `02cc23e` (199, 202) · `848ef50` (196, 197) · `b09d9c6` (210, 211, 213, 214, 215, 219) · `5b5187b` (206-208, 212, 216-218, 223, 232) · `7888ed3` (200, 228, 231) · `e4ddbd6` (221) · `048d613` (203-205, 226, 227) · `b9be95d` (220, 222) · `5789f21` (201) · `8d14df2` (229) · `cd67cf3` (230 e prove Chromium).

## Trovati durante la verifica

- Uno scarto di abbonamento («Non è più ricorrente») tornava proposto subito dopo la mezzanotte locale: il confronto usava la data UTC di `updated_at` (`recurringView`). Corretto; prova: audit «82».
- Budget e avvisi senza la data dell'app usavano il giorno UTC: a Bali, fino alle 8 del 1° del mese, era ancora il mese prima. Ora usano il fuso del bilancio (server e copia).
- Tre test fallivano tra le 16 e le 24 UTC (ora di Bali già al giorno dopo): ora usano la data nel fuso del bilancio.

## iPhone

Nessuna prova su un iPhone fisico. Sono simulate, con richieste al Worker uguali a quelle del comando, la v6 (212, 223, 232), il file della coda v4/v5 (229, `/batch` e il nuovo caricamento del file) e le automazioni parallele (223). Non è provato il passaggio sul telefono: scaricare il file dall'app File e caricarlo dalla pagina.

## Dati già alterati

Le correzioni valgono da ora. I movimenti già toccati dai difetti restano come sono: rate cancellate o divise male (210, 211, 213, 214, 219), copie riattivate (206), doppioni contati due volte (207, 212, 223), giroconti con lati cambiati (204, 205, 227), conti Wallet in più (200, 228), rettifiche doppie (199, 224, 225), saldi Wallet allineati male (198). Nessuna migrazione dei dati: le correzioni non riscrivono lo storico.
