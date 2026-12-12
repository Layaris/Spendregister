# Secondo riscontro con database separati

Ho ripetuto gli scenari S1–S7 sul commit 8357b628 usando lo stesso simulatore Wallet di laboratorio dell’agente ma due archivi D1 nuovi indipendenti, con il cron di test locale. Gli script sono nella cartella [secondo](../secondo/RIPETI.md). Per confrontare le risposte usare il file con lo stesso nome dello script e suffisso .log. Le due prove in parallelo non devono necessariamente dare lo stesso numero di fallimenti.

- `wallet_profili` conferma 420 → 840 € senza una spesa in più.
- `abbonamenti` conferma due addebiti da 45 € quando l’operazione arriva prima della generazione automatica e il conto precedente è archiviato.
- `cambio` conferma che, correggendo l’uscita da 100 a 120 CHF, l’entrata con cambio noto scende da 70 € a 0 €. Le due righe passano in revisione senza tasso. Se si conserva il cambio 0,7 dell’entrata si hanno 84 €. Il punto critico è la perdita del tasso disponibile.
- `wallet_quote` conferma la quota da 20 € rimasta dopo l’aggiornamento fra pagine. Spese 139 € anziché 119 €.
- `wallet_legami` mostra 840 € al posto di 420 € in 6 su 12 tentativi simultanei su conti esistenti. In serie la seconda associazione viene respinta. L’unione di due profili che hanno importato lo stesso conto dà invece 920 € con un solo movimento da −80 €.
- `rata_divisa` conferma il saldo −90 € cambiando solo l’ora di una quota. Con undici quote e una spesa reale da 49 € il server risponde 400 e resta la stima da 45 €.

Il campione misura condizioni costruite per la riproduzione. Non è una stima di frequenza tra gli utenti.
