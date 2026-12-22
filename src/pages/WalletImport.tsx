// Altro › Importa da Wallet: chiave dell'API di Wallet (solo in memoria, mai salvata), controllo di conti e
// categorie, poi l'import a pagine con la barra di avanzamento.
import { useState } from 'react';
import { shiftDay } from '../../shared/time';
import { walletResume } from '../../shared/wallet';
import { api } from '../api';
import { Icon } from '../icons';
import { go } from '../router';
import { useStore } from '../store';
import { CategorySelect, ErrorBox, TopBar } from '../ui';
import { countOf, formatDayShort, formatMoney, MONTH_NAMES } from '../util';

interface WAccount { id: string; name: string; currency: string; type: string; archived: boolean; balance: number | null; suggest: string }
interface WCategory { id: string; name: string; parent: string | null; group: string | null; suggest: string | null }
interface Prep { total: number; first: string | null; ledgy: { count: number; first: string | null; wallet?: number; first_own?: string | null }; accounts: WAccount[]; categories: WCategory[]; labels: string[] }

const shortDate = (day: string) => formatDayShort(day).replace(/^1 /, '1° ');
const longDate = (day: string) => `${day.slice(8, 10) === '01' ? '1°' : Number(day.slice(8, 10))} ${MONTH_NAMES[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

const wait = (s: number) => new Promise((ok) => setTimeout(ok, s * 1000));

export function WalletImport() {
  const store = useStore();
  const [token, setToken] = useState('');
  const [prep, setPrep] = useState<Prep | null>(null);
  const [accounts, setAccounts] = useState<Record<string, string>>({});
  const [categories, setCategories] = useState<Record<string, string | null>>({});
  const [onlyBefore, setOnlyBefore] = useState(true);
  const [align, setAlign] = useState(true);
  const [showCats, setShowCats] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; expected?: number | null; imported: number; already: number; note: string } | null>(null);
  const [result, setResult] = useState<{ imported: number; already: number; aligned: number; notes: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const read = async () => {
    setError(null);
    setBusy(true);
    try {
      const p = await api<Prep & { retry_after?: number }>('/import/wallet/prepare', { method: 'POST', json: { token } });
      if (p.retry_after) throw new Error(`Wallet chiede una pausa: riprova tra ${countOf(Math.ceil(p.retry_after / 60), 'minuto', 'minuti')}.`);
      setPrep(p);
      setAccounts(Object.fromEntries(p.accounts.map((a) => [a.id, a.archived && a.suggest === 'new' ? 'skip' : a.suggest])));
      setCategories(Object.fromEntries(p.categories.map((c) => [c.id, c.suggest])));
      // Se in Ledgy c'è solo roba già importata da Wallet, questa è la ripresa di un'importazione interrotta: «Tutti»,
      // altrimenti il filtro «fino al primo movimento proprio» non riprenderebbe le pagine mancanti (S10).
      setOnlyBefore(walletResume(p.ledgy).filter);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    if (!prep) return;
    setError(null);
    setBusy(true);
    try {
      const start = await api<{ accounts: Record<string, string>; started_at?: string }>('/import/wallet/start', {
        method: 'POST', json: { accounts: prep.accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: accounts[a.id] ?? 'new' })), labels: prep.labels },
      });
      const before = onlyBefore ? walletResume(prep.ledgy).day : null;
      let done = 0, imported = 0, already = 0, unmapped = 0, conflicts = 0;
      // Conti dove Wallet dice che sta una riga che qui è stata divisa a mano ed è cambiata: non si allineano.
      const held = new Set<string>();
      setProgress({ done, imported, already, note: '' });
      // Wallet può cambiare mentre si legge (una spesa arretrata aggiunta, una tolta): il totale di ogni pagina si confronta
      // con quello della prima pagina. Se cambia si rilegge tutto da capo una volta (i già importati si saltano) e si tolgono
      // quelli spariti; se cambia ancora i saldi non si allineano (caso 313). Non con il totale di «Leggi»: quello conta
      // tutto Wallet, le pagine solo fino al giorno scelto, e con «fino al giorno» sembrava sempre cambiato (audit del 10 dic, D01).
      let expected: number | null = null;
      let changed = false;
      let changedAt0 = false;
      let stable = true;
      // Codici di Wallet scritti da questa importazione: la pulizia finale tocca solo questi, mai ciò che un'altra scheda
      // ha importato intanto (audit del 10 dic, D01).
      const created: string[] = [];
      for (let pass = 0; pass < 2; pass++) {
        const keep: string[] = [];
        // Righe annullate in Wallet: non entrano in `keep`, ma contano per sapere quante righe la rilettura ha visto.
        const voided: string[] = [];
        changed = false;
        let offset: number | null = 0;
        while (offset != null) {
          const r: { imported: number; already: number; skipped: number; unmapped?: number; next: number | null; retry_after?: number; total?: number | null; ids?: string[]; voided?: string[]; created?: string[]; conflicts?: number; conflict_accounts?: string[] } = await api('/import/wallet/page', {
            method: 'POST', json: { token, offset, before, since: start.started_at, accounts: { ...start.accounts, ...Object.fromEntries(Object.entries(accounts).filter(([, v]) => v === 'skip')) }, categories },
          });
          if (r.retry_after) {
            setProgress({ done, expected, imported, already, note: `Wallet chiede una pausa: riprendo tra ${r.retry_after} secondi…` });
            await wait(r.retry_after);
            continue;
          }
          if (r.total != null) {
            if (expected != null && r.total !== expected) changed = true;
            expected = r.total;
          }
          keep.push(...(r.ids ?? []));
          voided.push(...(r.voided ?? []));
          created.push(...(r.created ?? []));
          if (pass === 0) done += r.imported + r.already + r.skipped + (r.unmapped ?? 0);
          unmapped += pass === 0 ? r.unmapped ?? 0 : 0;
          imported += r.imported;
          already += pass === 0 ? r.already : 0;
          conflicts += r.conflicts ?? 0;
          for (const acc of r.conflict_accounts ?? []) held.add(acc);
          setProgress({ done, expected, imported, already, note: pass ? (changedAt0 ? 'Wallet è cambiato durante la lettura: ricontrollo…' : 'Ricontrollo che Wallet non sia cambiato…') : '' });
          offset = r.next;
        }
        if (pass === 1) {
          // `total`: se la rilettura ha visto meno righe di quante Wallet ne dichiara, la lista si è mossa sotto i piedi
          // (una data cambiata riordina le pagine) e il server non toglie niente: meglio una riga vecchia che una
          // cancellata per sbaglio (audit del 13 dic, blocco 12).
          const pr = await api<{ removed: number; unstable?: boolean }>('/import/wallet/prune', { method: 'POST', json: { keep, voided, created, total: expected } });
          imported -= pr.removed;
          if (pr.unstable) changed = true;
        }
        // La seconda passata si fa sempre, non solo quando il totale di Wallet è cambiato: una riga sostituita da
        // un'altra (altro codice, stesso numero di righe) non cambia il totale, e senza rilettura restava quella
        // vecchia e si perdeva la nuova (S12, audit del 12 dic di Codex: 80 € al posto di 40 €). Costa una seconda
        // lettura di Wallet, nessuna scrittura in più: i movimenti già importati si riconoscono dal loro codice.
        if (pass === 0) changedAt0 = changed;
        if (pass === 1 && changed) stable = false;
      }
      let aligned = 0;
      let notes: string[] = [];
      if (align && !stable) notes.push('Wallet è cambiato mentre importavo: i saldi non sono stati allineati. Rifai l’importazione quando Wallet non cambia (le spese non si duplicano).');
      if (align && stable) {
        // Anche alla fine Wallet può chiedere una pausa: si aspetta e si riprova, non si dichiara finito (caso 99).
        for (;;) {
          const f = await api<{ aligned?: number; retry_after?: number; pending?: Array<{ account_id: string; currencies: string[]; missing?: string[]; incomplete?: string; conflicts?: number }> }>('/import/wallet/finish', { method: 'POST', json: { token, align: start.accounts, blocked: [...held] } });
          if (f.retry_after) {
            setProgress({ done, expected, imported, already, note: `Wallet chiede una pausa prima dei saldi: riprendo tra ${f.retry_after} secondi…` });
            await wait(f.retry_after);
            continue;
          }
          aligned = f.aligned ?? 0;
          // Saldi non allineati per un cambio mancante (caso 98): si dice quali, e si può rifare l'allineamento.
          notes = (f.pending ?? []).map((p) => `${store.accounts.find((a) => a.id === p.account_id)?.name ?? 'Un conto'}: saldo non allineato, ${[
            p.currencies.length ? `manca il cambio ${p.currencies.join(', ')}` : '',
            p.missing?.length ? `Wallet non ha dato il saldo di ${p.missing.join(', ')}` : '',
            p.incomplete ? p.incomplete.replace(/\.$/, '') : '',
            p.conflicts ? `${countOf(p.conflicts, 'movimento diviso a mano \u00e8 cambiato', 'movimenti divisi a mano sono cambiati')} in Wallet` : '',
          ].filter(Boolean).join('; ')}. Il saldo resta com'era: controllalo o riprova più tardi l'import (le spese non si duplicano).`);
          break;
        }
      }
      if (unmapped) notes.push(`${countOf(unmapped, 'movimento di un conto Wallet non scelto non è stato importato', 'movimenti di conti Wallet non scelti non sono stati importati')}.`);
      // Le righe divise a mano non si riscrivono: l\u2019utente le guarda in Da rivedere e decide lui (audit del 18 dic 2026).
      if (conflicts) notes.push(`${countOf(conflicts, 'movimento che avevi diviso a mano \u00e8 cambiato', 'movimenti che avevi diviso a mano sono cambiati')} in Wallet: ${conflicts === 1 ? 'lo trovi' : 'li trovi'} in Da rivedere, con le parti intatte.`);
      setToken('');
      setResult({ imported, already, aligned, notes });
      await store.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const boundary = prep && walletResume(prep.ledgy).day;
  const fallback = prep?.categories.filter((c) => !categories[c.id]).length ?? 0;
  const pct = progress?.expected ? Math.min(100, Math.round(progress.done * 100 / progress.expected)) : 0;

  return (
    <div className={prep && !result ? 'workbench stack finance-page ux-wallet-page' : 'stack'}>
      <TopBar heading title="Importa da Wallet" backTo="/altro" />

      {result ? (
        <section className="card">
          <h2 className="h2">{result.notes.length ? 'Fatto, con avvisi' : 'Fatto'}</h2>
          <p style={{ margin: 0 }}>{result.imported === 1 ? 'Importato' : 'Importati'} <b>{result.imported}</b> {result.imported === 1 ? 'movimento' : 'movimenti'}{result.already ? `, ${result.already} c’erano già` : ''}.{result.aligned ? ` Saldi allineati a Wallet su ${countOf(result.aligned, 'conto', 'conti')}.` : ''}</p>
          {result.notes.map((n) => <p key={n} className="error" style={{ margin: 0 }}>{n}</p>)}
          <p className="muted" style={{ margin: 0, fontSize: 14 }}>La chiave non è stata salvata. Se vuoi, cancellala anche da Wallet (Impostazioni › REST API).</p>
          <button className="btn primary block" onClick={() => go('/movimenti')}>Vedi i movimenti</button>
        </section>
      ) : !prep ? (
        <>
          <section className="card">
            <h2 className="h2">Come si fa</h2>
            <ol style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 6, fontSize: 15 }}>
              <li>Apri <b>web.budgetbakers.com</b> dal computer o dal telefono ed entra.</li>
              <li>Vai in <b>Impostazioni › REST API</b> e crea una chiave (serve Wallet Premium).</li>
              <li>Copiala e incollala qui sotto.</li>
            </ol>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>La chiave resta solo in questa pagina: serve a leggere i dati da Wallet e non viene salvata da nessuna parte.</p>
          </section>
          <label className="field"><span>Chiave di Wallet</span>
            <input className="input" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Incolla la chiave" aria-label="Chiave di Wallet" />
          </label>
          <ErrorBox error={error} />
          <button className="btn primary block" disabled={busy || token.trim().length < 8} onClick={read}>{busy ? 'Leggo da Wallet…' : 'Leggi da Wallet'}</button>
        </>
      ) : (
        <div className="ux-grid ux-import">
          <section className="card finance-card ux-period">
            <div className="ux-subhead">
              <h2>Periodo</h2>
              <small>{prep.total.toLocaleString('it-IT', { useGrouping: true })} {prep.total === 1 ? 'movimento' : 'movimenti'}
                {prep.first && ` dal ${shortDate(prep.first)} ${prep.first.slice(0, 4)}`}
              </small>
            </div>
            {prep.ledgy.count > 0 && boundary ? <>
              <div className="ux-segment" role="group" aria-label="Quali movimenti importare">
                <button aria-pressed={onlyBefore} disabled={busy} onClick={() => setOnlyBefore(true)}>Prima del {shortDate(boundary)}</button>
                <button aria-pressed={!onlyBefore} disabled={busy} onClick={() => setOnlyBefore(false)}>Tutto lo storico</button>
              </div>
              {onlyBefore ? <>
                <div className="ux-window">
                  <div><span>Da Wallet</span><b>Fino al {shortDate(shiftDay(boundary, -1))}</b></div>
                  <div><span>Già in Ledgy</span><b>Dal {shortDate(boundary)}</b></div>
                </div>
                <small>Il {longDate(boundary)} resta escluso. {boundary === prep.ledgy.first
                  ? `Ledgy ha già ${countOf(prep.ledgy.count, 'movimento', 'movimenti')} da quel giorno.`
                  : 'Quel giorno inizia lo storico registrato fuori da Wallet.'}</small>
              </> : <small className="finance-warning">Le spese inserite separatamente nelle due app potrebbero comparire due volte.</small>}
              {!!prep.ledgy.wallet && <small>Ci sono già {countOf(prep.ledgy.wallet, 'movimento importato', 'movimenti importati')} da Wallet. Per riprendere un’importazione interrotta usa «Tutto lo storico». Le voci già importate vengono riconosciute.</small>}
            </> : <small>Importerai tutto lo storico dei conti selezionati.</small>}
          </section>
          <section className="card finance-card ux-dest">
            <div className="ux-subhead"><h2>Conti di Wallet</h2><small>Destinazione in Ledgy</small></div>
            <div>{prep.accounts.map((a) => {
              const target = store.accounts.find((x) => x.id === accounts[a.id]);
              return (
                <div key={a.id}>
                  <div className="ux-account">
                    <span className="ux-cat"><Icon name={a.archived ? 'wallet' : a.type.toLowerCase() === 'cash' ? 'cash' : 'bank'} /></span>
                    <div><b>{a.name}</b><small>{a.balance != null ? formatMoney(Math.round(a.balance * 1000), a.currency) : a.currency}{a.archived ? ' · archiviato' : ''}</small></div>
                    <select className="ux-select" aria-label={`Dove mettere ${a.name}`} value={accounts[a.id] ?? 'new'} disabled={busy} onChange={(e) => setAccounts({ ...accounts, [a.id]: e.target.value })}>
                      <option value="new">Conto nuovo</option>
                      {store.accounts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                      <option value="skip">Non importare</option>
                    </select>
                  </div>
                  {target && target.currency !== a.currency && <small className="finance-warning">{a.currency} in un conto {target.currency}. Meglio un conto nuovo.</small>}
                </div>
              );
            })}</div>
            <label className="ux-align">
              <input type="checkbox" checked={align} disabled={busy} onChange={(e) => setAlign(e.target.checked)} />
              <span><b>Allinea i saldi a Wallet</b><small>Può cambiare il saldo dei conti scelti.</small></span>
            </label>
          </section>
          <section className="card finance-card ux-catcard">
            <button className="ux-categories" onClick={() => setShowCats(!showCats)} aria-expanded={showCats}>
              <span className="ux-cat"><Icon name="tag" /></span>
              <span><b>{countOf(prep.categories.length, 'categoria', 'categorie')}</b>
                <small className={fallback ? 'finance-warning' : ''}>{fallback ? `${fallback} senza abbinamento` : 'Abbinamenti in Ledgy'}</small>
              </span>
              <Icon name={showCats ? 'down' : 'next'} size={18} />
            </button>
            {showCats && <fieldset className="stack ux-mappings" disabled={busy}>
              {prep.categories.map((c) => (
                <div key={c.id} className="stack">
                  <b>{c.parent && <span className="muted">{c.parent} › </span>}{c.name}</b>
                  <CategorySelect value={categories[c.id] ?? null} kind="all" onChange={(v) => setCategories({ ...categories, [c.id]: v })} />
                </div>
              ))}
            </fieldset>}
          </section>
          <div className="ux-import-actions stack">
            {progress && <section className="card finance-card" aria-live="polite">
              <b>{progress.done} esaminati · {progress.imported} importati</b>
              {!!progress.expected && <div className="bar"><div style={{ width: `${pct}%`, background: 'var(--accent)' }} /></div>}
              {busy && <small>{progress.note || 'Lascia aperta questa pagina fino alla fine.'}</small>}
            </section>}
            <ErrorBox error={error} />
            <div className="ux-foot">
              <button className="ux-btn ux-cancel" disabled={busy} onClick={() => { setPrep(null); setProgress(null); setError(null); }}>Indietro</button>
              <button className="ux-btn ux-strong" disabled={busy || !prep.accounts.some((a) => accounts[a.id] !== 'skip')} onClick={run}>
                {busy ? 'Importo…' : 'Importa la selezione'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
