# Ricevute, reinvii e automazioni del 12 dicembre

Prove sul ramo predefinito di Spendregister, commit `bfdb2072f428c16073487818a7608b12f40053af`, con Worker locale, migrazioni complete e profili fittizi. Gli importi interi nei verbali del Worker sono millesimi di euro. Il campo RRN è il riferimento comunicato dalla banca. Il campo ref è l’identificativo attribuito alla ricevuta dal telefono.

## T1 · Manca il terzo acquisto, anche su un singolo profilo

**Alta.** Inviare da un dispositivo tre pagamenti sintetici del 2, 5 e 8 dicembre. Tre banche, tre negozi, tre riferimenti locali distinti, stesso RRN. Usare Cartoleria Riva 80 €, Farmacia Lago 12 €, Panificio Rosa 12 €. Reinviare ciascuno dei tre una volta. La prova ripete le sei permutazioni di consegna tenendo fissi i pagamenti e le date. Poi ripete le stesse combinazioni con RRN distinti.

**Atteso.** Tre addebiti e saldo −104 € in ogni ordine. **Osservato.** Quando l’acquisto da 80 € arriva per primo, rimangono due addebiti e saldo −92 €. Il secondo 12 € riceve `duplicate`, anche al nuovo tentativo. Negli altri quattro ordini il saldo è −104 €. Con tre RRN distinti passano tutte le sei permutazioni. Anche 80, 12, 13 funziona nello stesso ordine.

**Verifica suggerita.** In `worker/capture.ts` controllare `bankVariant` alle righe 156–179 e la costruzione della seconda chiave alle righe 127–133. Se l’importo differisce dal primo pagamento, la variante contiene solo valuta, segno e importo. Entrambi i negozi da 12 € ottengono la stessa chiave e il confronto tra i due negozi viene saltato. È una variante del caso 309 e di D04. Provare anche la stessa ricevuta inoltrata da due banche o telefoni per evitare un nuovo doppione. I casi di unione e ripristino sono indipendenti da questo test.

## T2 · Gli identificativi nei download MacroDroid collassano in un unico numero

Ho usato la build di produzione in Chromium, selezionato Cattura → Android, generato un indirizzo locale e scaricato i due file dalla schermata. Nei due modelli in `shared/macrodroid-md2/` compaiono dieci identificativi distinti, da −710005610081070100 a −710005610081070109. Nei file esportati risultano dodici riferimenti e **un solo valore distinto**, −710005610081070100. Il controllo legge i caratteri del file scaricato direttamente, evitando una seconda conversione degli interi.

In `shared/macrodroid.ts`, i modelli passano per i numeri JavaScript già all’importazione dei JSON. Il test in `tests/logic.test.ts` controlla i nomi e i collegamenti per nome. Gli identificativi superano la precisione intera sicura di JavaScript. Verificare una variante con identificativi numerici rappresentabili esattamente e confrontare anche i riferimenti incrociati. La perdita di distinzione nei file è riprodotta. L’effetto sull’importazione dipende da come MacroDroid rigenera gli identificativi. Non attribuire a questo risultato la perdita di una notifica senza averla osservata.

## Ripetizione

Impostare LEDGY_LOCAL su un Worker locale nuovo con dati sintetici. Installare le dipendenze del repository per compilare l’app e avviare il Worker come nelle prove integrate. Per gli script Chromium servono Playwright e il browser del sistema indicato da E2E_CHROMIUM.

```bash
export LEDGY_LOCAL=http://localhost:19482
python3 ordine.py
python3 tre_banche.py
node identita.cjs
python3 phone_matrix.py
python3 queue_rotation_matrix.py
```

I 15 scenari di consegna MD2 e iPhone v7/v8 hanno mantenuto gli importi attesi. Nei lotti con un frammento vuoto il controllo segue la semantica aggiornata il 12 dicembre, che conta il frammento in unreadable. I 16 confronti con 5, 6, 24 e 51 ricevute, con e senza rotazione dell’indirizzo, conservano tutti i movimenti. Questa è una verifica del Worker. Per iOS restano da verificare sul dispositivo Comandi Rapidi, accesso al file a schermo bloccato e interruzioni con Wi-Fi connesso senza accesso a Internet.

## Controlli dopo 31 minuti reali

In tre terminali dalla cartella telefoni, usare lo stesso Worker locale e le variabili della [guida di riproduzione](../gravi/RIPRODUZIONE.md). Ogni processo crea profili nuovi.

```sh
python3 guest_replay_controls.py 31
python3 guest_receipt_retry.py 31
node backup_receipt_retry.cjs 31
```

In profili.log, 8 casi da 19 € fra ospite, registrazione, unione e sostituzione all'accesso. In reinvio.log, 4 prove da 31 €, anche con orario di inoltro aggiornato. In backup.log, 2 prove da 10 + 20 €, con e senza ripristino. In tutti i casi il Worker riconosce il reinvio e lascia il saldo invariato. Questi controlli semplici non escludono G7. In G7 esiste prima una seconda impronta derivata dallo stesso riferimento bancario, anche nel passaggio da in attesa a completato. I verbali reinvia.jsonl e inattesa.jsonl documentano la differenza.

## Android 16 e MacroDroid 6.2.9

**Sul dispositivo virtuale, controllo iniziale inconcludente.** Copia temporanea del profilo di laboratorio con origine di prova com.android.shell, proxy locale e due macro già configurate. L'avvio senza accelerazione ha richiesto diversi tentativi e un aumento del timeout del sistema Android nel solo emulatore. In setup.log le due azioni Java caricate corrispondono ai modelli, entrambe le macro sono attive e l'accesso alle notifiche risulta concesso. Il collegamento del servizio risulta attivo. Il comando Android per pubblicare “Paid 7.00 EUR at Cedro 7” con titolo Revolut riesce alle 11:11:47 UTC. Dopo 150 secondi non è stato osservato alcun invio corrispondente al proxy. Il controllo non ha rilevato file di prova né movimenti. Vedi follow.log e bridge.log. Questo risultato non localizza il problema tra origine, filtri, azioni e collegamento del laboratorio. Il dispositivo non era più attivo alla ripresa dell'ambiente.

**Da ripetere.** Controllare nel registro di MacroDroid ricezione, filtro della sorgente di laboratorio e avvio dell'azione. Verificare che la notifica da 7 € raggiunga il Worker locale. Solo dopo questo controllo positivo, restituire 503 per la successiva spesa da 17 €, verificare una ricevuta persistente e zero nuovi addebiti. Ripristinare la connessione e controllare se il reinvio è spontaneo oppure richiede una nuova notifica. Con altri 23 € ci si aspetta tre movimenti, saldo −47 € e coda vuota. Ripetere senza rete e con schermo bloccato. Evitare dati bancari veri. La prova da 17 € non è stata raggiunta sul dispositivo. Non dedurre una perdita di denaro né un nesso con T2.

**Azioni Java isolate, prova superata.** [Procedura e risultati](jvm/LEGGIMI.md). Sotto OpenJDK, in un profilo diverso, gli script estratti dal repo gestiscono 503 e risposta persa conservando la stessa ricevuta da 17 €. Dopo il reinvio esiste un solo addebito e, aggiungendo 23 €, il saldo è −40 €. Il primo movimento entra in revisione. Questa prova non copre il trigger Android.

## T3 · Una spesa con importo nel titolo scompare a seconda dell’ordine di arrivo

**Alta, seconda sessione, commit 8357b628.** In un profilo nuovo inviare due ricevute della stessa valuta, due negozi e due giorni diversi, ciascuna col proprio identificativo di consegna. Il numero bancario RRN 854123456780 coincide. Nella prima mettere «Hai pagato 80,00 EUR presso Cartoleria Riva.» nel titolo e «Banca Arancio RRN 854123456780» nel corpo. Nella seconda mettere «Banca Verde» nel titolo e «Hai pagato 12,00 EUR presso Farmacia Lago. RRN 854123456780» nel corpo. Reinviare entrambe e ripetere in ordine inverso su un nuovo profilo.

**Atteso** · due spese distinte e saldo −92 € anche dopo i reinvii. **Effettivo** · un solo movimento. Il saldo resta −80 € oppure −12 € in base a quale arriva per primo. In MD2 il secondo riceve duplicate. In v7 il server restituisce count 2. In v8 restituisce count 2, due riferimenti e keep vuoto. Il telefono non ha motivo di riprovare. Sei combinazioni con saldo errato su 24. I 18 controlli con RRN diverso oppure entrambe le cifre nel corpo mantengono −92 €. Verifica di protocollo sul Worker con testi sintetici, indipendente dall'emulatore.

**Variante** · impostare un lettore limitato all'app it.alfa.carte con regola per «POS: 80 / Cartoleria Riva.» e valuta predefinita EUR. Se questo pagamento arriva prima della spesa dell'altra banca, restano solo −80 €. Invertendo l'ordine si ottengono −92 €. Prova JSON nel file lettore.log. Il controllo della rilettura di una notifica a seguito dell'aggiunta del lettore, anche con richieste simultanee, non ha invece prodotto errori di saldo (rilettura.log).

**Dove guardare** · worker/capture.ts, seenOf alle righe 106–107 seleziona testo e stato senza app e titolo originali. bankVariant alle righe 156–179 rilegge il testo precedente con l’app e il titolo in arrivo. shared/notification.ts da riga 411 abbina il lettore all'app e unisce titolo e testo. Controllare la rilettura usando i metadati originali di ciascuna fonte, preservando i casi 212, 223, 304 e 308. Estende 309 e D04. Diversamente da T1 bastano due pagamenti. Non richiede l’unione di G3.

Per ripetere usare Python 3 con LEDGY_LOCAL sul Worker di test e avviare `python3 titoli.py`, `python3 lettore.py`, `python3 rilettura.py`. Nei log confrontare balance ed expected. In titoli.log le triple iOS riportano count, keep e numero di refs.

## T4 · L’avviso del beneficiario inverte il segno di un pagamento in uscita

**Alta se il testo è di questo tipo.** Nel profilo di prova con saldo zero mandare «Hai inviato 28,50 EUR a Marco.». Ripetere su un secondo profilo aggiungendo «Il destinatario ha ricevuto il pagamento.». Usare lo stesso titolo Banca Demo. Ripetere con la medesima ricevuta su ogni profilo. In entrambi i profili si deve vedere una sola uscita da 28,50 €. La frase aggiunta porta il saldo da −28,50 € a +28,50 €, errore di 57 €. La riga entra in revisione e incide sul saldo. Lo stesso cambio si verifica in inglese, indonesiano e cinese. Il cinese «支付成功：28.50 CNY。收款账户：广州便利店。» dà un’entrata, sostituendo 收款账户 con 收款方 risulta l’uscita attesa. Le due espressioni descrivono il destinatario.

Vedere `shared/notification.ts:57–83,343`, `worker/capture.ts:248,377`. Prima di attribuire al pagatore un verbo di ricezione, distinguere la frase con l’azione principale dal testo sul beneficiario. Estensione dei casi 218 e 311. Conservare i veri accrediti, i rimborsi e il cashback separato. Test `python3 segno.py`, coppie destinatario, recipient, penerima, ricevente e beneficiario.

## T5 · Un rimborso già effettuato viene addebitato

**Alta.** Su due profili vuoti simulare rispettivamente «Hai ricevuto un rimborso di 28,50 EUR.» e «Ti abbiamo restituito 28,50 EUR per il pagamento presso Bar Cedro.». Attesi due profili a +28,50 €. Nel secondo c’è una spesa in revisione e il saldo è −28,50 €. Anche «We returned EUR 28.50 to your card.» e «Dana sebesar Rp28.500 telah dikembalikan ke saldo Anda.» producono uscite. Confronti espliciti alle voci rimborso, refund, pengembalian di segno.log. Il reinvio non moltiplica i movimenti.

Controllare le espressioni che determinano un accredito in `shared/notification.ts:57–83,343` e la trasformazione in importo con segno in `worker/capture.ts:248`. Verificare il caso speculare di un cliente che ha restituito soldi a un altro utente prima di aggiungere parole generiche. È una lacuna linguistica correlata al caso 113, distinta dal cambio dovuto alla frase successiva in T4.

## T6 · Richiesta di rimborso computata prima dell’esito

**Alta.** Inviare «Your refund of EUR 28.50 is being processed.» e poi «Your refund of EUR 28.50 was declined.» con lo stesso riferimento. Non vi è stato alcun accredito, il saldo dovrebbe restare zero. Osservati +28,50 € dopo entrambi i messaggi. Usando «is pending» al posto di «is being processed», zero come previsto. Senza RRN il primo testo crea direttamente una riga confermata, con RRN una riga in revisione. Anche «Hai richiesto un rimborso di 28,50 EUR. La richiesta è in lavorazione.» genera un accredito. In cinese anche «退款失败：28.50 CNY。» (rimborso fallito) è letto come entrata. Esaminare `shared/notification.ts:87–129,216,333,418` e la gestione dello stato in `worker/capture.ts:156–179,240–248`. Estensione dei casi 110 e 217.

Ripetere `python3 esito.py` e `python3 segno.py` con LEDGY_LOCAL. In esito.log «complete» è un controllo positivo. Non è richiesto annullare un vero accredito per un successivo messaggio negativo. In segno.log la prima frase cinese della coppia richiesta fallisce anch’essa. Il file lingue.log è una matrice esplorativa da `python3 lingue.py`, non un elenco di ulteriori bug confermati. Per i CNY leggere il segno nella valuta originale, il Worker di prova è senza tasso CNY. I testi sono costruiti per isolare il fenomeno. Non abbiamo evidenza di quanto spesso compaiano nelle notifiche reali.

## G7 · Estensione confermata dopo Svuota e Sostituisci sul medesimo profilo

Prova supplementare di **31 minuti reali** in Chromium sul commit 8357b628. Da questa cartella eseguire `node reinvio-variante.cjs 31` con LEDGY_LOCAL ed E2E_CHROMIUM come sopra. Usare profili fittizi in un Worker senza dati personali.

1. Inviare due messaggi per Libreria 1 (10 €) e Libreria 2 (20 €), stesso RRN 191200330003 e nessun ref. Lo stesso telefono e profilo li registrano correttamente, saldo −30 €.
2. Esportare il backup. Solo su uno dei due profili di prova svuotare il bilancio e importare il JSON con «Sostituisci i dati attuali». Verificare due righe e −30 €.
3. Trascorsi 31 minuti inviare nuovamente i due messaggi aggiornando la sola ora di notifica. Nel controllo senza ripristino entrambi sono duplicate. Dopo il ripristino il primo è duplicate ma il secondo è created, tre righe e −50 € invece di −30 €. Riscontro [replay.log](replay.log). Con riferimenti bancari distinti le prove corrispondenti del primo giro erano verdi.

Verificare la ricerca storica per la variante di `bankVariant` in worker/capture.ts:103–137,218–235 quando manca la relativa prenotazione. Il risultato estende G7 e D18 oltre il trasferimento da ospite. Non dimostra che il reinvio dei medesimi byte con ref stabile subisca lo stesso problema. Includere quest'ultimo come controllo.

## Aggiornamento sul telefono virtuale

Nella seconda sessione è stato possibile verificare le azioni anche su Android 16, inclusi modalità aereo e schermo spento. [Leggi il verbale completo e i limiti del trigger automatico](android16/README.md). La sezione precedente sul primo tentativo è mantenuta per confronto.
