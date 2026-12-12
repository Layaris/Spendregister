# Verifica delle azioni Java MD2, con Worker reale locale

La prova carica i due script direttamente da `shared/macrodroid-md2` e li esegue tramite BeanShell in processi OpenJDK 21 separati. MacroHarness.java proviene dal laboratorio del 3 dicembre. Sostituisce l’accesso al contesto Android e ai valori della notifica. Il file su disco, la richiesta HTTP, la scrittura sul Worker e la verifica del saldo sono reali. Questa prova da sola non dimostra che il dispositivo riattivi automaticamente MacroDroid.

1. Salva «Paid 17.00 EUR at Cedro 17» in una cartella temporanea e riceve HTTP 503. Una ricevuta con lunghezza e SHA-256 validi sul disco, zero sul server.
2. Riprova. Il Worker registra la spesa ma il proxy chiude la connessione senza inviare la risposta. Una ricevuta sul disco, una spesa sul server.
3. Riprova ancora. Stessi byte, il server risponde duplicate. La coda si svuota e il saldo resta −17 €.
4. Una spesa da 23 € porta il saldo a −40 €. Due movimenti totali.

Per ripetere usare lo stesso LEDGY_LOCAL della guida, una copia locale pulita del repo e la cartella di questo file come directory corrente. Servono Python 3, OpenJDK 21 con jdk.compiler e questi due JAR del laboratorio precedente, da procurare separatamente e verificare prima di eseguire. Nessuna dipendenza binaria viene commessa nel repo.

```
71192cbbe49e7a269cfcba05dc5cb959c33b9b26dafcd6266ca3288b461f86a3  bsh-2.1.1.jar
dfb7bae2f404cfe0b72b4d23944698cb716b7665171812a0a4d0f5926c0fac79  android-json.jar
```

BeanShell 2.1.1 dalla release GitHub di beanshell/beanshell, android-json 0.0.20131108.vaadin1 da Maven Central (com.vaadin.external.google). Mettere i due file qui con i nomi indicati. Eseguire `python3 prova.py /percorso/assoluto/Spendregister`. Confrontare quantità e stati con jvm.log. L’impronta varia fra esecuzioni, deve restare la stessa per tutti i tentativi dei 17 €.
