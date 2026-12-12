# Ledgy · Audit funzionale del 12 dicembre 2026

**Fascicolo temporaneo per la verifica.** La PR è di sola documentazione con prove ripetibili, log di dati sintetici, due proposte di ottimizzazione in formato patch e confronti grafici. Non eseguire il merge di questo ramo. [Istruzioni per Claude](PROMPT-CLAUDE.md).

La prima sessione ha usato `bfdb2072`, la seconda `8357b628` sul ramo predefinito `claude/friendly-johnson-c89c0f`. La modifica intervenuta tra le due riguarda lo scorrimento di Movimenti e i relativi test. Non abbiamo rieseguito ogni caso della prima sessione su ogni revisione. Tutti gli importi dei casi sono artificiali. Vedere le guide prima di ripetere i test. Non usare database esistenti, indirizzi di cattura personali o servizi reali.

## Come leggere i risultati

Ci sono 25 schede con identificativi G, S e T. Non equivalgono a 25 cause indipendenti. In 24 schede sono stati osservati scostamenti funzionali o contabili in condizioni specifiche. T2 documenta una perdita di precisione nel file scaricato, con impatto su MacroDroid da verificare. Il comportamento delle notifiche dipende dal testo. I casi con due schede richiedono sovrapposizione e quelli con un simulatore esterno sono scenari controllati. I numeri citati nei rapporti rimandano alle regressioni e ai precedenti presenti nel repository, non a una nuova indicizzazione di tutti i vecchi audit.

**Una quadratura corretta può nascondere un errore.** Se l'app duplica una rata o omette venti movimenti e modifica il saldo iniziale, la somma può essere coerente con il database. Controllare separatamente identità delle righe, date, quote, saldo iniziale, tasso, totale speso e coda dopo riapertura.

| Ordine suggerito | Casi e conseguenza | Prova discriminante |
|---|---|---|
| 1 | S8–S9, cancellazione persa o modifica confermata sovrascritta | Ritardare la risposta, riaprire, confrontare la coda dopo sincronizzazione. Il vecchio negozio può causare una rata aggiuntiva. |
| 2 | S1, S5, G4–G6, aperture e movimenti duplicati su unione o importazione | Wallet 420 → 840 €, due copie dello stesso conto 420 → 920 €, rettifica 500 → 1.000 €. Verificare anche il prelievo a quattro lati di G6. |
| 3 | S2, S6, S7, costo di un abbonamento conteggiato male | Rata da 45 € che diventa 90 €, oppure 49 € reali respinti con 11 quote. Cambiare ordine, ora e conto archiviato. |
| 4 | S4, S10–S12, storico Wallet incompleto con saldo apparentemente corretto | Interrompere dopo 100 su 120. Separatamente, variare i dati alla fonte tra pagine. |
| 5 | G1–G3, G7, T1, T3, copie divise e ricevute con lo stesso riferimento | 80 € diventano 100 o 160 €. Dopo un ripristino −30 € diventano −50 € al reinvio dopo 31 minuti (estensione di G7 nel fascicolo T). |
| 6 | T4–T6, segno o stato sbagliato nelle notifiche | Uscita da 28,50 € trasformata in entrata, rimborso addebitato o accreditato prima dell'esito. |
| 7 | S3, perdita del cambio dell'accredito | Modificare l'uscita con tasso noto solo sull'altra gamba. Da 70 € a zero anziché 84 € a parità di tasso. |
| Verifica separata | T2, identificativi MacroDroid | Dieci numeri distinti nei modelli diventano uno nei download. Non è dimostrato che questo blocchi l'importazione. |

## Rapporti e prove

- [G1–G7, divisioni, unioni, saldi e backup](gravi/RAPPORTO.md) · [Riproduzione](gravi/RIPRODUZIONE.md).
- [S1–S12, Wallet, ricorrenze, cambi, offline e più schede](secondo/RAPPORTO.md) · [Riproduzione](secondo/RIPETI.md) · [Secondo riscontro S1–S7](replica/README.md).
- [T1–T6, notifiche, reinvii, comando iPhone e file MacroDroid](telefoni/LEGGIMI.md) · [Dispositivo virtuale Android 16](telefoni/android16/README.md) · [Azioni su OpenJDK](telefoni/jvm/LEGGIMI.md).
- [Viaggi offline](ottimizzazione/qualita.md) e [Ricerca Movimenti e verifica combinata](qualita2/LEGGIMI.md). Sono modifiche proposte da valutare in un clone separato. I tempi sintetici non predicono i tempi dell'intera schermata.
- Le proposte grafiche sono solo per il proprietario, senza implementazione. Nella PR e nello ZIP grafico aprire `grafica2/GUIDA.html` con `grafica` e `grafica2` affiancate. Lo ZIP tecnico omette le immagini dei mockup.

Fra i controlli superati ci sono 771 verifiche aritmetiche su 700 operazioni, 32 combinazioni di rettifica, 388 confronti tra copia e server, 15 prove sui formati di consegna, 16 scenari sui lotti iPhone e la rotazione dell'indirizzo. Restano da provare il comando su iPhone fisico e la catena completa da una vera app bancaria. Nessun accesso ai dati finanziari del proprietario.

## Ultima verifica delle ottimizzazioni

Su 8357b628, in un clone con le sole ottimizzazioni applicate, sono passati build, controllo dei tipi, 665 test unitari e 478 test di integrazione in un unico giro finale. La suite integrata ha impiegato 210,45 secondi su D1 nuovo con limite temporaneo di 180 secondi per singolo test. I due timeout delle esecuzioni precedenti sono documentati per confronto. I test esistenti superati non coprono automaticamente i nuovi esempi finanziari.

Per Viaggi valutare insieme `ottimizzazione/qualita.patch` e, subito dopo, `qualita2/viaggi-precisione.patch`. La prima da sola cambia l’ordine delle somme nel caso limite di millesimi frazionari provenienti da import. Nella verifica su 288 combinazioni costruite per questo caso, le differenze scendono da 42 a zero con il secondo intervento. Per Ricerca l'unico file da applicare è `qualita2/ricerca.patch`. Vedere [istruzioni e limiti delle misure](qualita2/LEGGIMI.md).

## Limiti utili per la verifica

S2 usa un conto già archiviato preparato tramite API. S7 richiede una seconda suddivisione ottenuta via API, la schermata ordinaria propone di riunire le quote. S10 si verifica anche se Wallet resta invariato. S11 e S12 richiedono cambiamenti della fonte fra le pagine. Per G4 su un conto già popolato serve chiarire la regola di unione prima di proporre modifiche. Le proposte di layout sono prototipi, le schermate mobili sono rendering Chromium a dimensioni di telefono.

Per evitare di scambiare problemi di laboratorio per difetti del prodotto, il mancato avvio automatico osservato nell'emulatore non è incluso fra i 24 scostamenti. Le azioni isolate sono riuscite con errore HTTP, risposta persa e modalità aereo. Le prove di protocollo su iPhone non certificano il funzionamento di Comandi Rapidi su iOS.
