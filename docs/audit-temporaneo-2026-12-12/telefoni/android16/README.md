# Seconda prova su Android 16 · 12 dicembre 2026

Ramo predefinito al commit 8357b628. AVD x86_64 con Android 16 API 36, MacroDroid gratuito 6.2.9, copia temporanea del profilo da laboratorio. Nessun telefono personale, nessun collegamento a banche. Worker locale con indirizzi sintetici separati e proxy locale. Emulazione software senza KVM. Il timeout di avvio del sistema virtuale è stato esteso dopo i primi riavvii. I tempi non sono rappresentativi di un telefono.

## Cosa è riuscito sul dispositivo

Ho usato la macchina virtuale Android ART per eseguire in processi separati gli script `scriptText` Salva e Invia dei modelli correnti. La prova usa BeanShell 2.1.1, i file e la rete di Android, la classe JSONObject del sistema e il Worker reale locale. [MacroHarness.java](MacroHarness.java) sostituisce il contesto di MacroDroid con una cartella privata di prova e fornisce le variabili dell’evento. Il contenuto è «Paid N.00 EUR at Cedro N», titolo Revolut, origine di prova com.revolut.revolut. Le chiamate di salvataggio e invio sono avviate dal collaudo. Non si misura la riattivazione automatica di MacroDroid.

| Evento | File pronti | Righe sul Worker | Saldo |
|---|---:|---:|---:|
| Salvataggio 17 € e invio senza collegamento al servizio | 1 | 0 | 0 € |
| Risposta HTTP 503 | 1 | 0 | 0 € |
| Registrazione sul Worker, risposta interrotta | 1 | 1 | −17 € |
| Secondo invio, risposta duplicate | 0 | 1 | −17 € |
| Successivi 23 € | 0 | 2 | −40 € |
| Modalità aereo, Wi-Fi disattivato, schermo spento, salvataggi 11 e 13 € e invio senza collegamento | 2 | 2 | −40 € |
| Ripristino collegamento e invio esplicito | 0 | 4 | −64 € |

Riscontri in [art.log](art.log), [interrotto.log](interrotto.log) e [art-ponte.log](art-ponte.log). Per i tre tentativi da 17 € osservati al proxy, l’impronta SHA-256 abbreviata è identica. Nel log del proxy la voce offline indica HTTP 503, lost indica connessione chiusa dopo la registrazione. Il timestamp posted è troncato a 25 caratteri nel solo verbale. Le due spese dopo la riconnessione sono state inviate in ordine 13, 11 conservando ciascuna il proprio orario. Le quattro righe sono in revisione. Lo stato Asleep dimostra che lo schermo era spento, non che il dispositivo fosse protetto da PIN.

Per ripetere con il proprio banco di prova usare le versioni delle librerie e i campi descritti nella [prova JVM](../jvm/LEGGIMI.md). Compilare la classe per Java 11 e convertirla con D8 insieme a BeanShell per API 30 o superiore. Il JSON Android viene dal sistema. Passare alla classe, nell’ordine, il file di script, la directory di prova, l’array JSON con i valori delle variabili locali e 1. Fra chiamate mantenere la stessa directory e variare solo la risposta del proxy locale. Nella fase radio interrompere anche il collegamento di test tra emulatore e host, che potrebbe funzionare in modalità aereo.

## Cosa resta aperto nel percorso automatico

Il secondo percorso usa il listener di MacroDroid già predisposto sull'AVD per la sorgente di prova Android e un profilo Worker separato da quello di ART. Le azioni Salva e Invia attive corrispondono agli script attuali, come si vede in [setup.log](setup.log). La macro è configurata per ricevere la sorgente di laboratorio. Non è una prova dell'installazione iniziale dei nuovi file scaricati.

1. Con server disponibile sono state pubblicate notifiche di controllo da 7, 9 e 19 €, titolo Revolut. Android ha accettato il comando di pubblicazione. Il servizio risultava collegato in più rilevazioni, ma non abbiamo osservato esecuzioni delle due macro per queste notifiche. Vedere control2.log, nove.log e finale.log.
2. Durante la prova in modalità aereo è stata pubblicata anche una notifica da 17 € con schermo spento. In interrotto.log le righe con `files` sono le letture di questo secondo profilo. Le righe con `ready` si riferiscono invece allo script isolato ART. Non è stato osservato alcun file sintetico valido da 17 € nella cartella della macro, né la consegna alla riconnessione. Il proxy di questo percorso ha registrato il solo avvio in bridge.log.
3. [Schermata dell'errore](stato.png) e [tre arresti del processo](crash.log) sotto emulazione software. Il registro degli arresti usa UTC+8, gli altri verbali UTC. Il sistema ha anche segnalato rallentamenti di altri processi. Il registro di MacroDroid indica una richiesta di riconnessione del servizio. Non è possibile attribuire il mancato avvio agli script di Ledgy, ai GUID o alla versione di MacroDroid.

**Esito** · superata la persistenza e la deduplicazione delle azioni invocate direttamente sul runtime del dispositivo. La registrazione completa da una notifica non ha superato il controllo online, quindi l'offline automatico non è convalidato. Ripartire da una notifica online e da un dispositivo stabile con le macro realmente importate. Verificare prima che il registro segni l'avvio di Salva, quindi ripetere la procedura offline. Non usare un dispositivo o un endpoint di produzione per i dati sintetici.
