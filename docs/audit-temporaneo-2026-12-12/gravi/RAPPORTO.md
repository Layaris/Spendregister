# Ledgy · Verifica contabile su dati sintetici

12 dicembre 2026, commit `bfdb2072f428c16073487818a7608b12f40053af` del ramo predefinito `claude/friendly-johnson-c89c0f`. Verifiche su copie locali di Worker, D1 e build di produzione. Nessuna correzione applicata. Le sette famiglie descritte includono varianti della stessa causa e scelte di prodotto da chiarire. Il confronto con i precedenti si basa sui casi numerati nelle prove di integrazione e nei documenti del repository.

I numeri di riga si riferiscono a quel commit. Nei file `esiti/*.jsonl` le somme sono in millesimi della valuta. Ad esempio `-80000` equivale a −80 €. Nei vettori `rows` le tre colonne indicano importo, stato e presenza del riferimento a un doppione. Il saldo è quello contabile esposto da `/api/bootstrap`. Le spese sono lette da `/api/stats`. Per le prove di backup Chromium scarica il JSON tramite **Altro → Esporta backup** e lo invia a **Importa un backup**. La preparazione dei movimenti e le letture di controllo usano le API locali.

## G1 · Due versioni della stessa divisione gonfiano il totale

**Alta, correzione incompleta del caso 333**. Prova `quote.cjs`. Il caso 333 in `tests/integration/audit6.test.ts:283` parte da una riga intera. Qui il pagamento è già diviso nella destinazione.

1. Registra un'unica spesa manuale di 80 €. Dividila in 60 + 20 e salva il backup A.
2. Dividi anche la prima quota in 40 + 20 e salva il backup B. Verifica il saldo di −80 € e la spesa di 80 € in entrambe le versioni.
3. Ripristina A con **Sostituisci i dati attuali**, poi importa B con **Aggiungi ai dati attuali**.

**Atteso** — Un pagamento da 80 € in qualunque versione della ripartizione. Un eventuale conflitto potrebbe essere presentato all'utente.

**Osservato** — Rimangono 60 + 20 + 20, saldo −100 € e spese 100 €. Il difetto si verifica già al primo import. Ripetere B lascia i totali errati invariati.

| Variante della seconda versione | Saldo dopo A + B | Spese |
|---|---:|---:|
| Ridividi 60 in 40 + 20 | −100 € | 100 € |
| Ridividi 20 in 15 + 5 | −85 € | 85 € |
| Riunisci e dividi di nuovo in 30 + 50 | −130 € | 130 € |
| Ordine inverso nell'ultima prova | −80 € | 80 € |
| Stesso file due volte | −80 € | 80 € |

**Codice** — `worker/backup.ts:602–617`. La ricerca delle righe esistenti richiede `split_group IS NULL`. Quando la testa è già suddivisa, l'import mantiene le quote locali e aggiunge le nuove con ID diverso. Verificare il gruppo nel suo insieme, distinguendo i gruppi già presenti prima dell'import da quelli appena iniziati in un blocco dello stesso file. Il controllo di un pagamento intero seguito da un archivio diviso continua a passare per client ID, cattura e movimento manuale senza client ID (`backup.cjs`).

## G2 · La stessa ricevuta si conta due volte se la copia più recente è divisa

**Alta, correzione incompleta del caso 329**. Prove `gemelle.py` e `backup.cjs`.

1. In due profili registra in sequenza la stessa notifica della banca. Il campione ha importo 80 €, negozio Cartoleria Riva, stesso giorno, ora, app e RRN.
2. Nel secondo profilo dividi la spesa in 60 + 20. Accedi al primo dal secondo con **Aggiungi all'account**. In alternativa, aggiungi al primo il backup del secondo.
3. Confronta con due ricevute intere e con la divisione applicata solo alla prima.

**Atteso** — Un solo addebito contabile da 80 €. L'altra copia dev'essere esclusa dai saldi in attesa della decisione dell'utente.

**Osservato** — Entrambi i percorsi danno −160 €. Sono confermati tutti e tre i movimenti. Anche con entrambe le copie divise l'unione dà −160 €. Dividendo soltanto la prima, oppure lasciando entrambe intere, si ottiene −80 €.

**Codice** — `worker/capture.ts:757–770`, chiamato da `worker/guest.ts:240` e `worker/backup.ts:703`. Il filtro `split_group IS NULL` esclude la seconda ricevuta divisa. Per un'eventuale correzione deve essere esclusa tutta la copia, preservando le quote e la possibilità di decidere da **Da rivedere**.

### Variante ATM dello stesso difetto

Prova `prelievi.py`. Archivia il conto iniziale vuoto, crea Banca Alfa e usa un conto contanti distinto e invia in entrambi i profili lo stesso prelievo da 80 € con RRN identico. All'unione risultano quattro movimenti confermati, Banca Alfa −160 € e Contanti EUR +160 €. Attesi −80 € e +80 €. Il saldo complessivo rimane zero, ma entrambi i saldi individuali sono sbagliati. Nello stesso profilo il reinvio identico rimane un solo prelievo. Con due RRN distinti sono giusti due prelievi. Il filtro `type <> 'transfer'` alla riga 769 esclude le coppie. Verificare entrambi i lati insieme.

## G3 · Due acquisti reali con lo stesso RRN si riducono a uno all'unione

**Alta per il saldo, recuperabile da Da rivedere**. Combinazione non coperta dei casi 309, D04 e 329. Prove `gemelle.py` e `backup.cjs`.

1. Profilo A, banca Alfa, 2 dicembre, 80 € presso Cartoleria Riva. Profilo B, banca Beta, 9 dicembre, 12 € presso Farmacia Lago. In entrambi i messaggi è riportato il numero locale RRN 900100200300.
2. Unisci i profili oppure aggiungi a uno il backup dell'altro.

**Atteso** — Entrambe le spese nel saldo, −92 €. Con due acquisti da 80 € e negozi diversi, −160 €.

**Osservato** — Saldo −80 €. La seconda spesa diventa un possibile doppione. La riga esiste ancora e può essere recuperata manualmente. Con RRN diversi il saldo è corretto.

**Codice** — `worker/capture.ts:96,128–132,156–179,757–770`. Nei due profili indipendenti la prima impronta deriva dal solo RRN. All'unione si confrontano le impronte, senza la distinzione tra importi e negozi già prevista alla ricezione. Riferimenti in `tests/integration/audit6.test.ts:20–23,240`. Verificare che una correzione per G2 non escluda anche questi acquisti distinti.

## G4 · Aggiungi omette il saldo iniziale del conto omonimo vuoto

**Alta sul conto vuoto. Decisione di prodotto se il conto ha già un saldo.** Percorso alternativo al caso 292 e alla correzione dell'11 dicembre. Prova `iniziali.cjs`.

1. Crea Banca Alfa in EUR con 100 € iniziali e spendi 10 €. Esporta il backup.
2. In un altro profilo nuovo rinomina il conto vuoto in Banca Alfa. Scegli **Aggiungi ai dati attuali**.
3. Per confronto ripeti su un nuovo profilo con **Sostituisci**.

**Atteso** — Sul conto vuoto un saldo di 90 €, o almeno un avviso che l'apertura di 100 € verrà ignorata. La descrizione in `src/pages/More.tsx:418–419` dice che verrà aggiunto ciò che manca.

**Osservato** — Aggiungi mostra −10 € e Sostituisci mostra +90 €. Con destinazione da 200 € iniziali e uscita da 20 €, i due archivi indipendenti danno 170 € tramite Aggiungi e 270 € tramite unione all'accesso. Ripetere Aggiungi resta a 170 €. La scelta fra mantenere o sommare i saldi iniziali di due conti già usati richiede conferma della semantica del prodotto.

**Codice** — `worker/backup.ts:493–515` riconosce il conto e salta l'intera riga. `worker/guest.ts:157–159` somma l'apertura del conto assorbito, come previsto in `tests/integration/audit5.test.ts:138–140`. Evitare una somma incondizionata al reimport del medesimo file.


## G5 · Unione all'accesso dopo il ripristino del proprio profilo, apertura contata due volte

**Alta, regressione collegata alla somma dei saldi iniziali introdotta l'11 dicembre per il caso 292**. Prova `node iniziali.cjs same_origin`. A differenza di G4, qui la provenienza di entrambi gli archivi è nota e identica.

1. In A crea Banca Alfa con 100 € iniziali e registra una spesa di 10 €. Saldo 90 €.
2. In un ospite B usa **Sostituisci** con il backup di A. Aggiungi su B una seconda spesa di 7 €. Saldo 83 €.
3. Da B accedi ad A scegliendo **Aggiungi all'account**.

**Atteso** — Un'apertura da 100 €, la vecchia spesa di 10 € e la nuova da 7 €. Saldo 83 €.

**Osservato** — Le due sole spese sono corrette. Il saldo sale a 183 €.

**Codice** — `worker/guest.ts:157–159,201–209`. I movimenti con lo stesso identificativo esterno vengono riconosciuti. Per l'apertura il codice somma incondizionatamente i due importi. Conservare l'esito previsto dal 292 per conti nati separatamente, distinguendoli da due copie dello stesso archivio. Il nome e l'importo da soli non provano la stessa origine.

## G6 · Un backup che torna al profilo di partenza duplica rettifiche e rate

**Alta. Percorso di ritorno non coperto dai casi 199 e 287.** Prove `ritorno.cjs` e `rinnovi.cjs`.

1. Su A usa **Correggi saldo** per portare Contanti da 0 a 500 €. Esporta il backup A.
2. In un profilo B vuoto scegli **Sostituisci** con A. Senza aggiungere movimenti esporta B.
3. Torna ad A e scegli **Aggiungi ai dati attuali** usando B.

**Atteso** — Il saldo rimane 500 €. B ha copiato A e non ha nuove rettifiche.

**Osservato** — Il saldo arriva a 1.000 € con due rettifiche. La seconda importazione dello stesso file B resta a 1.000 €. Usando direttamente il file A rimane a 500 €.

Nella stessa prova, su tre conti separati si trovano spese da 80 € ciascuna. Quella manuale senza `client_id` raddoppia. La spesa con `client_id` e la spesa divisa con `client_id` rimangono a 80 €. Le spese totali passano da 240 € a 320 €. Il caso senza codice è un controllo per archivi precedenti e chiamate API, non implica che l'interfaccia attuale ometta il codice.

### Variante con una rata automatica

In A imposta Palestra Aurora, 45 € mensili, registrazione automatica con prima scadenza oggi. Fai scattare il cron di test. Ripeti la sequenza A → B → A. L'esperimento è stato ripetuto anche copiando la ricorrenza prima della scadenza e facendo scattare il cron su entrambi i profili.

| Fase | Saldo atteso | Saldo osservato | Spese osservate |
|---|---:|---:|---:|
| A prima dell'unione | −45 € | −45 € | 45 € |
| B prima dell'unione | −45 € | −45 € | 45 € |
| Aggiungi B ad A una volta | −45 € | −90 € | 90 € |
| Registra il pagamento vero da 45 € su A, ripeti il cron | −45 € | −90 € | 90 € |
| Controllo senza import, dopo il pagamento | −45 € | −45 € | 45 € |

Nell'ultima fase della prova con import rimane una spesa manuale e una automatica, entrambe confermate, con un solo abbonamento visibile.

**Codice da verificare** — `worker/backup.ts:188–214,561–585,632–645`. Un identificativo appartenente a un altro profilo viene trasformato aggiungendo il profilo di destinazione. Il percorso A → B → A può produrre una nuova identità per una riga già nota in A. Le rate usano anche il codice `rec:<id della ricorrenza>:<data>`, tradotto a sua volta. Verificare la corrispondenza col record ricorrente realmente conservato quando il nome è già presente. Controllare il successivo abbinamento in `worker/recurring.ts`, funzione `replaceAutoTwin`. I risultati contabili sono riprodotti. Il riscontro D1 in fondo al rapporto documenta i riferimenti rimasti senza ricorrenza. Verificare nel debugger il punto preciso della traduzione degli ID.

**Regressioni da mantenere** — Il 199 in `tests/integration/audit3.test.ts:68` ricarica lo stesso file quando l'origine ha rimosso i movimenti. Il 287 in `tests/integration/audit5.test.ts:16` verifica la sostituzione della rata su un nuovo profilo. Aggiungere un test con il successivo ritorno dei dati ad A. Non eliminare importi uguali basandosi solo su data e valore.


### Variante ATM con patrimonio alterato dopo la modifica

Prova `prelievo_ritorno.cjs`. In A archivia il conto iniziale vuoto e crea Banca Alfa. Registra un prelievo da 80 € che genera l'addebito e l'accredito su Contanti EUR. Segui il percorso A → B → A. Nella prova di controllo aggiungi direttamente ad A il suo stesso file.

| Operazione | Atteso e controllo diretto | Dopo il passaggio da B |
|---|---:|---:|
| Aggiungi il file | −80 / +80 € | −160 / +160 € |
| Modifica l'addebito da 80 a 90 € | −90 / +90 € | −170 / +180 € |
| Totale dei due saldi dopo la modifica | 0 € | **+10 €** |

Nel percorso con B finiscono nello stesso gruppo quattro lati confermati. La modifica del primo addebito aggiorna entrambi gli accrediti ma lascia il secondo addebito a −80 €. Inoltre, tentando di rimuovere una copia si eliminano tutte e quattro le righe. Il gruppo ha perso la corrispondenza uno a uno. Verificare `worker/backup.ts:41–43,582–588` e `worker/transactions.ts:797–819,960–963`. Il caso 42 in `tests/integration/audit.test.ts:243` verifica la conservazione del patrimonio con i soli due lati.

Nel caso G2 le due copie sono nate separatamente. In quest'ultima prova basta una sola acquisizione seguita da due esportazioni. La prova isola quindi un rischio ulteriore, il riuso dell'identificativo del gruppo di giroconto.

**Riscontro sul D1 sintetico** — Una query in sola lettura (`riscontro.py`) ha trovato nel medesimo profilo le coppie +500 / +500 e −80 / −80 con ID originale e ID con due suffissi. Per Palestra Aurora resta una rata con due suffissi nel codice esterno. I gruppi di giroconto da quattro lati hanno somma residua di +10 € nelle righe conservate dopo la cancellazione logica. Questo conferma la duplicazione nei dati persistiti.

## G7 · La seconda ricevuta si duplica dopo il passaggio dall'ospite all'account

**Alta se il mittente non fornisce un riferimento stabile**, estensione dei casi 309 e D04. Prova `reinvia.py`. È un percorso diverso da G3. Entrambi i pagamenti nascono nello stesso profilo e il saldo subito dopo l'accesso è corretto.

1. In un ospite invia due notifiche distinte di banche diverse, entrambe con RRN 900100200300. Cartoleria Riva 31 € quattro giorni prima, Libreria Verde 19 € oggi. Lascia assente il campo facoltativo `ref` del mittente.
2. Accedi a un account di prova con `choice=merge` o `choice=replace`. Verifica il saldo di −50 €. Questo `replace` si riferisce all'accesso con i dati dell'ospite.
3. Attendi almeno 31 minuti e invia di nuovo dallo stesso dispositivo il messaggio della Libreria Verde con RRN e testo invariati, aggiornando `posted_at` all'ora della nuova notifica.

**Atteso** — La stessa ricevuta rimane una, saldo −50 €. Il medesimo caso con entrambi gli acquisti da 31 € deve rimanere a −62 €.

**Osservato** — La nuova richiesta restituisce `created`. Tre righe confermate invece di due, saldo −69 € nel primo caso e −93 € con due acquisti da 31 €. Il difetto si verifica in entrambe le scelte di accesso. Quattro errori su dodici combinazioni provate. Rimanendo nell'ospite oppure passando un `ref` stabile, il risultato resta corretto. Il test è durato 31 minuti reali, dalle 10:37:37 alle 11:08:38 UTC. Simula una seconda notifica dello stesso pagamento e non dimostra un errore delle code che mantengono un `ref` stabile.

**Codice** — `worker/guest.ts:43,50,86–95,210` trasferisce le catture ma non tutte le prenotazioni dell'ospite. In `worker/capture.ts:103–132` l'impronta principale è verificata anche nello storico. Per la variante scelta da `bankVariant`, invece, la lettura dello storico segue solo una prenotazione non riuscita. In `worker/capture.ts:218–235` il controllo senza `ref` dura 30 minuti. Verificare anche per la variante la presenza di una cattura già elaborata, distinguendo sempre due spese diverse. Test di riferimento in `tests/integration/audit6.test.ts:18–23`.

### Variante con una banca sola e passaggio da in attesa a completato

Prova `inattesa.py`, estensione del caso 308. Una banca, stesso RRN 805300192745. Simulare l'avviso di pagamento in attesa da 80 € quattro giorni prima e la conferma di oggi. Viene registrata solo la conferma. Dopo l'accesso e 31 minuti reali, inviare di nuovo la conferma con un orario aggiornato. Senza `ref`, sia con `merge` sia con `replace`, sono presenti due voci da rivedere e il saldo è −160 € anziché −80 €. Rimanendo nel profilo di origine o passando un `ref` stabile è rimasto a −80 €. Serie eseguita dalle 10:40:52 alle 11:11:53 UTC. Complessivamente le due serie di G7 hanno dato 6 esiti errati su 18 configurazioni selezionate. Questa proporzione non è una stima della probabilità per gli utenti.

## Verifiche contabili senza anomalie

### 700 operazioni ordinarie e 771 verifiche aritmetiche

`quadratura.py 700` genera una sequenza ripetibile su quattro conti in euro, con movimenti in EUR, USD, SGD e IDR. Per controllare il calcolo senza dipendere dai dati restituiti dall'app, un registro Python separato aggiorna le somme attese dagli input con rapporti di cambio noti. Le cifre scelte non richiedono arrotondamenti frazionari. Il registro usa il segno, l'importo, la valuta e il conto di ciascun movimento.

| Operazione | Numero |
|---|---:|
| Creazione ordinaria | 211 |
| Creazione con reinvio dello stesso codice | 62 |
| Modifica importo | 71 |
| Cambio di conto | 74 |
| Divisione in tre parti e riunione | 71 |
| Eliminazione | 64 |
| Cambio fra entrata e spesa | 70 |
| Cambio di valuta e importo | 77 |

Dopo ogni operazione sono stati confrontati i quattro saldi e i totali di spesa e di entrata. Le 71 divisioni sono state controllate anche prima della riunione. Tutte le 771 verifiche sono passate. Alla fine rimangono 209 movimenti, spese 3.776 €, entrate 3.890,90 €, saldo complessivo +114,90 €. I quattro saldi finali sono −116,20 €, −11,60 €, +53 € e +189,70 €. Il file JSONL è un campione ogni 10 passaggi più il riepilogo, mentre gli assert vengono eseguiti a ogni passaggio. Una prima esecuzione interrotta da timeout della macchina è stata ripetuta da capo sul nuovo profilo che ha completato la serie.

### 32 combinazioni di rettifica con movimenti futuri

`rettifiche.py` incrocia quattro valute del conto, quattro valute del movimento e due segni. Le unità di riferimento sono 63 EUR, 70 USD, 90 SGD e 1.260.000 IDR. Con i cambi fissi del Worker hanno lo stesso controvalore. Su ogni profilo sono stati verificati un movimento passato, uno futuro, la ripetizione della rettifica, la retrodatazione del movimento futuro e una nuova rettifica ripetuta. Tutte le 32 combinazioni hanno conservato gli importi attesi, senza doppie rettifiche né inclusione delle correzioni in spese o entrate. I controlli distinguono il saldo complessivo dal saldo alla data della rettifica.

Questi esiti non coprono quotazioni di mercato, dispositivi fisici o tutte le combinazioni di concorrenza. I test di cattura contabile usano le richieste locali del Worker.

## Riscontro contabile finale su D1

Dopo lo spegnimento dei due Worker locali, `controllo_d1.py` ha ricalcolato da zero le somme, i controvalori in euro e il numero di righe per profilo, conto e valuta di ogni movimento attivo esclusi i doppioni, inclusa la voce senza conto usata da Ledgy. Tutte le 223 combinazioni non vuote dei due database coincidevano con `account_totals`. I saldi anomali sono quindi coerenti con i movimenti registrati, omessi o esclusi nelle prove. Il controllo sui collegamenti ha trovato inoltre quattro righe di rata automatica da 45 €, nelle ripetizioni di G6, che puntavano a un codice ricorrente non presente nello stesso profilo. Tutti e quattro i codici avevano due suffissi di traduzione. Questo aiuta a spiegare perché la registrazione del pagamento reale lasciava la seconda rata.
