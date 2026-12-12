# Seconda sessione del 12 dicembre · Come ripetere le prove

Il riferimento è `8357b6288bbb113bbc552f5c327dd515c041af04`. Usare una copia di lavoro senza modifiche e un D1 locale **nuovo**. Tutti gli esempi usano profili creati al momento. Gli importi grezzi nei verbali sono in millesimi, perciò −45.000 vale −45 €. Gli script leggono le risposte del Worker o lo stato finale della pagina. I casi di anomalia registrano entrambi gli esiti per il confronto, quindi il semplice completamento del programma non implica che il comportamento sia corretto.

Occorrono Node 24, Python 3.11+, Chromium e Playwright. Eseguire i comandi dalla radice del clone. Se il fascicolo è stato estratto altrove, impostare `PROVE` sulla cartella che contiene gli script. Includere i tre terminali nello stesso ambiente locale.

## 1. Simulatore Wallet

```bash
export PROVE="$PWD/docs/audit-temporaneo-2026-12-12/secondo/prova"
python3 "$PROVE/wallet_locale.py"
```

Ascolta solo su 127.0.0.1 alla porta 21346. Le risposte sono generate in memoria. I nomi degli scenari sostituiscono interamente la chiave del servizio. Non inserire credenziali o dati di Wallet.

## 2. Worker e D1

```bash
npm ci
npm run build
export WRANGLER_SEND_METRICS=false
export STATO="$(mktemp -d)"
node_modules/.bin/wrangler d1 migrations apply ledgy --local --persist-to "$STATO"
node_modules/.bin/wrangler dev --local --ip 127.0.0.1 --port 21345 --inspector-port 0 --persist-to "$STATO" \
  --var GUEST_LIMITS:20000,20000 --var FX_FIXED:USD:0.9,SGD:0.7,IDR:0.00005 \
  --var WALLET_API:http://127.0.0.1:21346 --var WRITE_BUDGET:3000000 --test-scheduled
```

Il cambio CHF è intenzionalmente assente dal fornitore locale. Dove la singola riga Wallet lo comprende, il Worker conosce comunque il cambio di quel lato del giroconto. Servono sia la variabile WALLET_API locale sia il simulatore per gli script Wallet e cambio.

## 3. Prove

```bash
export PROVE="$PWD/docs/audit-temporaneo-2026-12-12/secondo/prova"
export LEDGY_LOCAL=http://localhost:21345
export AUDIT_HTTP_TIMEOUT=90
export E2E_CHROMIUM=/usr/bin/chromium
# Solo se Playwright non è già disponibile
export LIBRERIE="$(mktemp -d)"
npm install --prefix "$LIBRERIE" playwright@1.62.1
export NODE_PATH="$LIBRERIE/node_modules"
python3 "$PROVE/abbonamenti.py"
python3 "$PROVE/wallet_profili.py"
python3 "$PROVE/cambio.py"
python3 "$PROVE/wallet_quote.py"
python3 "$PROVE/wallet_legami.py"
python3 "$PROVE/rata_divisa.py"
node "$PROVE/sincro.cjs"
node "$PROVE/wallet_ui.cjs"
node "$PROVE/coda_browser.cjs"
node "$PROVE/chiusura.cjs"
node "$PROVE/conferme_ui.cjs"
```

`abbonamenti.py`, `wallet_profili.py`, `rata_divisa.py` e `coda_browser.cjs` fanno partire il cron locale e usano il giorno di Bali. Evitare che la prova attraversi la mezzanotte locale. La prova di sincronizzazione carica il codice della copia locale con esbuild dalle dipendenze del clone. Le prove Chromium partono da un contesto pulito senza servizio in background del browser. Gli eventi di rete e le pause sono simulati, le scritture e le risposte di Ledgy sono reali salvo le richieste interrotte esplicitamente.

### Varianti rapide

- Per la sola sovrascrittura del nome del negozio, aggiungere `merchants` dopo `coda_browser.cjs`. Usare `edits` per le descrizioni o `tabs` per le due schede.
- Dopo `wallet_ui.cjs` si può indicare un solo scenario fra `interrotta`, `annullata`, `prezzo`, `scambio` e `sparita`.
- S5 è una corsa fra richieste, non sempre riproducibile. Ripetere se necessario e controllare che la sola presenza di due risposte 200 non venga classificata come errore quando entrambe indicano lo stesso conto.

## 4. Verifica facoltativa sul D1 delle prove

Chiudere il Worker e nel suo stesso terminale, lasciando `STATO` impostato sulla cartella temporanea di queste prove, eseguire quanto segue. La verifica usa solo le tabelle locali in lettura e stampa indicatori aggregati.

```bash
export PROVE="$PWD/docs/audit-temporaneo-2026-12-12/secondo/prova"
python3 "$PROVE/riscontri.py" "$STATO"
```

Usare un archivio nuovo per ogni giro completo. Gli indicatori `true` significano che è presente almeno un esempio della situazione descritta. Se si ripete la prova sullo stesso D1, i profili dei giri precedenti possono far comparire ancora quegli indicatori. L'assenza della situazione finale da sola non basta a dimostrare la correzione.

## Dove aggiungere le verifiche dopo la correzione

Per la suite permanente conviene estendere le prove già vicine al comportamento corretto. Gli script di questa cartella documentano la diagnosi. Non serve inserirli tutti nella pubblicazione automatica. I riferimenti seguenti partono dalla cartella `tests/` del commit esaminato.

| Scenari | Punto di partenza | Verifica minima proposta |
|---|---|---|
| S1 | `integration/audit3.test.ts:305`, `integration/audit5.test.ts:173` | Fra i due import fare Unisci. Verificare destinazione proposta e patrimonio dopo il secondo allineamento. |
| S2 | `integration/audit6.test.ts:67`, `integration/audit4.test.ts:244` | Archiviare il conto previsto. Confrontare il pagamento sul principale prima e dopo il cron, mantenendo il controllo del terzo conto. |
| S3 | `integration/audit6.test.ts:129`, `integration/audit3.test.ts:414` | Testare il cambio noto su un solo lato, con due giorni diversi. Verificare gli importi per conto, anche quando la somma netta appare invariata. |
| S4 | `integration/audit3.test.ts:315–335` | Dividere la riga fra import e pulizia. Verificare che non restino quote orfane e che il totale delle spese sia corretto prima dell'allineamento. |
| S5 | `integration/audit4.test.ts:82` | Usare due destinazioni esistenti, oltre al caso di due richieste per un conto nuovo. Dove possibile controllare l'ordine delle due scritture con una barriera di test, evitando cicli casuali lunghi. |
| S6 e S7 | `integration/audit2.test.ts:238`, `integration/audit3.test.ts:154–177` | Parametrizzare il rinnovo spostando l'ora di una quota e superando dieci quote. Verificare anche la fonte del pagamento e il prezzo effettivo. |
| S8 | `web/optimistic.test.ts:267`, `worker/routes.test.ts:780` | Tenere in attesa una promessa di invio e segnare la cancellazione prima di risolverla. Verificare il prossimo avvio e il caso della DELETE già accettata. |
| S9 | `web/offline.test.ts:276` | Due modifiche accodate, prima risposta sospesa. Salvare il valore nuovo della seconda e verificare che quello vecchio non esca più dalla coda. |
| S10 | `integration/wallet-fake.ts`, `src/pages/WalletImport.tsx` dalla radice | Simulare un arresto tra pagine. Verificare quali righe restano da importare quando si riapre lo stesso archivio. |
| S11 e S12 | `integration/wallet-fake.ts:93`, `integration/audit3.test.ts:315–335` | Confrontare il risultato con una lettura stabile della fonte finale. Verificare codici, importi e aperture oltre al saldo. |
