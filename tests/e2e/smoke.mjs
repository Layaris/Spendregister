// Prova dell'interfaccia in un browser a misura di iPhone (Playwright deve essere installato).
// Uso: avvia il Worker (vedi CLAUDE.md), poi
//   NODE_PATH=$(npm root -g) E2E_URL=http://localhost:8787 node tests/e2e/smoke.mjs
// Apre l'app senza account (ospite), controlla che ogni schermata si apra senza errori e senza uscire
// dallo schermo, prova i flussi principali (revisione, inserimento, regola, impostazioni), crea un
// account portando i dati (scelta + conferma), codice di recupero, backup, uscita, rientro unendo i
// dati dell'ospite, e alla fine elimina l'account di prova.
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkMovementsAndBudget } from './movimenti-budget.mjs';
import { checkManualEntry } from './manual-entry.mjs';
import { checkFastStart, checkNewPhone, checkOfflineStart, checkSavedCopy } from './offline-start.mjs';
import { checkAuditOffline } from './audit-offline.mjs';
import { checkAuditDetail } from './audit-detail.mjs';
import { checkAudit161 } from './audit-161.mjs';
import { checkAudit196 } from './audit-196.mjs';
import { checkAudit233 } from './audit-233.mjs';
import { checkAudit287 } from './audit-287.mjs';
import { checkInstant } from './instant.mjs';
import { checkSidePanel } from './side-panel.mjs';
import { checkFees } from './fees.mjs';
import { checkNewDay } from './new-day.mjs';
import { checkConfirm } from './confirm.mjs';
import { checkAssistantClear } from './assistant-clear.mjs';
import { checkPlacesAndSubscriptions } from './places-subs.mjs';
import { checkPlanning } from './planning.mjs';
import { checkGestures } from './gestures.mjs';

// Playwright può essere installato globalmente: lo si cerca anche in NODE_PATH.
const { chromium } = createRequire(import.meta.url)('playwright');

// «localhost» e non 127.0.0.1: il cookie di sessione è «Secure» e le richieste dirette di Playwright lo mandano solo lì.
const BASE = process.env.E2E_URL ?? 'http://localhost:8787';
const EMAIL = `e2e-${Date.now()}@example.com`;
const PASSWORD = 'password-e2e-123';
const failures = [];
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'ERRORE'} ${what}`); if (!ok) failures.push(what); };

const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM });
// Telefono in modalità scura: l'app deve partire comunque con il tema chiaro del mockup.
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true, colorScheme: 'dark' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
const recordConsole = (m) => { if (m.type() === 'error' && !/\b(401|409)\b/.test(m.text())) errors.push(`console: ${m.text()}`); };
page.on('console', recordConsole);

await page.goto(BASE);
await page.waitForSelector('.tabbar');
check(await page.isVisible('text=Stai usando Ledgy senza account'), "si usa subito, senza account, con l'invito a crearlo");
// Lo sfondo sta su un foglio suo, fermo dietro la pagina (24 dic 2026).
check(await page.evaluate(() => getComputedStyle(document.body, '::after').backgroundColor) === 'rgb(224, 231, 218)', 'tema chiaro (Salvia) anche col telefono in modalità scura');

// I messaggi di console da richieste senza rete sono previsti in questa prova.
page.off('console', recordConsole);
try {
  await checkOfflineStart(page);
  check(true, 'dalla prima visita ospite riapre senza rete, registra e sincronizza una volta sola');
  await checkSavedCopy(page);
  check(true, 'una nota cambiata scrive solo il diario della copia e si ritrova riaprendo senza rete');
  await checkFastStart(page);
  check(true, 'con la rete ferma l’app si apre subito dalla copia sul telefono');
  await checkNewPhone(browser, BASE);
  check(true, 'su un telefono nuovo con la rete lenta la Home non dà per mancante ciò che non è ancora arrivato');
} finally {
  page.on('console', recordConsole);
}

// Dati di prova inviati come farebbe un telefono.
const api = (path, init) => page.evaluate(async ([p, i]) => { const r = await fetch(p, i); return r.json(); }, [path, init]);
const json = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const dev = await api('/api/capture/devices', json({ name: 'Telefono E2E', platform: 'android' }));
const inPath = new URL(dev.url).pathname;
const stamp = Date.now() % 100000;
await api(inPath, json({ title: 'Revolut', text: `Hai pagato Rp${60 + (stamp % 30)}.000 a Grab* E2E${stamp}` }));
await api(inPath, json({ title: 'BCA', text: `Transaksi berhasil Rp 41.${String(stamp % 1000).padStart(3, '0')} di INDOMARET E2E` }));

const me = () => api('/api/me');
check((await me()).guest === true, "l'ospite ha una sessione sul server");
const grabRule = (await api('/api/rules')).items.find((r) => r.name === 'Grab').id;
const routes = ['', 'rivedere', 'movimenti', 'aggiungi', 'aggiungi/entrata', 'statistiche', 'statistiche/spese', 'statistiche/flusso', 'statistiche/entrate', 'statistiche/saldo', 'regole', `regole/${grabRule}`, 'cattura', 'altro', 'categorie', 'carte', 'assistente', 'budget', 'viaggi', 'ricorrenti', 'importa-wallet'];
for (const r of routes) {
  await page.goto(`${BASE}/#/${r}`);
  await page.waitForTimeout(500);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  check(!overflow, `#/${r || ''} senza scorrimento orizzontale`);
}
// A 320 px il mese successivo del Budget resta dentro lo schermo (audit del 10 dic, D16: arrivava a x346).
await page.setViewportSize({ width: 320, height: 640 });
await page.goto(`${BASE}/#/budget`);
await page.click('button[aria-label="Mese precedente"]');
const nextMonth = await page.locator('button[aria-label="Mese successivo"]').boundingBox();
check(nextMonth.x >= 0 && nextMonth.x + nextMonth.width <= 320, 'budget a 320 px: i pulsanti dei mesi restano nello schermo');
await page.setViewportSize({ width: 390, height: 844 });

// Rivedere: risolve la Grab nella fascia "chiedimi".
await page.goto(`${BASE}/#/rivedere`);
await page.waitForSelector(`text=Grab`);
const reviewBefore = (await api('/api/bootstrap')).review_count;
await page.click('section.card button:has-text("Ristoranti")');
await page.waitForSelector('.toast button:has-text("Annulla")');
check((await api('/api/bootstrap')).review_count === reviewBefore, 'per qualche secondo la scelta si può annullare e il server non la sa');
// La scelta parte dopo i secondi di «Annulla» o, come qui, lasciando la pagina.
await page.click('button[aria-label="Indietro"]');
for (let i = 0; i < 20 && (await api('/api/bootstrap')).review_count !== reviewBefore - 1; i++) await page.waitForTimeout(150);
check((await api('/api/bootstrap')).review_count === reviewBefore - 1, 'risolve una spesa da rivedere con un tocco');

// Aggiungi: tastierino, niente zeri iniziali, salvataggio.
await page.goto(`${BASE}/#/aggiungi`);
await page.waitForSelector('.pad');
await page.click('.pad button:text-is("000")');
check((await page.textContent('.amount-card .amount')).trim() === '0', 'il tastierino ignora gli zeri iniziali');
for (const k of ['3', '5', '000']) await page.click(`.pad button:text-is("${k}")`);
check((await page.textContent('.amount-card .amount')).trim() === '−35.000', 'il tastierino scrive −35.000 in rosso');
await page.fill('textarea[aria-label="Descrizione"]', 'Colazione E2E');
await page.fill('input[placeholder="Negozio o persona"]', 'Caffè E2E');
check(!(await page.isVisible('.pad')) && await page.isVisible('.padsheet button:has-text("Salva spesa")'), 'scrivendo il testo il tastierino lascia posto, il salvataggio resta a portata');
await page.click('.padsheet button:has-text("Salva spesa")');
// Il dettaglio si apre subito sulla riga provvisoria e passa al movimento vero quando il server l'ha registrato.
await page.waitForFunction(() => /^#\/m\/tx_/.test(location.hash));
check(true, 'salva una spesa e apre il dettaglio');

// Dettaglio: la nota si scrive direttamente e si salva lasciando il campo.
const txId = await page.evaluate(() => location.hash.split('/').pop());
check((await api(`/api/transactions/${txId}`)).note === 'Colazione E2E', 'la descrizione scritta nella schermata + si salva');
await page.fill('textarea[placeholder="Aggiungi una descrizione"]', 'Nota E2E');
await page.click('.section-title:has-text("Dettagli")');
await page.waitForTimeout(700);
check((await api(`/api/transactions/${txId}`)).note === 'Nota E2E', 'la nota si modifica e si salva dal dettaglio');

// Schermata +: sottocategoria nuova con un tap dal pannello, e preferito con la stellina.
await page.goto(`${BASE}/#/aggiungi`);
await page.waitForSelector('.pad');
for (const k of ['2', '5', '000']) await page.click(`.pad button:text-is("${k}")`);
await page.fill('input[placeholder="Negozio o persona"]', 'Gelateria E2E');
await page.click('button.lrow:has-text("Categoria")');
await page.waitForSelector('[aria-label="Scegli la categoria"]');
await page.click('[aria-label="Scegli la categoria"] .cat-tile.add >> nth=0');
await page.fill('input[placeholder="Nome della sottocategoria"]', 'Gelato E2E');
await page.click('[aria-label="Scegli la categoria"] button:has-text("Crea")');
await page.waitForSelector('button.lrow:has-text("Gelato E2E")');
check(true, 'crea una sottocategoria dal pannello e la sceglie');
await page.click('button[aria-label="Scrivi l\'importo"]');
await page.click('.pad button:text-is("5")');
await page.click('.pad button[aria-label="Cancella cifra"]');
await page.click('button[aria-label="Salva anche nei preferiti"]');
await page.click('.pad button.save');
await page.waitForFunction(() => /^#\/m\/tx_/.test(location.hash));
// Il preferito si salva in sottofondo dopo la spesa (non fa aspettare la schermata).
await page.getByText('aggiunta ai preferiti').first().waitFor({ timeout: 10000 }).catch(() => {});
check((await api('/api/favorites')).items.some((f) => f.name === 'Gelateria E2E'), 'salva la spesa anche tra i preferiti');
await page.goto(`${BASE}/#/aggiungi`);
await page.getByRole('button', { name: 'Preferiti', exact: true }).click();
await page.click('[aria-label="Preferiti"] .lrow:has-text("Gelateria E2E")');
check((await page.textContent('.amount-card .amount')).trim() === '−25.000' && await page.inputValue('input[placeholder="Negozio o persona"]') === 'Gelateria E2E', 'un tap su un preferito compila importo e nome');

// Statistiche: periodo dal pannello in basso.
await page.goto(`${BASE}/#/statistiche`);
await page.click('.period-name');
await page.click('.sheet-option:has-text("Quest’anno")');
check((await page.textContent('.period-name')).includes('Quest’anno'), 'cambia il periodo delle statistiche');
// Le quattro viste stanno nella stessa pagina (tavola 03, approvata l'11 dic 2026).
await page.getByRole('tab', { name: 'Flusso' }).click();
await page.waitForSelector('text=Sto spendendo meno di quanto guadagno?');
check(true, 'apre la vista del flusso di cassa');
// La scheda sta nell'indirizzo: un collegamento la apre e il tasto Indietro riporta a quella di prima.
check(page.url().endsWith('#/statistiche/flusso'), 'la vista scelta finisce nell’indirizzo');
await page.evaluate(() => { window.location.hash = '#/statistiche/entrate'; });
await page.getByRole('tab', { name: 'Entrate' }).and(page.locator('[aria-selected="true"]')).waitFor();
await page.goBack();
await page.getByRole('tab', { name: 'Flusso' }).and(page.locator('[aria-selected="true"]')).waitFor();
check(true, 'indirizzo e tasto Indietro cambiano la vista');

// Cattura: lettore creato da una notifica arrivata, già compilato; si scrive solo il nome della carta.
await page.goto(`${BASE}/#/cattura`);
// Carta scelta direttamente dalla notifica: vale per tutte quelle con lo stesso titolo.
const firstNotice = page.locator('.capture-notification').first();
await firstNotice.locator('summary').click();
await firstNotice.getByRole('button', { name: /^Carta della notifica:/ }).click();
await page.fill('input[placeholder="Nuova carta, es. Xplace"]', 'Banca E2E');
await page.click('[aria-label="Carta o banca"] button:has-text("Usa")');
await page.waitForSelector('button[aria-label="Carta della notifica: Banca E2E"]');
check((await api('/api/cards')).items.some((c) => c.name === 'Banca E2E' && c.count >= 1), 'sceglie la carta dalla notifica con un tocco');
await page.goto(`${BASE}/#/carte`);
await page.waitForSelector('text=Banca E2E');
check(true, 'la pagina Carte e banche mostra la carta');
await page.goto(`${BASE}/#/statistiche/spese`);
await page.waitForSelector('text=Per categoria');
check(await page.isVisible('text=Per carta') || (await api('/api/transactions?limit=500')).items.every((t) => !t.card || t.occurred_at.slice(0, 7) !== new Date().toISOString().slice(0, 7)), 'statistiche: spesa per carta');
await page.goto(`${BASE}/#/cattura`);
const bankNotice = page.locator('.capture-notification').filter({ has: page.locator('button[aria-label="Carta della notifica: Banca E2E"]') }).first();
await bankNotice.locator('summary').click();
await bankNotice.getByRole('button', { name: 'Carta della notifica: Banca E2E' }).click();
await page.click('button:has-text("Formato strano? Crea un lettore")');
await page.waitForSelector('input[placeholder="Es. Xplace, Jago"]');
await page.getByRole('button', { name: 'Usa modello manuale' }).click();
check((await page.inputValue('input.mono')).includes('(?<amount>') && (await page.inputValue('textarea.input')).length > 10, 'il lettore da una notifica arriva già compilato');
await page.fill('input[placeholder="Es. Xplace, Jago"]', 'Carta E2E');
await page.click('button:text-is("Prova")');
await page.waitForSelector('.raw:has-text("Importo")');
check((await page.textContent('.raw:has-text("Importo")')).includes('carta Carta E2E'), 'la prova mostra importo, negozio e carta');
await page.screenshot({ path: process.env.E2E_SHOT ?? '/dev/null' }).catch(() => {});
await page.click('button:has-text("Salva lettore")');
await page.waitForTimeout(800);
check((await api('/api/capture/parsers')).items.some((p) => p.name === 'Carta E2E'), 'salva il lettore');

// Home: si spegne il saldo totale e "Entrate e uscite" sale sopra i conti, nell'ordine scelto.
await page.goto(`${BASE}/#/`);
await page.click('button[aria-label="Personalizza la Home"]');
const themeSheet = page.getByRole('dialog', { name: 'Personalizza la Home' });
check(await themeSheet.locator('.theme-swatch').count() === 8, 'mostra le otto anteprime dei temi');
for (const [id, name, status] of [['ossidiana', 'Ossidiana', 'black-translucent'], ['yuhi', 'Yūhi', 'default']]) {
  await themeSheet.getByRole('button', { name, exact: true }).click();
  await page.waitForFunction((key) => document.documentElement.dataset.theme === key && !document.querySelector(`[data-preview="${key}"]`).disabled, id);
  check((await api('/api/settings')).theme === id && await page.evaluate(() => localStorage.getItem('ledgy-theme')) === id &&
    await page.locator('meta[name="apple-mobile-web-app-status-bar-style"]').getAttribute('content') === status,
    `preferenza, primo avvio e barra di stato per ${name}`);
}
await themeSheet.getByRole('button', { name: 'Acqua 1 · Classico' }).click();
await page.waitForFunction(() => document.documentElement.dataset.theme === 'aqua1' && !document.querySelector('[data-preview="aqua1"]').disabled);
check((await api('/api/settings')).theme === 'aqua1', 'salva Acqua 1 con il suo identificatore originale');
await themeSheet.getByRole('button', { name: 'Salvia', exact: true }).click();
await page.waitForFunction(() => document.documentElement.dataset.theme === 'light' && !document.querySelector('[data-preview="light"]').disabled);
await page.click('[aria-label="Personalizza la Home"] button[aria-label="Nascondi Saldo totale dei conti"]');
await page.click('[aria-label="Personalizza la Home"] button[aria-label="Sposta su Entrate e uscite"]');
await page.waitForTimeout(500);
await page.click('[aria-label="Personalizza la Home"] button[aria-label="Chiudi"]');
const home = (await api('/api/bootstrap')).settings.home_layout;
check(home.includes('cashflow') && !home.includes('balance') && home.indexOf('cashflow') < home.indexOf('accounts'), 'la Home si personalizza e si salva');
check(await page.isVisible('h2:has-text("Entrate e uscite")'), 'la scheda Entrate e uscite è in Home');

// Categorie: un gruppo facoltativo si accende e si spegne.
await page.goto(`${BASE}/#/categorie`);
await page.click('button[aria-label="Accendi Animali"]');
await page.waitForSelector('button[aria-label="Spegni Animali"]');
check((await api('/api/bootstrap')).categories.some((c) => c.name === 'Veterinario'), 'accende un gruppo di categorie');
await page.click('button[aria-label="Spegni Animali"]');
await page.waitForSelector('button[aria-label="Accendi Animali"]');

// Regola: anteprima sullo storico.
await page.goto(`${BASE}/#/regole/${grabRule}`);
await page.click('button:has-text("Prova")');
await page.waitForSelector('p:has-text("Corrisponde a")');
check(true, "l'anteprima della regola risponde");

// Impostazioni: fuso orario.
await page.goto(`${BASE}/#/altro/settings`);
await page.selectOption('select:near(:text("Fuso orario"))', 'Asia/Jakarta');
await page.waitForTimeout(600);
check((await api('/api/settings')).timezone === 'Asia/Jakarta', 'salva il fuso orario');
await page.selectOption('select:near(:text("Fuso orario"))', 'Asia/Makassar');
await page.waitForTimeout(400);

await page.goto(`${BASE}/#/altro/access`);
await page.waitForSelector('a:has-text("Crea account")');
check(!(await page.isVisible('text=Cambia password')), "l'ospite non vede cambio password e codice di recupero");

// Crea l'account: con dati sul dispositivo chiede cosa farne e chiede conferma.
await page.click('a:has-text("Crea account")');
await page.waitForFunction(() => location.hash === '#/account/crea');
await page.waitForSelector('input[type=email]');
check(await page.isVisible('text=Continua senza account'), 'la pagina account si può lasciare senza registrarsi');
await page.fill('input[type=email]', EMAIL);
await page.fill('input[autocomplete=new-password] >> nth=0', PASSWORD);
await page.fill('input[autocomplete=new-password] >> nth=1', PASSWORD);
await page.click('button.primary:has-text("Crea account")');
await page.waitForSelector('text=Porta i dati nel nuovo account');
await page.click('button:has-text("Inizia con un account vuoto")');
await page.waitForSelector('[role=alertdialog]');
check(await page.isVisible('[role=alertdialog] >> text=Non si può annullare'), 'la scelta che cancella i dati chiede conferma');
await page.click('[role=alertdialog] button:has-text("Annulla")');
check(!(await page.isVisible('[role=alertdialog]')) && (await me()).guest === true, 'annullando la conferma non cambia nulla');
await page.click('button:has-text("Porta i dati nel nuovo account")');
await page.click('[role=alertdialog] button:has-text("Conferma")');
await page.waitForSelector('.tabbar');
check((await me()).email === EMAIL, 'crea l’account portando i dati');
const owned = (await api('/api/transactions?limit=500')).items.length;
check(owned >= 3, `i dati dell'ospite sono nell'account (${owned} movimenti)`);
await page.goto(`${BASE}/#/altro/access`);
await page.waitForSelector('text=Cambia password');

// Codice di recupero: si crea con la password e si vede una volta sola.
await page.click('button:has-text("Crea il codice di recupero")');
await page.fill('input[aria-label="Password attuale per creare il codice"]', PASSWORD);
await page.click('button:has-text("Crea il codice")');
await page.waitForSelector('text=non lo vedrai più');
const shown = (await page.textContent('.raw')).trim();
check(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){5}$/.test(shown), 'mostra il codice di recupero nel formato giusto');
await page.click("button:has-text(\"L'ho salvato\")");
check(await page.isVisible('text=Attivo dal'), 'dopo il salvataggio il codice risulta attivo e non è più visibile');

// Backup: esporta e reimporta in "aggiungi" (non deve duplicare nulla).
await page.goto(`${BASE}/#/altro/backup`);
const activeIds = (await api('/api/transactions?limit=500')).items.map((t) => t.id).sort();
const before = activeIds.length;
const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Esporta backup")')]);
const file = join(mkdtempSync(join(tmpdir(), 'ledgy-e2e-')), 'backup.json');
await download.saveAs(file);
const backup = JSON.parse(readFileSync(file, 'utf8'));
const exportedIds = backup.tables.transactions.filter((t) => t.deleted_at == null).map((t) => t.id).sort();
check(backup.format === 'ledgy-backup' && JSON.stringify(exportedIds) === JSON.stringify(activeIds), `esporta il backup (${before} movimenti attivi)`);
const [csv] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Esporta CSV")')]);
check(csv.suggestedFilename().endsWith('.csv'), 'esporta il CSV');
await page.setInputFiles('input[type=file]', file);
await page.waitForSelector('text=Come vuoi importarlo?');
await page.click('button:has-text("Aggiungi ai dati attuali")');
await page.waitForSelector('text=già presenti', { timeout: 20000 });
check((await api('/api/transactions?limit=500')).items.length === before, '"aggiungi" con lo stesso backup non duplica');
// "Sostituisci": l'account torna uguale al backup riscrivendo solo le differenze (la spesa aggiunta dopo sparisce).
await api('/api/transactions', json({ amount: 3, currency: 'EUR', merchant: 'Dopo il backup E2E' }));
await page.setInputFiles('input[type=file]', file);
await page.waitForSelector('text=Come vuoi importarlo?');
await page.click('button:has-text("Sostituisci i dati attuali")');
await page.click('button:has-text("Sì, sostituisci tutto")');
await page.waitForSelector('text=Backup ripristinato', { timeout: 30000 });
const restored = (await api('/api/transactions?limit=500')).items;
check(restored.length === before && !restored.some((t) => t.merchant === 'Dopo il backup E2E') && await page.isVisible('text=1 tolti'),
  '"sostituisci" rimette il backup e toglie solo la spesa aggiunta dopo');

// Esce: l'app torna ospite, vuota. Una spesa da ospite, poi rientra e la aggiunge all'account.
await page.goto(`${BASE}/#/altro/access`);
await page.click('button:has-text("Esci")');
await page.waitForSelector('text=Stai usando Ledgy senza account');
check((await me()).guest === true && (await api('/api/transactions')).items.length === 0, "dopo l'uscita si riparte da ospite, senza i dati dell'account");
await api('/api/transactions', json({ amount: 5, currency: 'EUR', merchant: 'Spesa da ospite E2E' }));
await page.goto(`${BASE}/#/account`);
await page.click('button:has-text("Password dimenticata?")');
check(await page.isVisible('text=Codice di recupero'), '"Password dimenticata?" chiede il codice di recupero');
await page.click("text=Torna all'accesso");
await page.fill('input[type=email]', EMAIL);
await page.fill('input[type=password]', PASSWORD);
await page.click('button.primary:has-text("Entra")');
await page.waitForSelector("text=Aggiungi all'account");
check(await page.isVisible("text=Sostituisci i dati dell'account") && await page.isVisible("text=Usa solo i dati dell'account"), 'entrando con dati offre le tre scelte');
await page.click("button:has-text(\"Aggiungi all'account\")");
await page.click('[role=alertdialog] button:has-text("Conferma")');
await page.waitForSelector('.tabbar');
check((await me()).email === EMAIL && (await api('/api/transactions?limit=500')).items.length === before + 1, "rientra e aggiunge la spesa fatta da ospite");

// Regola da un movimento: il tasto nel dettaglio apre l'editor già compilato, il salvataggio torna al movimento.
const barCat = (await api('/api/bootstrap')).categories.find((c) => c.name === 'Bar e caffè').id;
const ruleTx = await api('/api/transactions', json({ amount: 4, currency: 'EUR', merchant: 'Caffetteria Regola E2E', category_id: barCat }));
await page.goto(`${BASE}/#/m/${ruleTx.id}`);
await page.waitForSelector('.category-icon use[href$="#ledgy-coffee"]', { state: 'attached' });
check(true, 'Bar e caffè mostra la tazzina anche con la categoria storica del conto');
await page.click('a:has-text("Crea una regola per Caffetteria Regola E2E")');
await page.waitForFunction(() => document.querySelector('input[aria-label="Valore"]')?.value);
check(await page.inputValue('input[aria-label="Valore"]') === 'caffetteria regola e2e', "l'editor parte con il negozio del movimento");
await page.click('button:has-text("Salva")');
await page.waitForFunction((id) => location.hash === `#/m/${id}`, ruleTx.id);
const made = (await api('/api/rules')).items.find((r) => r.name === 'Caffetteria Regola E2E');
check(made && made.definition.actions.category_id === barCat && !made.definition.soft, 'crea la regola dal movimento e torna al dettaglio');

// Home: il riquadro in alto ha speso del mese, saldo totale e altre due cifre.
await page.goto(`${BASE}/#/`);
await page.reload(); // i movimenti aggiunti sopra passano dall'API, non dall'app: si ricarica
await page.click('.periodpill-label'); // il periodo è quello scelto prima in Statistiche: si torna al mese
await page.click('[aria-label="Seleziona periodo"] button:has-text("Questo mese")');
await page.waitForSelector('.hero-card >> text=Al giorno');
// «Al giorno» c'è già prima dei dati (mostra «…»), mentre l'invito al budget aspetta la lettura di `/budgets`,
// che è separata da quella di `/stats`: senza questa attesa il controllo correva prima della risposta (CI del 13 dic).
await page.waitForSelector('.hero-card >> text=Imposta un budget mensile', { timeout: 5000 }).catch(() => {});
check(await page.isVisible('.hero-card >> text=Spesa del mese') && await page.isVisible('.hero-card >> text=Imposta un budget mensile'), 'senza budget il riquadro mostra spesa, media e invito al budget');
const sumEur = (await api('/api/bootstrap')).accounts.reduce((t, a) => t + (a.balance_eur ?? 0), 0);
const conti = (await page.textContent('h2:has-text("Conti") >> xpath=../..')).replace(/\s/g, '');
check(conti.includes((Math.abs(sumEur) / 1000).toFixed(2).replace('.', ',')), 'il totale dei conti è la somma dei conti');
check(!(await page.isVisible('text=Cattura attiva')) && !(await page.isVisible('text=Collega un telefono')), 'lo stato della cattura non è più in Home');
// Budget mensile (tavola 01, approvata l'11 dic 2026): speso, disponibili, confronto fra quota usata e giorno del mese e quanto al giorno.
await api('/api/budgets', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ category_id: '*', amount: 5_000_000 }) });
await page.reload();
await page.waitForSelector('.hero-card .hero-today');
check(await page.isVisible('.hero-card >> text=Budget mensile') && await page.isVisible('.hero-card >> text=Spesi')
  && await page.isVisible('.hero-card >> text=/^Oggi (puoi ancora spendere|sei oltre di)/') && await page.isVisible('.hero-card >> text=/Restano nel mese|Oltre il budget/'),
  'con il budget il riquadro dice quanto si può spendere oggi e quanto resta nel mese');
// Periodo della Home: tocco sul nome → anno, da inizio anno, date a scelta.
await page.click('.periodpill-label');
await page.click('[aria-label="Seleziona periodo"] button:has-text("Quest’anno")');
await page.waitForSelector('.hero-card >> text=Speso quest’anno');
// La previsione arriva dopo il totale (su un computer lento non era ancora disegnata al controllo).
await page.waitForSelector('.hero-card >> text=a fine anno', { timeout: 8000 }).catch(() => {});
check(await page.isVisible('.hero-card >> text=a fine anno') && (await page.textContent('.periodpill-title')).includes(String(new Date().getFullYear())), 'sceglie l’anno dalla Home, con previsione a fine anno');
await page.click('.periodpill-label');
await page.click('[aria-label="Seleziona periodo"] button:has-text("Questo mese")');
await page.waitForSelector('.hero-card .hero-today');
await page.goto(`${BASE}/#/altro`);
check(await page.waitForSelector('a[href="#/cattura"] >> text=/Attiva su|Nessun telefono|nessun segnale/', { timeout: 5000 }).then(() => true, () => false), 'lo stato della cattura è in Altro');

await checkManualEntry(browser, BASE, await page.context().storageState());
check(true, 'inserimento manuale: importi, fusi, preferito, spazio esaurito e reinvio della coda');

await checkAuditOffline(browser, BASE, await page.context().storageState());
check(true, 'spese in attesa: sessione scaduta, entrata in coda, dettaglio provvisorio, rifiuto corretto (casi 02, 03, 10, 11)');

await checkAuditDetail(browser, BASE, await page.context().storageState());
check(true, 'dettaglio e filtri: importo KWD invariato, nota in scrittura conservata, filtro generale tenuto (casi 12, 14, 21)');
await checkAudit161(browser, BASE, await page.context().storageState());
check(true, 'seconda verifica: rettifica col saldo futuro, decimali in italiano, divisione in KWD (casi 173, 180, 181)');
await checkAudit196(browser, BASE, await page.context().storageState());
check(true, 'terza verifica: correzione nella valuta cambiata, budget ambiguo o negativo, file di backup scelto per ultimo (casi 222, 225, 230)');
await checkPlanning(browser, BASE);
check(true, 'conti, giroconto con risposta persa, percentuali, rate, budget, saldo e bozza');
await checkAudit233(browser, BASE, await page.context().storageState());
check(true, 'quarta verifica: spesa in attesa corretta dopo un viaggio, primo di due viaggi sovrapposti, budget di categoria senza totale, categoria senza movimenti, fascia «2,5» (casi 250, 260, 261, 263, 271)');
await checkAudit287(browser, BASE, await page.context().storageState());
check(true, 'quinta verifica: la quota aperta su rete lenta non riscrive quella di prima (caso 307)');
await checkInstant(browser, BASE, await page.context().storageState());
check(true, 'modifiche mostrate subito: natura ed eliminazione prima della risposta del server, rifiuto che torna indietro');
await checkAssistantClear(browser, BASE, await page.context().storageState());
check(true, 'assistente: «Svuota la chat» con conferma e avviso delle bozze non salvate');
await checkPlacesAndSubscriptions(browser, BASE, await page.context().storageState());
check(true, 'paese di una spesa con un tocco, paese del viaggio proposto dal nome, «È il rinnovo di…?» nella pagina Abbonamenti');

await checkSidePanel(browser, BASE, await page.context().storageState());
check(true, 'computer: dettaglio accanto ai movimenti, «Indietro», elimina con «Annulla» e tutta pagina');
await checkFees(browser, BASE, await page.context().storageState());
check(true, 'costi bancari: si aprono sui movimenti, «indietro» li ritrova aperti, categoria dall’icona');
await checkGestures(browser, BASE);
check(true, 'pannelli e «indietro», + tenuto premuto, categoria dall’icona, elenco dal dettaglio, scheda del conto, tasti al computer');
await checkNewDay(browser, BASE, await page.context().storageState());
check(true, 'app ripresa il giorno dopo: Home al giorno nuovo, Aggiungi con l’ora di adesso');
await checkConfirm(browser, BASE, await page.context().storageState());
check(true, 'scollegare un telefono chiede conferma');

await checkMovementsAndBudget(browser, BASE, await page.context().storageState());
check(true, 'movimenti e budget: pagine, fusi, ricerche sovrapposte, tastiera, valuta e ultimo giorno');

// Svuota il bilancio: chiede conferma, toglie solo i movimenti, tiene conti, categorie e impostazioni.
const accountsBefore = (await api('/api/bootstrap')).accounts.length;
const txBefore = (await api('/api/transactions?limit=500')).items.length;
await page.goto(`${BASE}/#/altro`);
await page.locator('.ld-menu [data-panel="backup"]').click();
check(!await page.isVisible('[role=alertdialog]'), 'aprire la sezione dei dati non avvia lo svuotamento');
const wipe = page.locator('#ld-wipe').getByRole('button', { name: 'Svuota il bilancio' });
await wipe.click();
await page.waitForSelector('[role=alertdialog] >> text=Sei sicuro');
await page.click('[role=alertdialog] button:has-text("Annulla")');
check((await api('/api/transactions?limit=500')).items.length === txBefore, '"Annulla" non cancella niente');
await wipe.click();
await page.click('[role=alertdialog] button:has-text("Sì, svuota")');
await page.waitForSelector('text=Bilancio svuotato');
const boot = await api('/api/bootstrap');
check((await api('/api/transactions?limit=500')).items.length === 0 && boot.accounts.length === accountsBefore && boot.categories.length > 10 && (await me()).email === EMAIL,
  'svuota il bilancio: movimenti cancellati, conti, categorie e account restano');

await page.goto(`${BASE}/#/altro/access`);
await page.click('button:has-text("Elimina account")');
await page.fill('input[aria-label="Password per eliminare l\'account"]', PASSWORD);
await page.click('button:has-text("Elimina per sempre")');
await page.waitForSelector('text=Stai usando Ledgy senza account');
const gone = await page.evaluate(async ([e, p]) => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: e, password: p }) })).status, [EMAIL, PASSWORD]);
check(gone === 401, "elimina l'account di prova");
check(errors.length === 0, `nessun errore in console${errors.length ? `: ${errors.join(' | ')}` : ''}`);
await browser.close();
if (failures.length) {
  console.error(`\n${failures.length} controlli falliti`);
  process.exit(1);
}
console.log('\nTutti i controlli passati');
