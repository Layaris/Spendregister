# Prova Android (MacroDroid) con l'emulatore: istruzioni per Codex

Queste istruzioni servono a un assistente (Codex o altro) che lavora sul PC del proprietario, dove gira l'emulatore Android.
Il contenitore cloud di Claude non può avviarlo (niente KVM). Leggi tutto prima di cominciare e rispondi in italiano.

## Cosa si vuole sapere

La cattura Android oggi è una macro MacroDroid che manda ogni notifica della banca a `/api/in/<token>` (formato 1,
`ledgy-md1`). Non è mai stata provata su un telefono vero e senza rete la spesa si perde. Il server legge già:

- **formato 2** (`ledgy-md2`): pacchetto, titolo, **codice unico**, **ora**, testo. Lo stesso codice reinviato non crea
  un secondo movimento (`shared/macrodroid.ts`).
- **file della coda** a `/api/in/<token>/batch?v=8`, lo stesso del comando iPhone (`shared/shortcutQueue.ts`):
  ```
  =====LEDGY=====
  ledgy-q1
  <codice unico>
  <ora ISO 8601 con fuso, es. 2026-12-03T10:15:00+08:00>
  <titolo della notifica>
  <testo della notifica, anche su più righe>
  ```
  La risposta ha `count` solo se ogni spesa del file è stata presa in carico; con `v=8` ha anche `ok`, `refs` (codici
  presi) e `keep` (il testo delle spese da lasciare nel file). Con un pezzo illeggibile risponde `partial` e lo rimette in `keep`.

Lo scopo è costruire in MacroDroid una macro che usi formato 2 e coda, provarla nei casi sotto e riportare i risultati.
Con il risultato Claude aggiornerà la macro distribuita da Ledgy.

## Regole

- Solo il Worker locale e dati inventati. **Mai** l'indirizzo pubblicato, mai un token o un account veri.
- Non cambiare il codice in `worker/`, `shared/`, `src/`, `migrations/`. Se trovi un errore del server, descrivilo nel
  report con il modo per riprodurlo: lo correggerà Claude.
- Nessun push su `claude/friendly-johnson-c89c0f` né su `main` (pubblicano in produzione). Se vuoi salvare file, usa un
  branch tuo e non aprire PR verso quei branch.
- Niente APK/IPA di Ledgy. MacroDroid si installa dal Play Store dell'emulatore o dal sito ufficiale, mai da siti mirror.
- Non mettere nel report token, cookie o indirizzi completi con il token (scrivi `<token>`).

## 1. Preparazione

1. Clona `Layaris/Spendregister`, branch `claude/project-thread-wr0ggo` (PR #5). Annota il commit (`git rev-parse --short HEAD`).
2. `npm ci`, poi `npm run db:migrate:local` e `npm run build`.
3. Avvia il Worker con cambi fissi (senza, gli importi in IDR non hanno controvalore):
   ```
   npx wrangler dev --port 8787 --var FX_FIXED:IDR:0.00005,SGD:0.7,USD:0.9,AED:0.25
   ```
4. Android Studio: crea un AVD con immagine **Google Play** (Android 13 o 14, x86_64), avvialo. Poi
   `adb reverse tcp:8787 tcp:8787` e `adb reverse tcp:8788 tcp:8788`: così nell'emulatore `http://localhost:8787` è il Worker del PC.
5. Installa MacroDroid dal Play Store dell'emulatore. Concedi: accesso alle notifiche, esclusione dall'ottimizzazione
   della batteria, accesso ai file (per la coda).
6. Sul PC apri `http://localhost:8787` (non 127.0.0.1: il cookie è `Secure`), entra come ospite, crea un conto in EUR
   con saldo iniziale 100 €. In Altro › Cattura aggiungi un telefono Android con MacroDroid e scarica `Ledgy.macro`.
7. Proxy che perde la risposta (serve alla prova A4). Salvalo **fuori dal repo**, ad esempio `~/ledgy-prove/proxy.mjs`:
   ```js
   // Inoltra a :8787. Con il file ./perdi presente, il server riceve e registra la richiesta,
   // ma la risposta non arriva al telefono (connessione chiusa).
   import http from 'node:http';
   import fs from 'node:fs';
   http.createServer((req, res) => {
     const up = http.request({ host: '127.0.0.1', port: 8787, path: req.url, method: req.method, headers: req.headers }, (r) => {
       if (fs.existsSync(new URL('./perdi', import.meta.url))) { r.resume(); r.on('end', () => req.socket.destroy()); return; }
       res.writeHead(r.statusCode, r.headers); r.pipe(res);
     });
     req.pipe(up);
   }).listen(8788, () => console.log('proxy su :8788'));
   ```
   Avvialo con `node ~/ledgy-prove/proxy.mjs`. Nelle prove che lo usano la macro punta a `http://localhost:8788/api/in/<token>`.

### Notifiche di prova

L'emulatore non ha app di banca: usa le notifiche della shell e aggiungi **Shell** (`com.android.shell`) alle app del
trigger della macro.
```
adb shell cmd notification post -t "Revolut" ledgy1 "Paid 15.00 EUR at Bar Molo"
```
Il tag (`ledgy1`) deve cambiare a ogni notifica, altrimenti Android aggiorna la stessa notifica e il trigger può non partire.
Per importi diversi cambia solo il numero e il negozio.

### Come controllare il risultato

- Nell'app: Movimenti (importo, ora, negozio, quante volte compare) e saldo del conto.
- Altro › Cattura › «Ultime richieste dal telefono»: ora, percorso (`notifica` o `batch`), versione, stato, risposta.
- Database locale (sola lettura):
  ```
  npx wrangler d1 execute ledgy --local --command "SELECT occurred_at, merchant, amount, status, review_reason FROM transactions ORDER BY occurred_utc"
  npx wrangler d1 execute ledgy --local --command "SELECT at, path, version, status, result FROM inbound_log ORDER BY at"
  npx wrangler d1 execute ledgy --local --command "SELECT COUNT(*) FROM inbound_queue"
  ```
- Il file della coda nell'emulatore: `adb shell cat <percorso del file>` prima e dopo ogni invio.

Gli importi sono in millesimi, con il segno negativo per le uscite: 15 € = `-15000`.

## 2. La macro da costruire

Parti da `Ledgy.macro` importata (formato 1) e provala così com'è (prova A1). Poi crea **«Ledgy spese md2»**:

1. **Trigger**: notifica ricevuta dalle app del trigger originale più Shell.
2. **Variabili locali**, calcolate una volta all'inizio: `ref` (codice unico: un numero casuale lungo o l'identificativo
   della notifica, più l'ora in millisecondi) e `ora` (data e ora ISO 8601 con fuso). Cerca i nomi dei testi magici nel
   menu «…» dei campi di testo e **annotali esattamente** nel report.
3. **Invio diretto**: richiesta HTTP POST `text/plain` a `/api/in/<token>` con il corpo
   `ledgy-md2`, `{not_app_package}`, `{not_title}`, `[ref]`, `[ora]`, `{notification}` (una riga ciascuno, i nomi veri dei
   testi magici al posto di questi). Attiva «Blocca le azioni successive finché non finisce» e salva il codice di risposta in una variabile.
4. **Se il codice non è 200** (o la richiesta va in errore): aggiungi la spesa in fondo al file della coda
   (`Ledgy-coda.txt` in una cartella di MacroDroid) nel formato `ledgy-q1` sopra, con gli **stessi** `ref` e `ora`.
5. **Svuotamento della coda**, in una seconda macro **«Ledgy coda»**: trigger «Connettività cambiata» (rete disponibile),
   più un orario fisso, più alla fine di ogni invio riuscito della prima macro. Legge il file. Se non è vuoto lo manda
   a `/api/in/<token>/batch?v=8` (POST `text/plain`). Se la risposta ha `"ok":"1"`, riscrive il file con il valore di `keep`.
   Se MacroDroid non riesce a leggere `keep` dal JSON, svuota il file solo se la risposta contiene `"count"`, come il comando v7.
   Con un errore o senza risposta il file non si tocca.

Se un passo non si può fare in MacroDroid (lettura del JSON, scrittura in coda del file, permessi), scrivilo nel report
con la schermata o il messaggio di errore, e prova la variante più vicina.

Esporta le macro finite (Esporta › file `.macro`) e allega i file al report, **dopo aver sostituito il token con
`<token>`**. Servono a Claude per i nomi esatti delle azioni e dei testi magici.

## 3. Prove

Prima di ogni prova annota il saldo e il numero di movimenti. Dopo ogni prova aspetta 10 secondi, poi controlla.
Ripeti ogni prova due volte: se i due esiti differiscono, segnalala come instabile.

| ID | Prova | Come | Atteso |
| --- | --- | --- | --- |
| A1 | Macro distribuita (formato 1), rete attiva | Importa `Ledgy.macro`, aggiungi Shell, manda «Paid 15.00 EUR at Bar Molo» | Un movimento da -15 €, saldo 85 €, registro: `notifica`, 200 |
| A2 | Formato 2, rete attiva | Macro md2, «Paid 9.00 EUR at Toko Satu» | Un movimento, ora uguale a quella della notifica, nessuna voce nel file |
| A3 | Senza rete (modalità aereo) | Modalità aereo nell'emulatore, notifica da 12 €, poi rete di nuovo attiva | Durante: voce nel file con `ref` e `ora`. Dopo: arriva una volta, con l'ora della notifica e non quella dell'invio; file vuoto; registro: `batch`, versione 8 |
| A4 | POST fallito con la rete attiva: server spento | Ferma `wrangler dev`, notifica da 7 €, riavvia il Worker, fai partire «Ledgy coda» | Voce nel file finché il server è giù, poi un movimento solo, file vuoto |
| A5 | Risposta persa (il server registra, il telefono no) | Macro verso `:8788`, crea `~/ledgy-prove/perdi`, notifica da 11 €, togli `perdi`, fai partire «Ledgy coda» | Il primo invio crea il movimento; la macro lo vede fallito e lo mette nel file; il reinvio dal file risponde `duplicate` (o `refs` con quel codice). **Un solo movimento**, nessuno «da rivedere» per doppione, file vuoto |
| A6 | Reinvio con la stessa identità | Copia dal registro (`sample`) il corpo md2 di A2 e rimandalo due volte dal PC: `curl -X POST -H 'content-type: text/plain' --data-binary @corpo.txt http://localhost:8787/api/in/<token>` | Un movimento; la seconda risposta è `duplicate` |
| A7 | Due automazioni insieme | Due notifiche a meno di 1 s (15 € e 9 €, tag diversi). Poi di nuovo, con una voce già nel file mentre «Ledgy coda» sta inviando | Due movimenti nel primo caso, saldo sceso di 24 €. Nel secondo caso ogni spesa una volta sola, nessuna voce persa dal file e nessuna tolta prima della risposta |
| A8 | Coda letta a metà | Con il server acceso, scrivi a mano nel file tre voci: una buona, una con `ledgy-q1` e senza testo, una buona. Fai partire «Ledgy coda» | Risposta `partial` con `refs` delle due buone; le due buone arrivano una volta; nel file resta **solo** la voce rovinata. Con la variante «svuota solo con count» il file resta intero e nessuna spesa si duplica al reinvio |
| A9 | Arretrati e categoria (ordine) | In modalità aereo manda 7 notifiche (importi 1-7 €, negozi diversi, uno sconosciuto come «Warung Xyz»), poi torna la rete e manda subito un'ottava notifica | L'ottava arriva subito con l'invio diretto. Le 7 arretrate arrivano tutte una volta, ciascuna con la sua ora e nell'ordine giusto: oltre 5 le più vecchie passano da `inbound_queue` e si registrano riaprendo l'app (deve tornare a 0). La categoria non blocca niente: il negozio sconosciuto resta «da rivedere», nessuna spesa manca per colpa della classificazione |
| A10 | Telefono bloccato e app chiusa | Schermo spento, MacroDroid chiuso dalle app recenti, notifica da 5 € con rete; poi la stessa prova senza rete | Con rete arriva subito. Senza rete la voce finisce nel file e parte al ritorno della rete senza sbloccare |
| A11 | Indirizzo revocato | In Altro › Cattura «Nuovo indirizzo», non aggiornare la macro, notifica da 3 € | Risposta 401, la voce resta nel file. Aggiornato l'indirizzo nella macro, parte una volta |

Per A3 prova anche, se l'emulatore lo permette, **Wi-Fi senza internet** (Wi-Fi acceso con `adb shell svc data disable`
e il PC staccato dalla rete, oppure server spento come in A4). Annota se MacroDroid vede la richiesta come fallita.

## 4. Report da restituire

Un unico file Markdown, `report-android-AAAA-MM-GG.md`, con queste sezioni nell'ordine. Daniele lo incolla nel thread o lo carica nel progetto.

1. **Ambiente**: sistema del PC, versione di Android Studio, immagine dell'AVD (API, Google Play sì/no), versione di
   MacroDroid (gratuita o pro), versione di wrangler, commit di Ledgy.
2. **Esiti**: una tabella con una riga per ID (A1-A11):
   `ID | Esito (PASSA / FALLISCE / NON FATTA / INSTABILE) | Movimenti attesi/ottenuti | Saldo atteso/ottenuto | Note`.
   «NON FATTA» sempre con il motivo.
3. **Prove** per ogni prova che non passa, e per A5, A7, A8, A9 anche se passano:
   - le righe di `inbound_log` di quella prova (`at, path, version, status, result`);
   - le righe di `transactions` (`occurred_at, merchant, amount, status, review_reason`);
   - il file della coda prima e dopo (`adb shell cat`);
   - il registro di MacroDroid (Registro di sistema › filtra «Ledgy») per quella prova.
4. **Testi magici**: il nome esatto per ora ISO con fuso, ora in millisecondi, numero casuale, identificativo della
   notifica, pacchetto, titolo e testo. Accanto, cosa hanno prodotto davvero in una richiesta (dal registro `sample`).
5. **Limiti di MacroDroid** incontrati: passi non possibili, permessi chiesti, differenze tra versione gratuita e pro.
6. **Macro esportate** in allegato (con `<token>` al posto del token): «Ledgy spese md2» e «Ledgy coda».
7. **Errori del server** trovati, ciascuno con i passi per riprodurlo e la risposta ricevuta.
8. **Cosa resta da provare su un telefono vero**: per esempio app di banca reali, Doze profondo dopo ore, risparmio
   energetico del produttore.
