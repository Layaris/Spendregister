# Come ripetere le prove contabili

Usare una copia di Ledgy del commit indicato in RAPPORTO.md, Node 24, Python 3.11 o successivo, Chromium locale e Playwright. Qui è stata usata la versione 1.62.1 di Playwright. Non servono dati veri, credenziali, dispositivi o servizi remoti. Le prove contengono dati sintetici e usano il server di sviluppo in locale. Si possono anche eseguire singolarmente. Su macchina lenta aumentare i timeout delle pagine o dei client.

## Worker locale

In una **copia di lavoro temporanea**, dalla radice di Ledgy con il lockfile del commit esaminato, preparare un D1 nuovo.

```bash
npm ci
npm run build
export WRANGLER_SEND_METRICS=false
export STATO="$(mktemp -d)"
node_modules/.bin/wrangler d1 migrations apply ledgy --local --persist-to "$STATO"
node_modules/.bin/wrangler dev --local --ip 127.0.0.1 --port 21101 --inspector-port 0 --persist-to "$STATO" \
  --var GUEST_LIMITS:20000,20000 --var FX_FIXED:USD:0.9,IDR:0.00005,SGD:0.7 \
  --var D1_ROWS:1 --var WRITE_BUDGET:3000000 --test-scheduled
```

Aprire un secondo terminale nella cartella `prove` di questo fascicolo. Installare Playwright fuori dal repo se manca. Impostare il percorso di Chromium secondo il proprio sistema.

```bash
export LEDGY_LOCAL=http://localhost:21101
export E2E_CHROMIUM=/usr/bin/chromium
export AUDIT_HTTP_TIMEOUT=120
# Solo se Playwright non è disponibile
export LIBRERIE="$(mktemp -d)"
npm install --prefix "$LIBRERIE" playwright@1.62.1
export NODE_PATH="$LIBRERIE/node_modules"
```

Le prove JS usano Chromium per l'export e l'import e il relativo contesto di sessione per le richieste locali. Per `rinnovi.cjs` l'orologio deve essere quello del Worker e il server va avviato con `--test-scheduled`. È preferibile un secondo D1 locale vuoto per le prove con ricorrenze, così il cron di test lavora esclusivamente sui profili di questa serie. Nella verifica sono stati usati i due server alle porte 21101 e 21121 con cartelle di stato diverse. Gli script Python usano la libreria standard.

```bash
node quote.cjs
python3 gemelle.py
python3 prelievi.py
node backup.cjs
node iniziali.cjs
node ritorno.cjs
node prelievo_ritorno.cjs
node rinnovi.cjs
python3 quadratura.py 700
python3 rettifiche.py
```

Gli script stampano righe JSON da confrontare con `esiti/`. Un codice di uscita 0 significa che lo scenario è arrivato alla fine. Per valutare una correzione confrontare gli importi attesi nel rapporto. Il test di quadratura invece fallisce direttamente se l'aritmetica indipendente diverge da saldi o statistiche. L'ordine delle righe con la stessa data può cambiare. I casi di dicembre usano date fisse per rendere confrontabili gli importi. Le ricorrenze usano la data locale UTC+8.

Per l'ispezione facoltativa degli identificativi contabili degli esempi locali di G6, arrestare il Worker di prova e indicare la sua cartella di stato.

```bash
python3 riscontro.py "$STATO"
```

Il controllo apre solo il database D1 locale in lettura. `same_origin` mostra origine, importo originale, importo della copia e numero di corrispondenze nello stesso profilo con un ID che contiene altri due suffissi. `automatic` riporta origine, importo, numero di suffissi dell'ID del movimento e del codice esterno e cardinalità per Palestra Aurora. `transfer_groups` include anche i movimenti cancellati logicamente nel test di eliminazione e mostra dimensione del gruppo, somma e cardinalità. Nel fascicolo i primi tre risultati provengono dal D1 dei rinnovi e dei giroconti e gli altri tre da quello delle rettifiche. I conteggi dipendono dal numero di ripetizioni.

### Reinvii contabili differiti

Eseguire su un D1 di prova attivo per almeno 31 minuti. Il tempo di attesa consente di superare una finestra di riconoscimento del Worker. Un tempo inferiore non riproduce G7. Le prove non richiedono l'emulatore. Viene simulato l'invio del testo da una sorgente con e senza campo facoltativo `ref`.

```bash
python3 reinvia.py 31
```

La variante con un solo istituto usa lo stesso tempo di attesa. Le due serie possono partire insieme.

```bash
python3 inattesa.py 31
```

Dopo le prove, a Worker spento, si possono verificare i totali degli archivi sintetici usando anche `python3 controllo_d1.py "$STATO"`. Nel risultato `discrepancies` misura le differenze tra la tabella aggregata e le somme dei movimenti. `orphaned_recurring` conta le rate attive senza la corrispondente ricorrenza identificata dal codice esterno. Il totale delle righe nel fascicolo include anche le ripetizioni preliminari. I due indici 0 e 1 corrispondono rispettivamente alle porte 21101 e 21121.
