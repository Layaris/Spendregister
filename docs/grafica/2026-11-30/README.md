# Grafica di Ledgy · 30 novembre 2026

## Schermate approvate e implementate

Il confronto affianca due catture della web app in Chromium a 390 × 844 CSS px, con lo stesso conto dimostrativo e tema Salvia. La versione implementata corrisponde al commit `5fdba88`. I movimenti e gli importi delle tavole servono da esempio.

| Schermata | Cosa controllare nell’app | Confronto |
| --- | --- | --- |
| 02 · Movimenti | Cerca una spesa, leggi il netto del giorno e confronta valuta di visualizzazione e valuta originale. | [Prima e implementato](02-movimenti-prima-implementato.jpg) |
| 05 · Aggiungi | Inserisci un importo, tocca Descrizione e verifica che l’azione di salvataggio rimanga visibile. | [Prima e implementato](05-aggiungi-prima-implementato.jpg) |
| 06 · Temi e Personalizza | Confronta le sei anteprime, scegli il tema e riordina le schede con le frecce. | [Prima e implementato](06-temi-prima-implementato.jpg) |

## Proposte approvate l'11 dicembre 2026 e implementate

Il proprietario ha approvato tutte e tre le proposte l'11 dicembre 2026. Il codice le segue; il Budget tiene in più le funzioni aggiunte dopo la tavola (percentuale delle entrate, riporto, budget annuali). Dettagli in `CLAUDE.md`, sezione «Tavole approvate l'11 dicembre 2026».

A sinistra compare la schermata di partenza. A destra compare un prototipo della stessa vista con i medesimi dati. Le proposte si possono approvare singolarmente.

| Proposta | Domanda a cui risponde | Confronto |
| --- | --- | --- |
| 01 · Home | Quanto ho e come è cambiato il saldo negli ultimi 30 giorni? Saldo e andamento occupano la prima scheda. I conti mantengono la valuta nativa. | [Prima e proposta](01-home-prima-dopo-v2.jpg) |
| 03 · Statistiche | In quali giorni e categorie ho speso di più? Quattro schede selezionabili aprono Spese, Entrate, Flusso e Saldo. | [Prima e proposta](03-statistiche-prima-dopo-v2.jpg) |
| 04 · Budget | Dei 260,13 € disponibili, quanti posso ancora spendere in Ristoranti? La ripartizione mostra 198,45 € per Ristoranti e 61,68 € per tutto il resto. | [Prima e proposta](04-budget-prima-dopo-v2.jpg) |

## Icone approvate e implementate

La tavola confronta i precedenti simboli Lucide con i disegni Ledgy alla stessa dimensione. La famiglia copre le 68 chiavi usate da `src/icons.tsx` in `5fdba88` e aggiunge la tazzina `coffee` per Bar e caffè. I 69 file SVG hanno una griglia di 24 unità e seguono il colore del tema. Il catalogo mostra anche l’effetto nella barra di navigazione e nelle righe dei movimenti. Il marchio a quaderno con angolo a foglia è una decisione separata.

- [Icone installate nella schermata Movimenti](icone-nell-app.jpg)
- [Anteprima prima e dopo](icone-prima-dopo.png)
- [Catalogo completo di sei pagine](catalogo-icone-ledgy.pdf)
- [69 SVG, sprite, indice e marchio facoltativo](set-ledgy-69-svg.zip)

L’interfaccia usa il [file SVG approvato](../../../src/assets/ledgy-icons.svg). I colori seguono il tema e le icone sono disponibili anche nella PWA offline. La tazzina identifica Bar e caffè in elenco e nel dettaglio anche per i conti esistenti. Le tre proposte di schermata sono approvate e implementate; il marchio a quaderno attende ancora una decisione.
