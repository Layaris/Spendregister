# Ledgy · Dividi la spesa, Wallet e statistiche per paese

**12 dicembre 2026** · [Apri la guida alle dodici tavole](GUIDA.html) · [Note sulle prime tre proposte](../grafica/LEGGIMI.md)

Estrai l’archivio mantenendo le cartelle `grafica` e `grafica2` una accanto all’altra. Apri `grafica2/GUIDA.html` nel browser. Puoi scegliere una delle sei schermate, cambiare dispositivo e confrontare **Prima** e **Dopo** alla stessa scala. Sul telefono la guida si apre su **Dopo**. Se il lettore di file impedisce l’esecuzione di script locali, apri direttamente i PNG. Ogni tavola contiene entrambi i lati.

| Proposta | Desktop · 1366 × 900 | Mobile · 390 × 844 | Domanda da fare guardando la schermata |
|---|---|---|---|
| 04 · Dividi la spesa | [Minimal](04-divisione-desktop.png) | [Acqua 2](04-divisione-mobile.png) | Se aumento la quota della casa, quale altra cifra cambia? |
| 05 · Importa da Wallet | [Navy](05-wallet-desktop.png) | [Salvia](05-wallet-mobile.png) | Un pagamento del 1° novembre verrà importato? |
| 06 · Per paese | [Sakura Pop](06-paesi-desktop.png) | [Acqua 1 · Classico](06-paesi-mobile.png) | In quale paese la spesa media giornaliera è più alta? |

Partirei dalla **05**. Bastano due modifiche ai testi per chiarire la data esclusa e togliere una promessa sul numero di movimenti. Si possono valutare la nuova disposizione dei conti e le altre due proposte separatamente. Nessuna proposta è stata applicata a Ledgy.

## 04 · Dividi la spesa

Canggu Market, 1° dicembre. Sul telefono la sottocategoria della prima parte è troncata. Inserendo gli importi delle altre due, la prima cifra si aggiorna da sola. Oggi la schermata segnala se la somma torna, ma lascia da intuire quale quota cambi.

**La proposta.** Aprire nel dettaglio un pannello dedicato con negozio, conto, totale originale e controvalore. Ogni riga accosta il nome della categoria alla sua quota e all’importo. Il grafico riprende i colori delle categorie. Le percentuali restano leggibili anche senza distinguerne i colori.

| Categoria | Quota | Importo | Se Casa sale di 20.000 Rp |
|---|---:|---:|---:|
| Spesa e supermercato | 60% | 432.000 Rp | 412.000 Rp |
| Casa | 25% | 180.000 Rp | 200.000 Rp |
| Cura personale | 15% | 108.000 Rp | 108.000 Rp |
| **Totale** | **100%** | **720.000 Rp** | **720.000 Rp** |

Su desktop il totale rimane a fianco dei campi. Sul telefono si può leggere la categoria su due righe. Con testo grande il campo importo va sotto al nome. I campi secondari del movimento tornano visibili uscendo dal pannello. Conservare lo scorrimento e le eventuali modifiche in corso.

**Prima di sviluppare.** Il calcolo della prima quota è già presente in `src/pages/TxDetail.tsx`, funzione `SplitCard`, righe 466–577. Si attiva modificando gli altri importi se il residuo è positivo. Oggi togliere una riga elimina quell’importo e può lasciare un residuo. In quel caso mostrare quanto manca e tenere visibile l’errore anche mentre si scrive. Evitare di sovrascrivere una prima quota appena inserita a mano. Contare solo le parti compilate, da due a dieci. Conservare la precisione della valuta originale per il controllo della somma. Tenere il nome completo delle sottocategorie omonime nel selettore e l’etichetta accessibile di ogni campo.

## 05 · Importa da Wallet

Il caso illustrato usa un archivio sintetico di 1.248 movimenti. Ledgy ne ha già 71 dal 1° novembre 2026. Un conto è escluso. La voce «Fino al 1 nov» può suggerire che quel giorno sia compreso. «Importa 1248 movimenti» usa il totale dell’archivio anche dopo la selezione di date e conti.

**La proposta.** «Prima del 1° nov» indica il filtro. Il 31 ottobre chiude il periodo di Wallet e il 1° novembre apre quello di Ledgy. Le due linee separano i periodi, senza rappresentarne la durata. «Importa la selezione» lascia al riepilogo finale il conteggio effettivo. L’avviso sull’allineamento spiega che può cambiare il saldo dei conti scelti. Sul telefono le destinazioni vengono subito dopo il periodo. Con i tre conti dell’esempio, a 390 × 844 px la conferma è visibile senza scorrere. Con più conti la pagina si allunga.

**Prova locale sul confine di data.** In una prova separata con due record sintetici, Worker locale, database in memoria e risposte Wallet simulate, il totale di partenza era due. Ho usato un database nuovo per ciascuna selezione. Gli orari sono quelli del bilancio, `Asia/Makassar` (UTC+8).

| Pagamento di prova | Prima del 1° novembre | Tutto lo storico |
|---|---|---|
| 31 ottobre 2026, 23:59:59 · 13 € | Importato | Importato |
| 1° novembre 2026, 00:00:00 · 14 € | Escluso | Importato |

Il risultato è conforme al filtro previsto dal caso 100. L’ambiguità riguarda le etichette. La prova non ha evidenziato perdita di movimenti. Vedi `src/pages/WalletImport.tsx` righe 56–62, 170–178 e 227–234, e `worker/wallet.ts` righe 96–107 e 253–255.

**Prima di sviluppare.** Con Ledgy vuoto evitare la linea di separazione. Calcolare il giorno precedente nel calendario del bilancio, includendo cambi di mese e anno. Scegliendo tutto lo storico mantenere l’avviso sui possibili doppioni. Conservare gli avvisi su valute diverse, categorie senza abbinamento, importazione già avviata e allineamento incompleto. Distinguere nel progresso i movimenti esaminati da quelli importati. Tenere l’allineamento facoltativo con l’impostazione attuale.

## 06 · Per paese

Dal 23 ottobre al 12 dicembre, 74 spese per 2.495,20 €. Nella vista attuale il totale spicca a destra, la media si trova fra i giorni e il numero di spese. Le due classifiche hanno vincitori diversi.

| Paese | Spese | Totale | Giorni con spese | Media per giorno con spese |
|---|---:|---:|---:|---:|
| Indonesia · casa | 51 | **1.682,50 €** | 35 | 48,07 € |
| Singapore | 19 | 607,20 € | 7 | **86,74 €** |
| Thailandia | 4 | 205,50 € | 4 | 51,38 € |

**La proposta.** Mantenere l’ordine per totale e affiancare due colonne, ciascuna con la propria scala. Confrontare le barre in verticale. La barra piena del totale rappresenta 1.682,50 €, quella della media 86,74 €. Le cifre lunghe, per esempio in rupie, vanno sotto il nome del paese. I soggiorni sono in ordine cronologico dal più recente. Su desktop restano a destra, sul telefono seguono la tabella.

**Prima di sviluppare.** Conservare il selettore del periodo, il dettaglio per categoria e il collegamento ai movimenti del paese o del soggiorno. Contare una sola volta il pagamento diviso in categorie, come già previsto dal caso 345. Usare i giorni con spese per la media, anche se il soggiorno dura più a lungo. Lasciare visibili cambi mancanti, importi nelle valute originali, abbonamenti e giorni stimati. Se mancano cambi, indicare il totale come parziale. Con soli valori nulli o zero evitare di calcolare la lunghezza delle barre su un massimo nullo. Riferimenti in `src/pages/Stats.tsx`, funzione `Countries`, righe 600–657, e `shared/countries.ts`, funzione `countriesView`, righe 407–450.

## Come sono state ottenute le tavole 04–06

Le immagini di sinistra provengono dalla build locale del commit `8357b628` in Chromium su Linux. I dati sono sintetici e le risposte alle richieste dell’interfaccia sono simulate. Le statistiche provengono dai calcoli locali di Ledgy. A destra sono rappresentati prototipi HTML e CSS sullo stesso stato, con gli stessi temi, formati monetari e icone dell’app. I PNG sono esportati al doppio della risoluzione indicata per facilitare lo zoom. I controlli dentro le immagini sono illustrativi.

## Verifiche sui prototipi

- **Nomi delle categorie.** Nel rendering iniziale a 390 px il testo «Cibo e bevande › Spesa e supermercato» richiede 296 px e ne ha 140 a disposizione. La proposta mostra «Spesa e supermercato» su due righe. Il percorso completo rimane da mostrare nel selettore.
- **Telefoni più corti.** Ho provato anche una variante a 360 × 740 px, riducendo gli spazi verticali e mantenendo pulsanti alti almeno 44 px. La barra inferiore inizia a 680 px. Senza scorrere, il bordo inferiore di «Dividi» passa da 702 a 666 px e quello del comando di importazione da 764 a 666 px. Queste misure riguardano solo i dati dell’esempio e la tastiera chiusa. Nei PNG si vede la versione a 390 × 844 px, più ariosa.
- **Dimensioni e contrasto.** Su 15 larghezze da 320 a 1440 px nei sei temi, le tre proposte hanno superato 270 verifiche di impaginazione senza scorrimento orizzontale o importi spezzati. Altre 48 verifiche hanno usato, separatamente, rupie come valuta di visualizzazione o caratteri ingranditi del 25%. A 740 px di altezza ho verificato anche le due varianti compatte in 60 combinazioni. Su 1.038 campioni di testo visibile il contrasto minimo rilevato è stato 4,77∶1 per testo normale e 10,93∶1 per testo grande. I campioni si riferiscono alle schermate proposte e non certificano l’accessibilità dell’app.
- **Guida.** In Chromium con risorse locali e indirizzi simulati ho controllato le 72 combinazioni di schermata, dispositivo e modalità a due larghezze. Ho verificato anche la navigazione con Tab e frecce e l’elenco dei dodici PNG con JavaScript disattivato. Tutte le dodici schermate incluse nelle sei nuove tavole coincidono pixel per pixel con le acquisizioni.

I controlli riguardano la leggibilità e l’impaginazione dei prototipi. Rimangono da provare l’interazione con la tastiera del dispositivo, il lettore di schermo, la modalità discreta, i messaggi di errore reali e il ritorno alla schermata precedente. I confronti mobili simulano la dimensione dello schermo in Chromium. La prova del filtro Wallet è separata dalle schermate e usa soltanto dati locali.
