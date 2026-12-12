# Seconda sessione · Movimenti, saldi e sincronizzazione

**12 dicembre 2026** · Clone del ramo predefinito `claude/friendly-johnson-c89c0f` al commit `8357b6288bbb113bbc552f5c327dd515c041af04`. Worker e D1 nuovi, solo dati sintetici. I numeri di riga sono per questo commit. [Ambiente e comandi](RIPETI.md). Le prove su Wallet usano il vero importatore di Ledgy e un simulatore del servizio esterno. I cambi e i casi di interruzione sono controllati. Non sono stime di frequenza in produzione.

### Come leggere gli esiti

Tutti i dodici scenari seguenti sono stati riprodotti in laboratorio. Le cause suggerite vanno convalidate sul ramo usato per la correzione. Le righe sotto riportano possibili effetti sullo stesso saldo, quindi non sommare gli scostamenti né considerarli incidenti avvenuti su dati reali.

**Ambito delle prove.** In Chromium ho verificato le schermate Wallet di S1 e S10–S12 e le operazioni in attesa di S8 e S9. Per S1 il passaggio fra profili è avvenuto tramite API. Per S2–S7 ho interrogato il Worker direttamente. Le notifiche di questa sessione sono richieste al punto di ingresso usato da MacroDroid, con testo sintetico. Non verificano l’invio da Android.

| Prove | Condizione necessaria | Effetto sul caso sintetico |
|---|---|---|
| S1 | Unisci, poi nuovo import con i valori suggeriti | Patrimonio 840 € contro 420 € |
| S2 | Spesa già arrivata, conto previsto archiviato | Spesa 90 € contro 45 € |
| S3 | Due quotazioni di cui una assente | Accredito valorizzato 0 € contro 84 € |
| S4 | Divisione mentre Wallet toglie un movimento | Spese 139 € contro 119 € |
| S5 | Due avvii concorrenti, destinazioni diverse | Patrimonio 840 € contro 420 € |
| S6 | Seconda quota con orario anteriore | Spesa 90 € contro 45 € |
| S7 | Undici quote generate in due passaggi via API | Resta la stima di 45 € invece di registrare 49 € |
| S8 | Eliminazione prima della risposta, interruzione | Resta una spesa da 42 € |
| S9 | Vecchia modifica e nuova correzione sovrapposte | Saldo −105 € contro −60 € col rinnovo |
| S10 | Interruzione e riapertura, Wallet invariato | Mancano 20 spese |
| S11 | Annullamento o cambio prezzo fra due pagine | 80 € o 40 € di spese in eccesso |
| S12 | Sostituzione fra pagine a conteggio invariato | Acquisto da 40 € assente, resta quello da 80 € |

## S1 · Un secondo import da Wallet raddoppia il patrimonio dopo Unisci

**Alta.** Variante non coperta dai casi 200, 294 e 312. Diversa da G5, dove si contava due volte la stessa apertura già durante l'accesso.

1. Creare un conto «Viaggio» da zero euro in un account. Creare un altro «Viaggio» vuoto nell'ospite.
2. Nell'ospite importare da Wallet «Banca Cedro» nella destinazione «Viaggio». Saldo 420 €, una spesa di 80 €, apertura calcolata 500 €.
3. Accedere all'account con Unisci. Il saldo è ancora 420 €. Rifare l'importazione della stessa banca con le scelte suggerite, compreso l'allineamento dei saldi.

**Atteso.** Ledgy ripropone «Viaggio». Il saldo aggregato resta 420 €.

**Osservato.** L'accesso ha perso il collegamento a Wallet. Ledgy propone «Conto nuovo» e crea un conto con 420 € di apertura accanto ai 420 € già in «Viaggio». Totale 840 €, una sola spesa. Scegliere «Tutti» dà lo stesso esito. Tenere l'ospite o sostituire i dati dell'account conserva il collegamento e i 420 €.

**Codice.** `worker/guest.ts:100–106,130–165` unisce per nome e valuta e somma le aperture senza trasferire i codici Wallet del conto assorbito. `worker/wallet.ts:113–114,147–158,392` non ritrova il conto, lo ricrea e gli assegna il saldo. Verificare anche la conservazione degli altri codici già associati al conto di destinazione e i conflitti con conti collegati diversi.

[Prova API](prova/wallet_profili.py) · [Esiti unione](esiti/wallet_profili.jsonl) · [Verifica con i selettori reali in Chromium](prova/conferme_ui.cjs) · [Esiti UI](esiti/conferme_ui.jsonl).

## S2 · Un addebito da 45 € si conta due volte se il conto dell'abbonamento è archiviato

**Alta per profili con un abbonamento su conto archiviato.** Interazione fra i casi 236, 288 e 336. Ho preparato questo stato tramite aggiornamento del conto con `archived: true` (`worker/catalog.ts:228,272`). Nei controlli correnti dei conti non ho trovato un comando per archiviarli (`src/pages/More.tsx:208–253`). Il formato di backup conserva il campo (`worker/backup.ts:35`). Non ho provato a creare questa situazione ripristinando un backup.

1. Confermare un abbonamento automatico da 45 € con scadenza oggi su «Riserva». Archiviare «Riserva» lasciando «Contanti» principale.
2. Registrare in «Contanti» 45 € allo stesso negozio oggi. Ripetere la prova in un altro profilo con una notifica bancaria da 45 €.
3. Eseguire il cron di Ledgy due volte.

**Atteso.** Un solo addebito da 45 € sul conto principale. Se la corrispondenza non è certa, chiedere una scelta senza sommare una seconda volta la rata.

**Osservato.** Una spesa confermata e una rata da rivedere, entrambe da 45 € su «Contanti». Saldo −90 €, spese 90 €. Succede sia con l'inserimento manuale sia con la notifica. Se la stessa spesa reale arriva dopo il primo cron, o se l'abbonamento specifica già il conto principale, resta solo −45 €.

**Codice.** `worker/recurring.ts:300–301,312–323` cerca pagamenti sul vecchio conto. L'inserimento alle righe 333–337 usa invece il conto principale. Il percorso inverso a riga 412 confronta il conto effettivo della rata. Verificare la stessa scelta in `shared/recurring.ts:248–254` e nei promemoria. Un pagamento su un terzo conto attivo non deve sopprimere il rinnovo.

[Prova](prova/abbonamenti.py) · [Esiti archivio](esiti/abbonamenti.jsonl).

## S3 · Correggere un giroconto cancella il cambio noto dell'altro lato

**Alta quando manca una quotazione.** Estende i casi 167, 227, 295 e 338.

1. Importare due lati di uno stesso giroconto su conti in euro. Uscita di 100 CHF il 1° gennaio senza controvalore disponibile. Entrata di 100 CHF il 2 gennaio con controvalore di 70 € e tasso 0,70 fornito da Wallet. Tenere disattivato l'allineamento.
2. Nel dettaglio correggere l'uscita a 120 CHF. Date, valuta e conto non cambiano.

**Atteso.** Se l'importo dell'entrata segue quello dell'uscita, deve valere 120 × 0,70 = 84 € al suo cambio noto. La quotazione del 1° gennaio resta da recuperare.

**Osservato.** L'accredito sale a 120 CHF ma perde tasso e controvalore. Il saldo in euro del suo conto passa da 70 € a zero. Modificando invece l'entrata, i due lati ricevono il cambio del 2 gennaio, anche l'uscita del giorno precedente. Se entrambi i cambi sono noti, la stessa modifica dà −78 € e +84 € ai rispettivi cambi 0,65 e 0,70. Cambiare la sola ora mantiene i dati.

**Codice.** `worker/transactions.ts:797–818`. La condizione `keepOwn` richiede anche il cambio del lato modificato. Se questo manca si copia sull'altro lato il valore nullo. Verificare conversione, stato, data del tasso e motivi di revisione distintamente per ciascun lato.

[Prova](prova/cambio.py) · [Esiti parziale](esiti/cambio.jsonl).

## S4 · Una quota sopravvive alla rimozione del suo pagamento durante l'importazione

**Alta con due operazioni sovrapposte.** Variante dei casi 313 e D01. La sequenza è ripetuta tramite API, intercalando la divisione fra due pagine.

1. Importare 120 righe Wallet, una da 80 € e 119 da 1 €. Dopo la prima pagina dividere l'acquisto da 80 € in 60 + 20 da un'altra schermata.
2. Nel simulatore il pagamento da 80 € sparisce prima della pagina successiva. L'app rilegge i 119 acquisti rimasti e chiama la pulizia. Verificare saldi prima e dopo l'allineamento.

**Atteso.** Se la pulizia elimina il pagamento, nessuna sua quota deve restare. Se prevale la modifica manuale, segnalare il conflitto e conservare il gruppo intero.

**Osservato.** Si elimina la testa da 60 € ma la quota da 20 € resta collegata a un movimento inesistente. Anche il delta di sincronizzazione annuncia una sola rimozione. Si contano 120 righe e 139 € di spese invece di 119 e 119 €. L'allineamento riporta il saldo a 881 € variando l'apertura, ma le spese restano a 139 €. Senza divisione la stessa prova termina a 119 righe, 119 € di spese e saldo 881 €.

**Codice.** `worker/transactions.ts:1049–1062` crea le quote senza replicare l'identificativo Wallet. `worker/wallet.ts:320–339` cancella per identificativo esterno solo la testa. Verificare anche etichette e assegnazioni ai viaggi, evitando cancellazioni alla cieca di modifiche più recenti.

[Prova](prova/wallet_quote.py) · [Esiti](esiti/wallet_quote.jsonl).

## S5 · Due importazioni in parallelo possono assegnare lo stesso conto Wallet a due conti esistenti

**Alta in caso di concorrenza.** Le protezioni dei casi 246 e 312 coprono separatamente la creazione simultanea e la riassegnazione in serie. Qui le operazioni si sovrappongono su due destinazioni già esistenti.

1. Creare «Viaggio» e «Casa» a saldo zero. Preparare due importazioni dello stesso conto Wallet, 420 € con una sola spesa da 80 €.
2. Una scheda sceglie «Viaggio», l'altra «Casa». Inviare contemporaneamente le richieste di avvio. Concludere pagine e allineamento per ogni importazione accettata.

**Atteso.** Una sola destinazione accetta il collegamento. L'altra riceve un conflitto come nella prova in serie. Totale 420 € con una sola spesa.

**Osservato.** In 7 tentativi su 12 entrambe le richieste sono riuscite, due conti marcati con la stessa banca e patrimonio di 840 €. Una sola spesa. In serie la seconda richiesta riceve 409. Nelle tre coppie di richieste entrambe verso «Conto nuovo» il patrimonio resta 420 €. Il numero di ripetizioni che riproducono il problema dipende dai tempi di esecuzione.

**Codice.** `worker/wallet.ts:158–178,186–191`. Il controllo dei collegamenti e la loro scrittura sui conti esistenti avvengono in momenti separati. Controllare l'esclusività al momento della scrittura e prima dell'allineamento, includendo la variante mista con «Conto nuovo».

**Variante sequenziale di G5 con origine Wallet dimostrabile.** Importare la stessa banca da 420 € nell'account e nell'ospite prima di Unisci. Il risultato immediato è di 920 €, una spesa da 80 € e due aperture da 500 €. Se il proprietario ha rinominato «Banca Cedro» in «Viaggio» restano due conti con lo stesso codice Wallet, altrimenti un solo conto con apertura 1.000 €. Il confronto fra codici condivisi è rilevante in `worker/guest.ts:130–165,200–209`.

[Prova](prova/wallet_legami.py) · [Esiti](esiti/wallet_legami.jsonl).

## S6 · Cambiare l'ora di una quota raddoppia un rinnovo

**Alta.** Variante dei casi 81, 187, 214 e 334.

1. Lasciare che il cron inserisca alle 09:00 la rata automatica da 45 € di Palestra Cedro.
2. Dividerla in 30 € e 15 € con due categorie. Aprire la quota da 15 € e spostarla alle 08:00 dello stesso giorno.
3. Registrare il pagamento effettivo di 45 € tramite notifica oppure a mano, stesso conto e negozio.

**Atteso.** La rata stimata viene sostituita e si mantengono le due quote effettive. Saldo −45 €.

**Osservato.** Restano tre movimenti confermati, la rata da 30 + 15 e la spesa effettiva da 45. Saldo −90 € sia a mano sia via notifica. Lo stesso accade spostando alle 10:00 la parte da 30 €. Lasciare le due ore uguali oppure spostare alle 10:00 la parte da 15 € dà il saldo corretto.

**Codice.** `worker/recurring.ts:382–407`. Il primo elemento di un gruppo ordinato per data e ora può essere la seconda quota. Solo la testa originale possiede il codice esterno della rata. Verificare la ricerca della testa per identità e non per posizione, anche per la conferma esplicita del rinnovo.

## S7 · Oltre dieci quote il pagamento reale non viene accettato

**Media, caso limite verificato via API.** Variante dei casi 187 e 213. Il Worker accetta entrambe le divisioni. Nel dettaglio corrente, quando la spesa risulta già divisa, viene offerto solo «Riunisci in una spesa» (`src/pages/TxDetail.tsx:518–537`, `worker/transactions.ts:485–486`). Non è dimostrato che l’utente possa creare undici quote dalla schermata ordinaria.

1. Dividere una rata da 45 € in dieci quote con categorie, una da 9 € e nove da 4 €. Dividere una da 4 € in altre due da 2 €.
2. Inviare la spesa effettiva da 49 € a mano o come notifica. L'importo rientra nella tolleranza per il rinnovo.

**Atteso.** Registrare 49 € in totale, mantenendo il pagamento effettivo. Se il riparto non è possibile, portarlo in revisione o avvisare quando si compie l'operazione incompatibile.

**Osservato.** Entrambe le vie rispondono con HTTP 400 «Servono da 2 a 10 parti». La ricevuta non passa, restano 45 € stimati. Nel controllo con dieci quote lo stesso pagamento viene accolto e il saldo passa a −49 €. Non è stata verificata la reazione delle code native a questo errore.

**Codice.** `worker/recurring.ts:461–470` tenta di replicare in un solo passaggio tutte le quote. `worker/transactions.ts:1022` applica il limite alla singola divisione. Il ripristino dopo l'errore in `worker/transactions.ts:661–670` e `worker/capture.ts:500–506` toglie la registrazione.

[Prova S6 e S7](prova/rata_divisa.py) · [Esiti](esiti/rata_divisa.jsonl).

## S8 · Una spesa eliminata mentre è in viaggio ricompare dopo il ritorno della rete

**Alta.** Estensione di D03. Prove in Chromium, pulsanti reali e controllo della coda in sola lettura. Il ritardo è imposto solo per rendere ripetibile l'ordine degli eventi.

**Due schede, stesso browser.** Lasciare aperte A e B sullo stesso profilo. In A salvare una spesa da 42 € e sospendere il POST prima della consegna. In B aprire il dettaglio provvisorio della stessa spesa e scegliere «Elimina movimento» → «Elimina davvero». Far mancare la rete alla DELETE di B. Dopo l'avviso «Eliminato sul telefono», rilasciare il POST di A. Ripristinare la rete e provocare l'invio della coda.

**Atteso.** La cancellazione resta in attesa fino alla conferma del server. Zero movimenti, saldo zero dopo la riconnessione.

**Osservato.** B ha scritto il marcatore `drop=true`. Alla risposta, A rimuove la voce intera e quindi anche il marcatore. Una sola DELETE tentata, nessun reinvio, coda vuota, una spesa da 42 € e saldo −42 €. Consentendo la prima DELETE, il saldo torna zero.

**Una sola scheda.** Il Worker ha già scritto la spesa ma la risposta tarda e la sincronizzazione è offline. Sul dettaglio ancora provvisorio premere «Elimina davvero». L'app torna alla schermata precedente ma non ha ancora confermato l'operazione. Chiudere la scheda prima della risposta e riaprire. Il marcatore non è ancora stato scritto, resta −42 € a coda vuota. Lasciando la scheda aperta fino alla risposta il saldo torna correttamente a zero.

**Codice.** `src/outbox.ts:150,166–184,217–231,250` tiene in memoria gli invii per scheda e toglie una voce per codice senza ricontrollare se sia stata marcata da eliminare. `src/pages/TxDetail.tsx:129–145` attende la risposta prima di registrare la cancellazione, pur chiudendo subito il dettaglio. `worker/transactions.ts:931–942` sa gestire la cancellazione tramite codice se la richiesta lo raggiunge. Verificare il mantenimento persistente dell'intenzione di eliminare prima di uscire dal dettaglio e la rimozione condizionata della voce da parte di chi ha inviato.

[Due schede](prova/coda_browser.cjs) · [Esiti schede](esiti/coda_browser.jsonl) · [Chiusura](prova/chiusura.cjs) · [Esiti chiusura](esiti/chiusura.jsonl).

## S9 · Il reinvio delle vecchie modifiche annulla una correzione confermata e può far aggiungere una rata

**Alta se il negozio identifica un rinnovo.** Correzione incompleta del caso di sovrascrittura affrontato il 10 dicembre. La coda di questo dettaglio salva solo testi, negozio, carta ed etichette. L'effetto sul saldo avviene quando il cron legge il nome errato.

1. In una sola scheda creare una spesa da 15 € e una da 45 €, entrambe inizialmente con nomi generici. Confermare una rata automatica di Palestra Cedro da 45 € per oggi sullo stesso conto.
2. Senza rete cambiare i due negozi in «Prima in attesa» e «Seconda in attesa». Al ritorno della rete rallentare l'invio della prima modifica.
3. Prima che la prima risposta arrivi, salvare online per il secondo movimento il nome corretto «Palestra Cedro». Controllare che il Worker lo abbia recepito e la relativa modifica sia uscita dalla coda. Lasciare proseguire il primo invio e poi eseguire il cron.

**Atteso.** Il nome definitivo resta sul server. L'addebito è già pagato. Due spese, saldo −60 €.

**Osservato.** Il vecchio «Seconda in attesa» viene inviato dopo «Palestra Cedro». Il cron aggiunge altri 45 €. Tre spese, saldo −105 € e coda vuota. Senza sovrapposizione rimane −60 €. La stessa sovrascrittura è verificata sulla descrizione, senza effetto monetario in quel controllo.

**Codice.** `src/outbox.ts:323–342` rimuove la vecchia modifica dalla coda dopo il salvataggio, ma il ciclo `flushEdits` alle righe 344–363 usa ancora l'elenco iniziale. Verificare l'esistenza e la versione dei campi subito prima di ogni invio e il caso di due invii concorrenti dello stesso campo. Gli ingressi sono in `src/pages/TxDetail.tsx:78–82`, `src/api.ts:159,193` e `src/App.tsx:99–106`.

[Prova](prova/coda_browser.cjs) · [Esiti modifiche](esiti/coda_browser.jsonl) · [Importo e conto senza rete, controlli negativi](esiti/conferme_ui.jsonl).

## S10 · Riprendere un import interrotto può lasciare fuori le pagine mancanti

**Alta per la completezza dello storico.** Prova in Chromium. L'archivio Wallet resta identico durante l'intero test. Si interrompe solo la seconda richiesta.

1. Partire da Ledgy vuoto e da Wallet con 120 spese consecutive da 1 € dal 1° gennaio, apertura 1.000 €, saldo 880 €. Dopo le prime 100 righe simulare un errore 503 sulla pagina successiva. Chiudere la pagina.
2. Riaprire Importa da Wallet, leggere di nuovo e usare la selezione predefinita. Premere «Importa 120 movimenti».

**Atteso.** Rendere possibile la ripresa dei 20 movimenti mancanti o spiegare prima dell'allineamento che il filtro corrente non riprenderà l'importazione interrotta.

**Osservato.** Il filtro si è impostato su «Fino al 1 gen». La pagina segnala «Importati 0 movimenti» e saldi allineati, senza segnalare i 20 ancora mancanti. Rimangono 100 spese, saldo 880 € e apertura 980 €. Nel test, scegliendo «Tutti», si recuperano esattamente i 20 pagamenti e l'apertura torna a 1.000 €. Non applicare automaticamente «Tutti» se esistono anche movimenti di altre origini sovrapposti.

**Codice.** `src/pages/WalletImport.tsx:40,56,105,234` propone il filtro in base a qualunque storico presente ma mostra sempre il totale del servizio. `worker/wallet.ts:204,255,392` importa dai più vecchi, esclude il giorno limite e corregge comunque l'apertura. Confrontare con la procedura di ripresa descritta in `docs/DEPLOY.md:83`. La prova riguarda la riapertura della pagina, non il pulsante di nuovo tentativo lasciato nella stessa pagina.

## S11 · La seconda lettura di Wallet conserva un pagamento annullato o un vecchio prezzo

**Alta per lo storico.** Variante del caso 313 e D01. Richiede una modifica esterna tra la prima e la seconda pagina. Il simulatore cambia e poi rimane stabile. La prova di controllo usa lo stesso archivio finale fin dall'inizio.

1. Partire da una spesa da 80 € e 119 da 1 €. Dopo la prima pagina aggiungere 1 € in fondo e contemporaneamente impostare sulla prima spesa lo stato Wallet `void` oppure cambiarne il prezzo da 80 a 40 € mantenendo il codice.
2. Il numero di righe passa da 120 a 121. Ledgy lo rileva, legge di nuovo entrambe le pagine e chiama la pulizia.

**Atteso e osservato.**

| Situazione | Archivio finale importato da zero | Durante l'import | Saldo finale uguale |
|---|---:|---:|---:|
| Annullata | 120 spese, 120 € | 121 spese, 200 € | 880 € |
| Prezzo corretto | 121 spese, 160 € | 121 spese, 200 € | 840 € |
| Rimossa interamente, controllo | 119 spese, 119 € | 119 spese, 119 € | 881 € |

L'allineamento assorbe gli scostamenti variando l'apertura. L'acquisto annullato rimane attivo e il prezzo precedente non viene aggiornato.

**Codice.** `worker/wallet.ts:250–256,309` scarta le righe annullate e salta quelle già note, ma restituisce gli identificativi di tutte le righe. `src/pages/WalletImport.tsx:86,95–99` tratta gli identificativi ricevuti come elenco delle righe da conservare. Distinguere i record validi da quelli solo letti e verificare i dati scritti da questa importazione senza sovrascrivere correzioni manuali o vecchie importazioni.

## S12 · Sostituzione a parità di numero di movimenti non rilevata

**Alta per lo storico, dipende dal cambiamento di Wallet durante la lettura.** Anche qui il simulatore cambia fra la prima e la seconda pagina. A differenza di S11, il totale non cambia e non parte il secondo giro.

1. Usare lo stesso archivio di 120 righe di S11. Dopo la prima pagina sostituire l'acquisto da 80 € con un altro acquisto da 40 €, con altro negozio e altro codice nello stesso giorno. Il totale delle righe resta 120.
2. Terminare l'importazione e confrontare con l'archivio finale importato separatamente da zero.

**Atteso.** Il nuovo acquisto da 40 € e 119 spese da 1 €. Totale 159 €, apertura 1.000 €.

**Osservato.** Resta l'acquisto originario da 80 €, manca quello nuovo. Totale 199 €, apertura 1.040 €. In entrambe le prove saldo 841 €. L'interfaccia segnala 120 movimenti importati e saldo allineato.

**Codice.** `src/pages/WalletImport.tsx:82–86,99–105` usa il totale come indicatore di modifica. `worker/wallet.ts:300–309` sovrappone dieci righe, quindi non vede la sostituzione all'inizio. Valutare se il servizio fornisce una versione dell'archivio o un riferimento temporale. In mancanza di questo, esplicitare i limiti del controllo e offrire una verifica finale facoltativa, tenendo presenti i limiti dell'API.

[Prove UI S10–S12](prova/wallet_ui.cjs) · [Archivio fittizio](prova/wallet_locale.py) · [Esiti](esiti/wallet_ui.jsonl).

## Controlli e limiti dell'interpretazione

**Copia locale.** [sincro.cjs](prova/sincro.cjs) applica i cambi alla classe reale `LocalDb` e confronta separatamente saldi, flussi, movimenti e assegnazioni ai viaggi. Sono passati tutti i [388 confronti](esiti/sincro.jsonl) in 97 stati. La prova include movimenti in EUR, USD, SGD e IDR su conti in valuta diversa, invio ripetuto con lo stesso codice, etichette, spostamenti, divisioni, riunioni e scaricamento a pagine durante quattro modifiche concorrenti. Questo controllo riguarda la copia dei dati in memoria. S8 e S9 esercitano separatamente le scritture in attesa del browser.

**Esame del D1 locale.** A Worker spento, [riscontri.py](prova/riscontri.py) cerca dieci situazioni persistenti sui soli dati sintetici e ricalcola direttamente i totali contabili. [Tutte e dieci erano presenti](esiti/riscontri.jsonl). Zero differenze fra i totali memorizzati e le somme delle righe attive per conto e valuta. I problemi osservati riguardano le righe scelte, le aperture e la valorizzazione. Il controllo aritmetico da solo non potrebbe individuarli. S3 richiede la storia di una quotazione e S10 viene corretto nell'ultimo passaggio della prova, quindi vanno letti nei relativi verbali.

### Comportamenti da chiarire, fuori dai dodici scenari

- [Cambio di frequenza](esiti/abbonamenti.jsonl). Cambiare un addebito automatico da mensile a settimanale conserva come prima scadenza il mese successivo. Un annuale diventato mensile conserva come prima scadenza l'anno successivo. La selezione modifica la frequenza ma non specifica se spostare la prossima scadenza già prevista. Chiarire il comportamento desiderato con il proprietario prima di toccarlo.
- [Importazione parziale](esiti/wallet_profili.jsonl). Dopo aver sommato due conti Wallet (420 + 240 €) in un unico conto Ledgy, escludere il secondo all'import successivo con allineamento attivo porta il saldo da 660 a 420 €. Disattivando l'allineamento o includendo entrambi resta 660 €. La richiesta esplicita di allineare i conti selezionati rende il caso ambiguo. Valutare un avviso.
- [Wallet e abbonamenti](esiti/wallet_profili.jsonl). Importare una spesa da 45 € con «Tutti» prima del cron dà 45 €, dopo il cron dà 90 €. La pagina avverte espressamente che «Tutti» può sommare spese già presenti. Non applicare una deduplicazione automatica su questi soli dati, perché anche due spese vere possono coincidere.
