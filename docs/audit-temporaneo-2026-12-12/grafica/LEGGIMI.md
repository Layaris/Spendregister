# Ledgy · Tre proposte per l’interfaccia

**12 dicembre 2026** · [Apri la guida visuale](GUIDA.html)

Estrai l’archivio e apri `GUIDA.html` lasciando i sei PNG nella stessa cartella. La guida funziona senza rete. Scegli schermata e dispositivo, poi usa **Affiancati**, **Prima** o **Dopo**. Sul telefono puoi alternare le due immagini mantenendo lo stesso ingrandimento. I comandi disegnati dentro le tavole sono esempi grafici.

| Proposta | Desktop · 1366 × 900 | Mobile · 390 × 844 | Decisione da prendere |
|---|---|---|---|
| 01 · Da rivedere | [Salvia](01-rivedere-desktop.png) | [Acqua 1 · Classico](01-rivedere-mobile.png) | Le due registrazioni sono la stessa spesa? |
| 02 · Carte e banche | [Acqua 2](02-carte-desktop.png) | [Minimal](02-carte-mobile.png) | Cosa si riferisce al mese e cosa allo storico? |
| 03 · Viaggi | [Navy](03-viaggi-desktop.png) | [Sakura Pop](03-viaggi-mobile.png) | Quanto costa una giornata rispetto al solito? |

Le tre proposte si possono valutare separatamente. Partirei da **Da rivedere**. Unendo due spese si conserva l’originale e si elimina la copia. Mostrare le due righe prima della scelta riduce il rischio di decidere senza vedere quale movimento resterà. Per un intervento più circoscritto, la prima modifica utile è scrivere «nello storico» accanto ai conteggi delle carte.

## 01 · Da rivedere

**Il caso.** Bali Buda compare come possibile doppione. Sulla scheda attuale è visibile una sola spesa da 16,25 €. Il comando per confermare tre movimenti è in alto, ma non si vede subito quali siano i tre interessati.

**La proposta.** Il confronto mostra la registrazione manuale delle 13:21 e la notifica delle 13:23, entrambe su Wise, entrambe da 325.000 Rp. Gli importi sono allineati e la frase sopra i pulsanti anticipa quale riga resta. «Unisci le spese» e «Tienile entrambe» hanno lo stesso peso visivo. Due minuti di distanza sono un indizio, la decisione resta all’utente.

- Sul computer le tre decisioni sono a sinistra. A destra i tre pronti si leggono per intero prima della conferma collettiva.
- Sul telefono si alternano «Da decidere» e «Pronti». Serve un tocco in più per la conferma collettiva. Se ci sono soltanto pronti si entra direttamente nella loro scheda.
- Le scelte rapide di categoria conservano il gesto attuale. Il titolo «Da controllare per regola» è comune ai tre esempi. Con motivi diversi, mostrare il motivo di ciascuna riga. Il selettore completo mantiene una conferma esplicita. Aprendo una riga pronta si può ancora confermare, correggere o scartare quel movimento.

**Da verificare prima dello sviluppo.** Il confronto richiede la riga originale indicata da `duplicate_of`. Usare la copia locale quando disponibile ed evitare una richiesta per ciascuna scheda. Se l’originale manca o è stato eliminato, mostrare lo stato e lasciare inattiva l’unione. Se i nomi dei negozi differiscono, tenerli su righe distinte. Per i pronti usare `readyToConfirm` e soltanto gli identificativi caricati. Sopra le 200 righe, distinguere il numero mostrato dal totale in attesa. Se arriva una notifica durante la conferma, non aggiungerla al gruppo già scelto.

**Prova di lettura.** Prima di toccare un pulsante, indicare quale voce resterebbe dopo l’unione e quali movimenti verrebbero confermati in blocco. La risposta attesa è «manuale delle 13:21» e, su desktop, «Indomaret, Nasi Bali e Toko Kopi».

## 02 · Carte e banche

**Il caso.** La riga di N26 mostra cinque spese e 0,00 €. I valori sono coerenti. Il conteggio copre lo storico e la cifra riguarda dicembre. Anche aprendo Wise rimane importante poter confrontare rapidamente le altre carte.

**La proposta.** «Spese con carta» esplicita il perimetro dei 738,70 € di dicembre. Il numero storico resta sotto il nome. A destra si leggono importo del mese e quota sul totale delle carte. Wise pesa per 308,15 €, cioè il 41,7%. La stima del ricarico dell’1,25% rimanda alla spesa di riferimento. Tutti questi valori sono simulati.

- Sul computer la lista rimane ferma e il dettaglio della carta selezionata appare accanto. Le miniature distinguono le righe usando colori del tema. Nome e segno di selezione restano visibili.
- Sul telefono si espande soltanto la carta scelta. Rinomina e rimozione richiedono un passaggio in «Gestisci carta», separato dalla consultazione del cambio. La rimozione conserva una conferma con il numero di spese interessate.
- Senza campione di cambio, proporre l’inserimento dell’addebito effettivo da una spesa in valuta estera. Un ricarico ignoto è diverso da un ricarico pari a zero. Se il totale mensile è zero, omettere le quote. «Come funziona» resta richiudibile e sul telefono si apre dal punto interrogativo.

**Da verificare prima dello sviluppo.** L’API delle carte fornisce già `count`, `month_spent`, `sources` e `fx`. Conservare il mese locale e l’ordinamento esistente. Non sommare di nuovo le carte alle spese del bilancio. Con molte carte, mantenere il dettaglio visibile senza coprire altre righe. La prima colonna deve continuare a mostrare i nomi per esteso. Il dettaglio del mese è un importo convertito. Se si vuole segnalare un cambio mancante per carta, occorre anche un conteggio dedicato, oggi assente nella risposta.

**Prova di lettura.** Chiedere quante spese di N26 sono avvenute precisamente a dicembre. Il conteggio mensile non è esposto. Si conoscono le cinque spese nello storico e lo zero in euro del mese.

## 03 · Viaggi

**Il caso.** Dal 2 all’8 dicembre il viaggio a Singapore totalizza 607,20 €. Nella schermata attuale la categoria più costosa riempie la barra. Gli alloggi pesano in realtà per 238,00 €, il 39,2% del viaggio.

**La proposta.** La fascia con le date riunisce sette giorni, totale e accesso ai 19 movimenti. Due barre con origine comune mostrano 86,74 € al giorno in viaggio e 51,35 € di solito. Il +69% descrive la differenza tra le medie. Una barra separata, ripartita per categoria, rappresenta l’intera spesa.

- Sul computer si vedono contemporaneamente ripartizione, numero di spese per categoria e valute. Sul telefono la riga conserva nome, quota e importo. Le quote molto piccole si possono leggere anche quando il segmento è sottile.
- La tabella affianca originale e controvalore. I 711,00 S$ valgono 497,70 € ai cambi di prova. Aggiungendo 109,50 € si ottengono 607,20 €. La valuta del controvalore segue le impostazioni.
- L’eliminazione si sposta in «Modifica» e mantiene la conferma esplicita. Eliminare un viaggio conserva i movimenti. Il collegamento ai movimenti mantiene il filtro del viaggio e le inclusioni o esclusioni manuali.

**Da verificare prima dello sviluppo.** Usare `tripPerDay` per i viaggi in corso e la media abituale restituita dall’app, basata su un massimo di 90 giorni precedenti ed escluse le spese del viaggio. Senza confronto disponibile, omettere variazione e seconda barra. Con cambi mancanti, mostrare prima del totale il carattere parziale dei dati e gli importi ancora da convertire. Escludere i possibili doppioni dai totali e dichiararne il numero. Se le categorie sono più di otto, includere il residuo nella composizione e consentire di aprire l’elenco completo. Il modello distribuisce le quote al decimo con il metodo dei maggiori resti, lasciando invariati gli importi.

**Prova di lettura.** Distinguere il +69% di aumento della media giornaliera dal 39,2% del totale speso per l’alloggio. Verificare che la risposta sia chiara anche ignorando i colori.

## Alternative considerate

| Area | Altra soluzione | Perché preferire la tavola |
|---|---|---|
| Da rivedere | Due schede parallele, una per ciascuna registrazione | A 390 px lo spazio disponibile nella scheda è di circa 338 px. Due colonne lascerebbero meno di 170 px a ogni registrazione. Due righe allineano i centesimi e lasciano spazio a carta e orario. |
| Carte e banche | Una galleria di carte da sfogliare | Sfogliare una carta per volta aiuta a riconoscerla. La lista consente anche di confrontare cinque importi senza cambiare carta. |
| Viaggi | Un anello con il totale al centro | Il totale è già nel riepilogo. Una barra sottile lascia spazio alle due valute nella prima schermata a 390 × 844 px. |

## Quando l’importo è in rupie

Al cambio di prova, 607,20 € diventano **12.144.000 Rp**. Su uno schermo di 390 px, mantenendo il corpo a 33 px, la cifra richiederebbe circa 200 px, mentre accanto a «Vedi i 19 movimenti» ne restano circa 162. È una stima tipografica, ricavata misurando le stringhe in due caratteri locali. Le tavole mostrano il profilo in euro.

La funzione esistente `fitSize` porterebbe la cifra a 25 px. Se i due elementi restano troppo stretti o il testo risulta piccolo, spostare il pulsante sotto l’importo. Mantenere insieme cifra e valuta. Lasciare che i nomi lunghi vadano a capo e, su una riga molto stretta, spostare la quota sotto l’importo. Se valuta originale e valuta di visualizzazione coincidono, nella revisione basta una cifra.

## Scelte comuni

- Restano i sei temi, la foglia Ledgy, i caratteri di sistema, le icone approvate e i colori delle categorie. Il passaggio alla barra laterale rimane a 1024 px. Le miniature delle carte e la linea fra le date sono elementi decorativi.
- Prima di un’eventuale implementazione, provare «Nascondi gli importi» su entrambe le righe dei doppioni, sulla carta selezionata e sui grafici. Oscurare anche i testi grezzi e gli elementi derivati che rivelano valori. Per i cambi usare il formato dell’app e distinguere sempre un importo ignoto da zero.
- Controllare la lettura con nomi lunghi, valuta IDR, testo ingrandito, connessione assente e comandi da tastiera. Sul telefono mantenere in vista il pulsante attivo quando appare la tastiera. Le alternative con un colore come unico indizio o con azioni irreversibili affidate a un gesto nascosto sono sconsigliate.
- Le proposte lasciano intatti i layout già approvati, compresi Cattura automatica, Abbonamenti e Ripartizione del reddito.

## Origine e limiti

Repository `Layaris/Spendregister`, ramo predefinito `claude/friendly-johnson-c89c0f`.

- **PRIMA** è la build locale del commit `bfdb2072f428c16073487818a7608b12f40053af`, HEAD remoto all’avvio. In un clone isolato è stato avviato il Worker con D1 locale e dati sintetici. La successiva revisione `8357b6288bbb113bbc552f5c327dd515c041af04` modifica la memoria dello scorrimento. Il confronto dei sorgenti conferma che le tre pagine e i loro stili sono invariati.
- **DOPO** è un prototipo grafico reso nel browser con gli stessi dati. La coppia è ripresa allo stesso punto iniziale e nello stesso tema. I tre casi mostrano la coda di revisione, il dettaglio di Wise aperto e il riepilogo di Singapore. Le immagini sono statiche. Nessun codice di prodotto è stato modificato o pubblicato.
- Chromium su Linux, fuso Asia/Makassar, valuta EUR. I sei PNG contengono immagini a doppia densità. Le 12 schermate inserite sono state confrontate pixel per pixel con gli scatti sorgente. Banche, esercizi, importi e tassi sono esempi dimostrativi e non attestano costi reali.
- Con le funzioni del codice originale sono stati controllati la selezione dei tre pronti, l’unione o la conservazione dei doppioni nella copia locale, i giorni di viaggio trascorsi e l’oscuramento degli importi nelle otto valute selezionabili. Queste prove riguardano la logica attuale. I comandi del modello grafico restano illustrativi.
- Verifica sui modelli con questi dati in 270 combinazioni di tre schermate, sei temi e quindici larghezze da 320 a 1440 px. Nessuno scorrimento orizzontale della pagina o importo in euro spezzato. Nel campionamento di 1.518 frammenti di testo a 390 e 1366 px sui sei temi, il contrasto minimo rilevato nel modello è 4,98 a 1 per il testo normale e 4,19 a 1 per il testo grande. Questi controlli non sostituiscono una verifica completa di accessibilità, le prove sui dispositivi fisici o un test d’uso con persone.
