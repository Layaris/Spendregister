# Seconda verifica del 30 novembre 2026 · casi 161-195

Verifica fatta sul commit `4b8417cf`. Ogni caso ha un test che riproduce il difetto: fallisce col codice di partenza (`c725119`) e passa con la correzione. I test sono in `tests/integration/audit2.test.ts` (Worker vero e D1 locale), `tests/integration/audit.test.ts` (Wallet), `tests/logic.test.ts` e `tests/web/*.test.ts` (logica e app senza browser), `tests/e2e/audit-161.mjs` (Chromium).

| Caso | Esito | Test | Commit |
|---|---|---|---|
| 161 · Ripristino fallito cancella un acquisto dell'altro telefono | Corretto | audit2 «161» | fc164ca |
| 162 · Backup a pagine accorcia 100 € a 60 € | Corretto | audit2 «162», web/offline «162» | fc164ca |
| 163 · Vecchio backup con una spesa senza il suo conto | Corretto: il file si rifiuta prima di scrivere | web/offline «163» | 6df27a3 |
| 164 · Unire due archivi addebita due volte una quota Wallet | Corretto (Aggiungi e Unisci da ospite) | audit2 «164» (2 test) | dc42eaa |
| 165 · Wallet scrive un saldo con una somma incompleta | Corretto: saldo invariato e conto indicato | audit «165» | d2ad964 |
| 166 · Allineare Wallet anticipa una spesa di domani | Corretto | audit «166» | d2ad964 |
| 167 · Cambiare l'ora di un giroconto in due valute | Corretto | audit2 «167» | 1aad692 |
| 168 · Modifiche simultanee ai due lati di un giroconto | Corretto | audit2 «168» | 1aad692 |
| 169 · Doppioni confrontati con le quote invece che con l'acquisto | Corretto | audit2 «169» | f9c4c96 |
| 170 · Prelievo confermato senza conto di origine | Corretto | audit2 «170» | f9c4c96 |
| 171 · Riunire quote di giorni diversi / controvalore falso | Corretto | audit2 «171» | f9c4c96 |
| 172 · Dividere una spesa senza cambio chiude le revisioni | Corretto | audit2 «172» | f9c4c96 |
| 173 · Correzione del saldo ignorata se uguale al previsto | Corretto (interfaccia) | e2e audit-161 «173» | f9c4c96, 1e04039 |
| 174 · Cambiare solo l'ora cambia il saldo | Corretto | audit2 «174» | 1aad692 |
| 175 · Cambio di Wallet perso, modifica azzera gli euro | Corretto | audit2 «175» | f9c4c96 |
| 176 · Spesa e rimborso lasciano un centesimo | Corretto | audit2 «176» | f9c4c96 |
| 177 · Riunione annulla una quota appena salvata | Corretto | audit2 «177» | f9c4c96 |
| 178 · Conto VND passato a EUR senza cambio va a zero | Corretto: cambio rifiutato | audit2 «178» | f9c4c96 |
| 179 · Rettifica su saldo parziale conta due volte | Corretto: rettifica rifiutata finché manca il cambio | audit2 «179» | f9c4c96 |
| 180 · «1,234» in EUR diventa 1.234 € | Corretto | e2e audit-161 «180», logic «180» | f9c4c96, 1e04039 |
| 181 · Divisione in KWD rifiutata | Corretto | e2e audit-161 «181», logic «181» | f9c4c96, 1e04039 |
| 182 · Rettifica ammessa con una spesa rifiutata in coda | Corretto (interfaccia: conta anche le rifiutate) | nessun test automatico: controllo del codice | f9c4c96 |
| 183 · Categoria scelta a mano toglie nome ed etichette della regola | Corretto | audit2 «183» | f9c4c96 |
| 184 · Ricevuta cancella la rata di un negozio diverso | Corretto | audit2 «184» | 8b4a8e2 |
| 185 · Reinvio della ricevuta cancella un'altra rata | Corretto | audit2 «185» | 8b4a8e2 |
| 186 · Acquisto distinto fa saltare la rata | Corretto | audit2 «186» | 3743965 |
| 187 · Rata divisa perde le categorie | Corretto | audit2 «187» | 3743965 |
| 188 · Comando v5 svuota la coda dopo una conferma parziale | Corretto sul Worker | audit2 «188» (2 test) | 69548b5 |
| 189 · Pizzeria Sole e Pizzeria Luna come doppioni | Corretto | audit2 «189» | 3743965 |
| 190 · Prelievo accreditato più volte dopo un errore | Corretto | audit2 «190» (2 test) | 045ec19 |
| 191 · Scrittura fallita salta un mese di abbonamento | Corretto | audit2 «191» | 4163b1f |
| 192 · Rata del 31 anticipata al 28 dopo febbraio | Corretto | audit2 «192» | 4163b1f |
| 193 · Due automazioni v5 sovrapposte perdono una ricevuta | Non correggibile dal server: superato dal comando v6 | — (serve un iPhone) | — |
| 194 · Offline una seconda modifica delle etichette cancella la prima | Corretto | web/txform «194» | f9c4c96 |
| 195 · Eliminare il prelievo dal lato contanti blocca la copia | Corretto | audit2 «195» | 3743965 |

## Comando iPhone (188, 193)

Verificato sul Worker: `/batch` non taglia più il file e risponde `count` solo se ha letto tutte le spese (oltre 5 MB rifiuta senza `count`, così la v5 tiene il file). Non verificabile qui: il comportamento del comando v5 su un iPhone (riscrittura del file con due automazioni insieme, caso 193). Il comando pubblicato ora è la v6, che manda ogni spesa subito e non usa file: i casi 188 e 193 riguardano solo chi ha ancora la v4 o la v5.

## Dati già alterati nei bilanci

Le correzioni valgono da ora. Dove il difetto è già successo, i dati restano come sono:

- 175: nessun recupero serve. Le spese importate da Wallet con il solo controvalore in euro tornano «con cambio» in statistiche, filtri e CSV senza riscrivere righe.
- 184, 185, 186, 187: rate automatiche cancellate o saltate restano cancellate (nota «Sostituita dalla spesa vera»), categorie delle rate divise sovrascritte.
- 190: prelievi con più accrediti dopo un errore restano doppi. Si trovano con i gruppi di spostamento la cui somma non è zero.
- 164, 165, 166, 179, 182: possibili saldi o importi sbagliati dopo unioni di archivi, allineamenti Wallet o rettifiche fatte prima della correzione.
- 189, 195: seconde spese segnate come doppioni restano in Da rivedere («Possibile doppione»), si sistemano lì.
- 191: mesi di abbonamento saltati per un errore di scrittura non tornano da soli.
- 192: nessun dato alterato (febbraio non è ancora passato dall'introduzione delle rate automatiche).
