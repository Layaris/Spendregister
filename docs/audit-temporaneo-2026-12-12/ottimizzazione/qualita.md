# Viaggi offline in Ledgy

Con 5.000 movimenti e 30 viaggi, dopo l’avvio l’elenco consulta la data dei movimenti **814 volte invece di 212.150**. Il risultato si ripete dopo il cambio del tema. Sono accessi alla proprietà `occurred_at` della copia in memoria. Il calcolo avviene sul dispositivo.

Base verificata in un clone privato di `Layaris/Spendregister`, commit `bfdb2072f428c16073487818a7608b12f40053af`. La patch contiene solo `shared/local.ts` e `tests/local-trips.test.ts`. Nessuna modifica a interfaccia, API del Worker, schema o dipendenze.

Compatibilità controllata anche sul ramo predefinito aggiornato a `8357b6288bbb113bbc552f5c327dd515c041af04`. Applicazione pulita con `git apply --check`, controllo degli spazi e confronto byte per byte dei due file. I test e le misure sotto si riferiscono alla base originaria.

## Cosa cambia

- L’elenco usa l’indice per data già preparato all’avvio e raggruppa una volta le scelte manuali per viaggio. Le spese inserite a mano contano una sola volta anche se le date cambiano. Al primo accesso senza indice e con un solo viaggio, una scansione evita di ordinare l’intero archivio.
- Il dettaglio calcola giorni di storico, media precedente, doppioni e totali con un solo passaggio sui movimenti. Per somme oltre la precisione intera di JavaScript l’elenco ripete il calcolo nell’ordine di inserimento, per conservare il risultato precedente.
- La sincronizzazione invalida l’indice quando riceve movimenti aggiornati o rimossi. Cambiare impostazioni o assegnare un movimento a un viaggio conserva l’indice.

## Misure

Mediane di 21 campioni alternati con Node 24.22.3, dati sintetici in ordine misto, sette giorni per viaggio e quattro scelte manuali per viaggio. Ogni campione misura la chiamata locale, esclusa la costruzione della copia. Il primo accesso include l’eventuale ordinamento. I tempi sulla macchina condivisa risentono del carico concorrente e non stimano la latenza dell’interfaccia su un telefono.

| Movimenti | Viaggi | Operazione | Base, ms | Patch, ms |
|---:|---:|---|---:|---:|
| 5.000 | 1 | Elenco senza indice | 0,305 | 0,171 |
| 5.000 | 30 | Elenco senza indice | 13,178 | 3,457 |
| 5.000 | 30 | Elenco dopo avvio | 11,383 | 0,099 |
| 5.000 | 30 | Dettaglio dopo avvio | 0,346 | 0,203 |
| 25.000 | 100 | Elenco dopo avvio | 345,306 | 1,971 |

Il vantaggio dipende dalla durata e dalla sovrapposizione dei viaggi. Un viaggio lungo quanto lo storico continua a richiedere la lettura dei movimenti di tutto il periodo. [Risultati completi](misure.txt).

## Memoria

Quattro prove con 5.000 movimenti e 30 viaggi ciascuna hanno coperto date normali, sovrapposizione completa, 5.000 scelte manuali e somme oltre la precisione intera. Dopo cinque letture della lista e del dettaglio, una sincronizzazione ha rimosso viaggi, movimenti e scelte manuali. Con la copia ancora aperta, dopo due raccolte di memoria sono rimaste raggiungibili **0 delle 25.480 righe** osservate con `WeakRef`. La prova usa Node con limite di 64 MiB per la generazione vecchia di V8 e misura il rilascio delle righe. Il picco di memoria su telefono resta da misurare.

L’indice cronologico conserva un riferimento per movimento. Per l’elenco, le scelte sono raggruppate temporaneamente e gli elenchi di righe vengono costruiti un viaggio alla volta. Nel caso peggiore di viaggi interamente sovrapposti ogni viaggio esamina tutto lo storico. Se la somma dei valori assoluti supera la precisione intera, il ricalcolo richiede anche un insieme temporaneo delle spese selezionate.

## Controlli

- Superati 22.450 confronti tra base e patch su 500 archivi sintetici, ciascuno prima e dopo l’avvio e con tre aggiornamenti successivi. Confrontati elenco, dettaglio e filtro per viaggio nella lista movimenti.
- Superati anche 10.800 confronti mirati su 432 combinazioni con indice già pronto, giorno bisestile, fusi da UTC−12 a UTC+14, importi estremi o di segno opposto, doppioni, cancellazioni e reinserimenti.
- Superati 661 test unitari in 13 file, inclusi quattro test nuovi su scelte manuali, date, cambi mancanti, sincronizzazione, precisione e numero di letture.
- `npm run typecheck` e `npm run build` riusciti. Vite segnala già sulla base un file oltre 500 kB. Il JavaScript principale compresso con gzip passa da 206,95 a 207,21 kB.
- Ogni esecuzione completa di integrazione ha superato **477 test su 478**. Al primo giro è scaduto il caso 188 (importazione di 115 spese, 30 s). Al secondo, sulla patch definitiva con limite CLI a 120 s, il 188 è passato ed è scaduto il caso 83 (ricorrenza quadrimestrale). Nella ripetizione mirata con D1 locale nuovo sono passati **3 su 3**, i due casi scaduti e il confronto fra dettaglio del viaggio sul server e sul telefono. Nessuna modifica ai limiti del progetto. [Estratti delle verifiche](verifiche.txt).
- `git diff --check` e `git apply --check` superati. Applicazione con `--whitespace=error` su un archivio pulito del commit di base, poi confronto byte per byte di entrambi i file con quelli provati.

## Riproduzione

Nella radice di un clone pulito del commit indicato, con i file di questa cartella a fianco del clone, eseguire i comandi seguenti. Se la patch è già applicata, saltare i due comandi `git apply`.

```sh
git apply --check ../ottimizzazione/qualita.patch
git apply ../ottimizzazione/qualita.patch
npm ci
npm run typecheck
npm run build
npm run test:unit
npm run test:integration -- --testTimeout=120000
npm run test:integration -- tests/integration/audit.test.ts tests/integration/audit2.test.ts --testTimeout=120000 -t '83 · gli addebiti|188 · un file grande|133, 136, 137 e 135'
node ../ottimizzazione/prove.mjs
node ../ottimizzazione/prove.mjs --limiti
node --max-old-space-size=64 --expose-gc ../ottimizzazione/prove.mjs --memoria
```

SHA-256 della [patch](qualita.patch) `5bdea4526c7fe5916f2fb17e57289e9610921e3e98f1eee3b87f198a3a75fc29`.
