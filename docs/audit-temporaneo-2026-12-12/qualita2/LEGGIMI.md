# Ricerca dei movimenti e controllo della proposta Viaggi

**Ordine consigliato.** La patch `ricerca.patch` si valuta da sola. Per Viaggi usare prima [ottimizzazione/qualita.patch](../ottimizzazione/qualita.patch), poi [viaggi-precisione.patch](viaggi-precisione.patch). La seconda completa la prima. Verifica finale sul codice con tutte e tre le patch, **665 su 665 unitari e 478 su 478 di integrazione**.

**Proposta indipendente, pronta per la verifica di Claude.** Su un archivio sintetico con 20.000 movimenti, cercare «caffè» ha richiesto in mediana **14,7 ms di CPU anziché 43,1 ms**. Tutti i 1.237 movimenti corrispondenti restano nel conteggio. Con le stesse righe ma soltanto il nome del negozio compilato, il tempo di CPU è sceso da 11,8 a 5,2 ms.

La misura riguarda la parte locale della ricerca, dalla richiesta a `LocalDb.get` alla risposta. Include l’ordinamento, il riepilogo e i netti giornalieri. L’interfaccia di Movimenti aspetta ancora 250 ms dopo la digitazione prima di avviare una ricerca testuale. Né questa attesa né il disegno della schermata sono compresi nella misura. La prova usa Node su un computer condiviso. I tempi sul telefono vanno misurati a parte.

## Modifica proposta

In `shared/local.ts`, `LocalDb.transactions` confronta il testo con un massimo di cinque campi per riga, fra nome del negozio, nome originale, nota, carta e luogo. In `shared/text.ts` ogni testo comportava due sostituzioni e una chiamata per ogni maiuscola. [ricerca.patch](ricerca.patch) usa la conversione nativa per le stringhe composte dai caratteri ASCII e dalle lettere previste da Ledgy. Nei nomi misti converte soltanto le sequenze riconosciute dal filtro SQL. Così «PHỞ CAFFÈ» diventa «phỞ caffè» anche quando la ricerca avviene sul telefono.

Il controllo che decide se utilizzare il prefiltro SQL delle regole evita inoltre di copiare tutti i caratteri in un array. La modifica non introduce dati persistenti o copie aggiuntive dei movimenti. Le espressioni SQL, lo schema, i calcoli degli importi e l’interfaccia restano invariati. La patch modifica solo `shared/text.ts` e `tests/logic.test.ts`, dove aggiunge una prova breve. Le misure e i confronti estesi rimangono fuori dalle prove automatiche di pubblicazione.

## Campioni

Mediane di 21 misure alternate per versione, dopo quattro esecuzioni di riscaldamento. Node 24.22.3, dati sintetici, 61 righe richieste per pagina come nella prima lettura di Movimenti. Nella serie standard alcuni campi sono vuoti. Nella serie «solo negozio» gli altri quattro campi ricercabili sono sempre vuoti.

| Righe | Ricerca | Risultati | CPU base, ms | CPU proposta, ms |
|---:|---|---:|---:|---:|
| 5.000 | caffè | 309 | 16,634 | 4,775 |
| 5.000 | 广州 | 927 | 10,971 | 3,348 |
| 20.000 | spesa assente | 0 | 46,854 | 13,878 |
| 20.000 | caffè | 1.237 | 43,075 | 14,683 |
| 20.000 | 广州 | 3.712 | 45,396 | 14,695 |
| 20.000 | VISA | 15.841 | 49,688 | 21,074 |
| 20.000 | caffè, solo negozio | 1.237 | 11,801 | 5,203 |

Il guadagno assoluto è molto più basso con un periodo ristretto. Per «ca» su gennaio 2026, partendo da 5.000 movimenti, la differenza è inferiore a 0,1 ms. [Misure complete](misure.txt) con consumo di CPU e tempo trascorso.

## Verifiche prima della revisione Viaggi

Riferimento `8357b6288bbb113bbc552f5c327dd515c041af04`. Confrontati gli stessi moduli variando solo il contenuto di `shared/text.ts`. I confronti sono passati sia con la sola patch Ricerca sia con la combinazione Ricerca e Viaggi.

- Esito uguale nelle due funzioni per tutte le 1.114.112 posizioni Unicode, comprese le unità surrogate isolate ammesse in una stringa JavaScript.
- 2.880 testi misti confrontati anche con SQLite in memoria, comprese lettere accentate, accenti separati, ideogrammi, emoji, percentuali e trattini bassi.
- 1.024 risposte complete di Movimenti identiche fra le due versioni, includendo filtri, pagine successive, modifiche, cancellazioni e reinserimenti.
- Ordine degli identificativi identico in 56 pagine confrontate direttamente con il predicato SQL sui cinque campi.
- Typecheck e build riusciti. Vite segnala già sulla base che il file JavaScript principale supera 500 kB. Con gzip il file passa da 207,52 kB a 207,53 kB con Ricerca e a 207,78 kB con le due patch.
- Superati 660 test unitari con Ricerca, 664 con entrambe le patch. Superati anche i 10.800 casi mirati del primo controllo Viaggi con le due modifiche insieme.
- **478 test di integrazione superati su 478 con le due patch** in 371,17 secondi. Tutti e dieci i file superati nello stesso giro su Worker locale e D1 nuovo, inclusi i casi 83 e 188 che avevano esaurito il tempo nelle due esecuzioni precedenti su un’altra base. Limite di 180 secondi per test impostato solo da riga di comando e priorità ridotta a 15. [Estratti](verifiche.txt).

## Revisione della proposta Viaggi

**Il limite riguarda la prima proposta di ottimizzazione.** Nella versione di Ledgy esaminata elenco e dettaglio del viaggio sono concordi. I movimenti regolari usano millesimi interi. Il validatore del backup (`worker/backup.ts:64–66`) accetta però anche millesimi con una parte decimale. Lo scenario manuale ha confermato la presenza dei tre valori sotto dopo il passaggio da `/backup/import/chunk` a `/sync/full`, con le vere rotte del Worker sul database SQLite in memoria del progetto. L’esperimento usa dati volutamente anomali.

La prova inserisce −0,1, −4,1 e −0,8 millesimi nei giorni 2, 3 e 1 di dicembre. Dopo l’avvio, la prima proposta somma in ordine di data. Ottiene 5 millesimi e il controllo sulla sola somma la ritiene precisa. Il dettaglio conserva l’ordine di inserimento e restituisce 4,999999999999999. La patch incrementale controlla ogni singolo importo e, in presenza di una frazione, conserva l’ordine del dettaglio. Non cambia i dati ricevuti o salvati.

- [Confronto autonomo](verifica-frazioni.mjs) sui tre stati del codice e [risultati](frazioni.txt). Con 288 combinazioni mirate di importi, ordine delle date, esclusione o inclusione manuale e presenza dell’indice, la prima proposta differiva dalla base 42 volte. Dopo la revisione, nessuna differenza. La frequenza in questa matrice non stima quella su dati reali.
- La prova manuale di importazione falliva prima dell'incremento. Con l'incremento, passano tutte le sei prove mirate, compresa quella sul Worker in memoria.
- Verificati applicazione delle tre patch su file puliti e confronto byte per byte dei quattro file con il codice provato. Con tutte e tre le patch sono passati il controllo dei tipi forzato, la build e **665 test unitari**. Il file principale compresso occupa 207,80 kB. La prova manuale di importazione è tenuta a parte.
- **478 test di integrazione superati su 478 anche dopo la revisione**, dieci file in 210,45 secondi. Giro completo su un altro D1 locale vuoto con priorità 15 e limite di 180 secondi per test solo da riga di comando. Ripetuti con successo anche tutti i controlli mirati di Ricerca e i 10.800 confronti di Viaggi. [Estratti finali](verifiche.txt).

## Riproduzione

Usare un clone di prova che contenga il commit di riferimento. I comandi presuppongono la cartella `qualita2` accanto al clone e, per la seconda serie, anche `ottimizzazione`. Se i file sono nella PR temporanea, copiarli fuori dal clone prima di leggere la base. Il comando di integrazione avvia il Worker locale su D1 di prova. Le misure non richiedono il Worker.

```sh
git apply --check ../qualita2/ricerca.patch
git apply --whitespace=error ../qualita2/ricerca.patch
npm ci
npm run typecheck
npm run build
npm run test:unit -- --maxWorkers=1
node --max-old-space-size=192 ../qualita2/confronta.mjs
```

Per confrontare solo i risultati senza misurare il tempo usare `--solo-verifiche`. Per ripetere le misure usare `--solo-tempi`.

```sh
git apply --check ../ottimizzazione/qualita.patch
git apply --whitespace=error ../ottimizzazione/qualita.patch
git apply --check ../qualita2/viaggi-precisione.patch
git apply --whitespace=error ../qualita2/viaggi-precisione.patch
node ../qualita2/verifica-frazioni.mjs
npm run typecheck -- --force
npm run build
npm run test:unit -- --maxWorkers=1
node ../qualita2/confronta.mjs --solo-verifiche
node ../ottimizzazione/prove.mjs --limiti
nice -n 15 npm run test:integration -- --testTimeout=180000
```

Per controllare l'importazione con le rotte del Worker, usare un clone temporaneo in cui non esista già il file di prova. La stessa prova si può eseguire fra le due patch di Viaggi per vedere il caso fallire.

```sh
cp -n ../qualita2/import-frazioni.ts.txt tests/worker/import-frazioni.test.ts
npm run test:unit -- tests/worker/import-frazioni.test.ts tests/local-trips.test.ts --maxWorkers=1
```

Impronte SHA-256

```
c4ddda8772574c365c8c0a213198ceffbd92ed90ee4d3d1b9a57b27fe129a418  ricerca.patch
e9bba5524d6bd5113271ad38170312e4f5d9f5e1f36c6f20c12aa3195bc15899  viaggi-precisione.patch
```
