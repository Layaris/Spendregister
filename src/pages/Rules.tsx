import { useEffect, useRef, useState } from 'react';
import type { Band, Condition, ConditionField, ConditionOp, Rule, RuleActions, RuleDefinition } from '../../shared/rules';
import { parseTypedAmount } from '../../shared/money';
import { api, type Tx } from '../api';
import { Icon } from '../icons';
import { whenDone } from '../router';
import { useApi, useList, useStore } from '../store';
import { HowItWorks, CategoryIcon, CategorySelect, ConfirmButton, ErrorBox, Loading, Toggle, TopBar } from '../ui';
import { countOf, NATURE_LABEL } from '../util';

const FIELDS: Array<[ConditionField, string]> = [
  ['merchant', 'Il negozio'], ['text', 'Il testo della notifica'], ['app', "L'app o carta"], ['currency', 'La valuta'],
  ['amount_eur', "L'importo in euro"], ['hour', "L'ora"], ['weekday', 'Il giorno'], ['source', 'Come è arrivata'],
];
/** Campi con pochi valori possibili: si scelgono, non si scrivono (nessuno poteva sapere che «La fonte» voleva «capture»). */
const CHOICES: Partial<Record<ConditionField, Array<[string, string]>>> = {
  weekday: ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'].map((d, i) => [String(i + 1), d]),
  source: [['capture', 'notifica'], ['manual', 'scritta a mano']],
};
const choiceLabel = (field: ConditionField, value: string) => CHOICES[field]?.find(([v]) => v === value)?.[1] ?? value;
const OPS: Array<[ConditionOp, string]> = [
  ['contains', 'contiene'], ['not_contains', 'non contiene'], ['equals', 'è uguale a'], ['starts', 'inizia con'], ['regex', 'corrisponde a (regex)'],
  ['lt', 'è minore di'], ['gte', 'è almeno'], ['gt', 'è maggiore di'], ['lte', 'è al massimo'],
];

/**
 * Le parole di una condizione scritte per chi legge: «\\bgrab\\b|gojek( ride)?» diventa «grab, gojek ride». Serve solo a
 * mostrarle; un'espressione che non si riesce a sciogliere resta com'è.
 */
export function plainWords(op: ConditionOp, value: unknown): string[] {
  const text = String(value ?? '');
  if (op !== 'regex') return [text];
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { current += ch + (text[++i] ?? ''); continue; }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === '|' && depth === 0) { parts.push(current); current = ''; } else current += ch;
  }
  parts.push(current);
  const clean = (p: string) => p
    .replace(/\(\?[!=][^)]*\)/g, '')
    .replace(/\\b|[\^$]/g, '')
    .replace(/(?:\\[sW]|\.)[*+?]*/g, ' ')
    .replace(/\\d[*+?]*/g, '')
    .replace(/\[([^\]])[^\]]*\]/g, '$1')
    .replace(/\(\?:/g, '(')
    .replace(/\(([^()]*)\)\??/g, (_, inner: string) => inner.split('|').join('/'))
    .replace(/\\(.)/g, '\u0000$1')
    .replace(/[?*+]/g, '')
    .replace(/\u0000/g, '')
    .replace(/\s+/g, ' ').trim();
  const words = [...new Set(parts.map(clean).filter(Boolean))];
  return words.length ? words : [text];
}

/** Che cosa fa una regola, a parole. Le fasce vengono prima: quando ci sono decidono loro, non la categoria di base. */
export function ruleEffect({ actions: a, bands }: RuleDefinition, catName: (id: string) => string): string {
  if (bands?.length) return `Dipende dall’importo: ${countOf(bands.length, 'fascia', 'fasce')}`;
  if (a.category_id) return catName(a.category_id);
  if (a.ask?.length) return `Chiede: ${a.ask.map(catName).join(' o ')}`;
  if (a.merchant) return `Diventa «${a.merchant}»`;
  if (a.labels?.length) return `Aggiunge ${a.labels.join(', ')}`;
  return 'Cambia i dettagli';
}

export function RulesList() {
  const store = useStore();
  const { data, error, reload } = useList<{ items: Rule[] }>('/rules');
  const toggle = async (r: Rule) => {
    await api(`/rules/${r.id}`, { method: 'PUT', json: { enabled: !r.enabled } });
    reload();
  };
  /** Quando vale: le parole del negozio da sole, le altre condizioni con il loro nome. */
  const when = (r: Rule) => r.definition.conditions.map((c) => {
    const words = plainWords(c.op, c.value).map((w) => choiceLabel(c.field, w));
    const list = words.slice(0, 4).join(', ') + (words.length === 5 ? ' e un altro' : words.length > 5 ? ` e altri ${words.length - 4}` : '');
    if (c.field === 'merchant' && (c.op === 'regex' || c.op === 'contains')) return list;
    const op = c.op === 'regex' ? 'contiene' : c.op === 'between' ? 'è fra' : OPS.find((o) => o[0] === c.op)?.[1] ?? '';
    return `${FIELDS.find((f) => f[0] === c.field)?.[1].toLowerCase() ?? ''} ${op} ${list}${c.op === 'between' ? ` e ${c.value2}` : ''}`;
  }).join(' · ') || 'Sempre';
  return (
    <div className="stack" style={{ gap: 14 }}>
      <TopBar heading title="Regole" backTo="/altro" right={<a className="btn primary" href="#/regole/nuova"><Icon name="plus" size={18} />Nuova</a>} />
      <HowItWorks>Si applicano in ordine, dall'alto: la prima che sceglie la categoria vince, le etichette si sommano.</HowItWorks>
      <ErrorBox error={error} />
      {!data ? !error && <Loading /> : (
        [{ title: 'Le tue regole', note: 'Vincono sempre.', items: data.items.filter((r) => !r.definition.soft), closed: false },
          { title: 'Predefinite per chi viaggia', note: 'Valgono finché non correggi tu la categoria di quel negozio.', items: data.items.filter((r) => r.definition.soft && !onlyName(r)), closed: true },
          { title: 'Nomi puliti', note: 'Solo il nome: “STARBUCKS 1234 CANGGU” diventa “Starbucks”. Oltre a queste, migliaia di negozi e marche si riconoscono da soli.', items: data.items.filter((r) => r.definition.soft && onlyName(r)), closed: true }]
          .filter((g) => g.items.length).map((g) => (
        <details key={g.title} className="card rules-group" open={!g.closed}>
          <summary className="row between" style={{ cursor: 'pointer', listStyle: 'none' }}>
            <span className="stack grow" style={{ gap: 0 }}><span className="h2">{g.title} <span className="muted" style={{ fontWeight: 400, fontSize: 15 }}>· {g.items.length}</span></span><span className="muted" style={{ fontSize: 13 }}>{g.note}</span></span>
            <span className="rules-chevron" aria-hidden="true"><Icon name="next" size={18} /></span>
          </summary>
          {g.items.map((r) => (
            <div key={r.id} className="row rule-row">
              {r.definition.actions.category_id && !r.definition.bands?.length ? <CategoryIcon id={r.definition.actions.category_id} size={36} />
                : <span className="lrow-ic" style={{ width: 36, height: 36 }}><Icon name={r.definition.bands?.length ? 'split' : 'store'} size={17} /></span>}
              <a href={`#/regole/${r.id}`} className="grow stack" style={{ gap: 2, textDecoration: 'none', color: 'inherit', minWidth: 0, overflowWrap: 'anywhere', opacity: r.enabled ? 1 : 0.55 }}>
                <b>{r.name}</b>
                <span style={{ fontSize: 13.5 }}>{ruleEffect(r.definition, store.catName)}</span>
                <span className="muted" style={{ fontSize: 12.5 }}>{when(r)}</span>
              </a>
              <Toggle on={r.enabled} label={`Regola ${r.name} attiva`} onChange={() => toggle(r)} />
            </div>
          ))}
        </details>
          ))
      )}
    </div>
  );
}

/** Regola predefinita che cambia solo il nome del negozio. */
const onlyName = (r: { definition: RuleDefinition }) => !r.definition.actions.category_id && !r.definition.bands?.length && !r.definition.actions.ask?.length;

const EMPTY: RuleDefinition = { conditions: [{ field: 'merchant', op: 'contains', value: '' }], actions: {} };

export function RuleEditor({ id }: { id: string }) {
  const store = useStore();
  const isNew = id === 'nuova';
  const existing = useApi<{ items: Rule[] }>(isNew ? null : '/rules');
  const [name, setName] = useState('');
  const [priority, setPriority] = useState(100);
  const [def, setDef] = useState<RuleDefinition>(EMPTY);
  const [useBands, setUseBands] = useState(false);
  const [preview, setPreview] = useState<{ matched: number; changed: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applyHistory, setApplyHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  // Da un movimento (#/regole/nuova?da=<id>): regola già compilata con negozio, categoria e natura.
  const from = isNew ? new URLSearchParams(location.hash.split('?')[1] ?? '').get('da') : null;
  const source = useApi<Tx>(from ? `/transactions/${from}` : null);
  // Anche la bozza da un movimento si compila una volta sola: la sincronizzazione ricarica il movimento e riscriveva nome,
  // condizione e natura appena cambiati (caso 330).
  const filled = useRef<string | null>(null);
  useEffect(() => {
    const t = source.data;
    if (!t || filled.current === t.id) return;
    filled.current = t.id;
    setName(t.merchant ?? '');
    setDef({
      conditions: [{ field: 'merchant', op: 'contains', value: (t.merchant ?? '').toLowerCase() }],
      actions: { ...(t.category_id ? { category_id: t.category_id } : {}), ...(t.nature ? { nature: t.nature } : {}) },
    });
    setApplyHistory(true);
  }, [source.data]);

  // Si carica una volta sola: un aggiornamento dei dati (sincronizzazione) non cancella la bozza in scrittura (caso 279).
  const loaded = useRef(false);
  useEffect(() => {
    const r = existing.data?.items.find((x) => x.id === id);
    if (r && !loaded.current) {
      loaded.current = true;
      setName(r.name); setPriority(r.priority); setDef(r.definition); setUseBands(!!r.definition.bands?.length);
      setLabelsText(null);
    }
  }, [existing.data, id]);

  const [labelsText, setLabelsText] = useState<string | null>(null);
  const setCond = (i: number, patch: Partial<Condition>) => setDef({ ...def, conditions: def.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const setActions = (patch: Partial<RuleActions>) => setDef({ ...def, actions: { ...def.actions, ...patch } });
  const bands = def.bands ?? [];
  const setBand = (i: number, patch: Partial<Band>) => setDef({ ...def, bands: bands.map((b, j) => (j === i ? { ...b, ...patch } : b)) });

  // Soglie scritte come le scrive l'utente («2,50»): un testo che non è un numero ferma il salvataggio (caso 117).
  const num = (v: unknown) => {
    const a = typeof v === 'number' ? v : parseTypedAmount(String(v ?? ''), 'EUR');
    if (a == null || !Number.isFinite(a)) throw new Error(`«${String(v)}» non è un importo`);
    return a;
  };
  const clean = (): RuleDefinition => ({
    conditions: def.conditions.filter((c) => String(c.value).trim() !== '').map((c) => (['lt', 'lte', 'gt', 'gte', 'between'].includes(c.op) || (c.op === 'equals' && ['amount_eur', 'hour', 'weekday'].includes(c.field))
      ? { ...c, value: num(c.value), ...(c.op === 'between' ? { value2: num(c.value2) } : {}) } : c)),
    actions: Object.fromEntries(Object.entries(def.actions).filter(([, v]) => v !== '' && v != null && !(Array.isArray(v) && !v.length))) as RuleActions,
    // Le soglie restano testo mentre si scrive («2,» non diventa 2 e poi 25) e si convertono qui (caso 271).
    bands: useBands ? bands.map((b) => ({ ...b, ...(b.min != null ? { min: num(b.min) } : {}), ...(b.max != null ? { max: num(b.max) } : {}) })) : undefined,
    ...(def.soft ? { soft: true } : {}),
  });

  // Il server lavora a pagine (limite di CPU di Cloudflare): si richiama finché next non è null.
  const runPreview = async () => {
    setError(null);
    setPreview(null);
    try {
      let after = 0;
      let matched = 0;
      let changed = 0;
      for (;;) {
        const r = await api<{ matched: number; changed: number; next: number | null }>('/rules/preview', { method: 'POST', json: { definition: clean(), after } });
        matched += r.matched;
        changed += r.changed;
        if (r.next == null) break;
        after = r.next;
      }
      setPreview({ matched, changed });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // Un tocco solo: il secondo, mentre il primo applica la regola al passato, rifaceva tutto da capo.
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const leave = whenDone();
    try {
      const payload = { name, priority, definition: clean() };
      const saved = isNew ? await api<{ id: string; updated_at?: string }>('/rules', { method: 'POST', json: payload })
        : { id, ...(await api<{ updated_at?: string }>(`/rules/${id}`, { method: 'PUT', json: payload })) };
      const ruleId = saved.id;
      if (applyHistory) {
        let after = 0;
        let changed = 0;
        for (;;) {
          // Tutte le pagine con la regola appena salvata: se un'altra scheda la cambia, il server si ferma (caso 272).
          const r = await api<{ changed: number; next: number | null }>(`/rules/${ruleId}/apply`, { method: 'POST', json: { after, version: saved.updated_at } });
          changed += r.changed;
          if (r.next == null) break;
          after = r.next;
        }
        store.toast(`Regola salvata, ${changed === 1 ? '1 movimento aggiornato' : `${changed} movimenti aggiornati`}`);
      } else store.toast('Regola salvata');
      leave(from ? `/m/${from}` : '/regole');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const leave = whenDone();
    await api(`/rules/${id}`, { method: 'DELETE' });
    store.toast('Regola eliminata');
    leave('/regole');
  };

  if (!isNew && !existing.data) return <Loading error={existing.error} />;
  // Eliminata altrove, o da un collegamento vecchio: un modulo vuoto sembrava una regola da rifare e «Salva» falliva.
  if (!isNew && !loaded.current && !existing.data?.items.some((r) => r.id === id)) {
    return <div className="stack"><TopBar backTo="/regole" /><p className="empty">Questa regola non c’è più.</p></div>;
  }

  return (
    <div className="stack" style={{ gap: 14 }}>
      <TopBar backTo={from ? `/m/${from}` : '/regole'} />
      {from && <p className="lead">Regola per le spese come questa: cambia ciò che serve, per esempio aggiungi le fasce di importo come per Grab (sotto 2 € taxi, sopra 6 € cibo).</p>}
      <label className="field"><span>Nome della regola</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Es. Grab" /></label>

      <section className="card">
        <h2 className="h2">Quando</h2>
        {def.conditions.map((c, i) => (
          <div key={i} className="stack" style={{ gap: 6, paddingBottom: 8, borderBottom: '1px solid var(--line)' }}>
            <div className="row" style={{ gap: 6 }}>
              <select className="input" aria-label="Cosa guardare" value={c.field} onChange={(e) => {
                const field = e.target.value as ConditionField;
                const first = CHOICES[field]?.[0][0];
                setCond(i, { field, ...(first ? { op: 'equals', value: first } : CHOICES[c.field] ? { value: '' } : {}) });
              }}>{FIELDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              <select className="input" aria-label="Confronto" value={c.op} onChange={(e) => setCond(i, { op: e.target.value as ConditionOp })}>{OPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            </div>
            <div className="row" style={{ gap: 6 }}>
              {CHOICES[c.field] && CHOICES[c.field]!.some(([v]) => v === String(c.value))
                ? <select className="input" aria-label="Valore" value={String(c.value)} onChange={(e) => setCond(i, { value: e.target.value })}>{CHOICES[c.field]!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                : <input className="input" aria-label="Valore" value={String(c.value)} onChange={(e) => setCond(i, { value: e.target.value })} />}
              <button className="iconbtn" style={{ background: 'var(--sunken)' }} aria-label="Togli condizione" onClick={() => setDef({ ...def, conditions: def.conditions.filter((_, j) => j !== i) })}><Icon name="close" size={18} /></button>
            </div>
          </div>
        ))}
        <button className="btn ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setDef({ ...def, conditions: [...def.conditions, { field: 'merchant', op: 'contains', value: '' }] })}>+ Aggiungi condizione</button>
      </section>

      <section className="card">
        <div className="row between"><h2 className="h2">Fasce di importo</h2><Toggle on={useBands} label="Usa fasce di importo" onChange={() => { setUseBands(!useBands); if (!bands.length) setDef({ ...def, bands: [{ max: 2, actions: {} }, { min: 2, actions: {} }] }); }} /></div>
        {useBands ? (
          <>
            {bands.map((b, i) => (
              <div key={i} className="stack" style={{ gap: 6, padding: 10, background: 'var(--sunken)', borderRadius: 12 }}>
                <div className="row" style={{ gap: 6, fontSize: 14 }}>
                  <span>Da</span>
                  <input className="input num" style={{ width: 80 }} inputMode="decimal" aria-label="Da euro" value={b.min ?? ''} onChange={(e) => setBand(i, { min: e.target.value === '' ? undefined : e.target.value as unknown as number })} />
                  <span>a</span>
                  <input className="input num" style={{ width: 80 }} inputMode="decimal" aria-label="A euro" placeholder="oltre" value={b.max ?? ''} onChange={(e) => setBand(i, { max: e.target.value === '' ? undefined : e.target.value as unknown as number })} />
                  <span>€</span>
                  <button className="iconbtn" aria-label="Togli fascia" onClick={() => setDef({ ...def, bands: bands.filter((_, j) => j !== i) })}><Icon name="close" size={18} /></button>
                </div>
                <div className="seg" role="group" aria-label="Cosa fare in questa fascia">
                  <button aria-pressed={!b.actions.ask} onClick={() => setBand(i, { actions: { category_id: b.actions.category_id } })}>Categoria</button>
                  <button aria-pressed={!!b.actions.ask} onClick={() => setBand(i, { actions: { ask: b.actions.ask ?? [] } })}>Chiedimi</button>
                </div>
                {b.actions.ask ? (
                  <>
                    <span className="muted" style={{ fontSize: 13 }}>Ti chiedo tra:</span>
                    {[0, 1].map((k) => (
                      <CategorySelect key={k} value={b.actions.ask?.[k] ?? null} onChange={(v) => { const ask = [...(b.actions.ask ?? [])]; ask[k] = v ?? ''; setBand(i, { actions: { ask: ask.filter(Boolean) } }); }} />
                    ))}
                  </>
                ) : (
                  <CategorySelect value={b.actions.category_id ?? null} onChange={(v) => setBand(i, { actions: { category_id: v ?? undefined } })} />
                )}
              </div>
            ))}
            <button className="btn ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setDef({ ...def, bands: [...bands, { min: bands[bands.length - 1]?.max, actions: {} }] })}>+ Aggiungi fascia</button>
          </>
        ) : (
          <label className="field"><span>Categoria</span><CategorySelect value={def.actions.category_id ?? null} onChange={(v) => setActions({ category_id: v ?? undefined })} kind="all" /></label>
        )}
      </section>

      <section className="card">
        <h2 className="h2">Imposta anche</h2>
        <label className="field"><span>Nome pulito</span><input className="input" value={def.actions.merchant ?? ''} onChange={(e) => setActions({ merchant: e.target.value || undefined })} placeholder="Es. Grab" /></label>
        <div className="field"><span>Natura</span>
          <div className="seg" role="group" aria-label="Natura">
            {(['must', 'need', 'want'] as const).map((n) => <button key={n} aria-pressed={def.actions.nature === n} onClick={() => setActions({ nature: def.actions.nature === n ? undefined : n })}>{NATURE_LABEL[n]}</button>)}
          </div>
        </div>
        {/* Il testo resta com'è scritto (virgole comprese) e si divide in etichette a parte (caso 126). */}
        <label className="field"><span>Etichette, separate da virgola</span><input className="input" value={labelsText ?? (def.actions.labels ?? []).join(', ')} onChange={(e) => { setLabelsText(e.target.value); setActions({ labels: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) }); }} /></label>
        <label className="field"><span>Priorità (più bassa = prima)</span><input className="input num" type="number" value={priority} onChange={(e) => setPriority(Number(e.target.value))} /></label>
      </section>

      <section className="card">
        <h2 className="h2">Prova sullo storico</h2>
        {preview ? <p style={{ margin: 0, fontSize: 14 }}>Corrisponde a <b>{countOf(preview.matched, 'movimento', 'movimenti')}</b>; <b>{preview.changed}</b> {preview.changed === 1 ? 'cambierebbe' : 'cambierebbero'} categoria o natura. La fascia “chiedimi” non tocca il passato.</p>
          : <p className="muted" style={{ margin: 0, fontSize: 14 }}>Controlla quanti movimenti passati cambierebbero.</p>}
        <div className="row between">
          <button className="btn" onClick={runPreview}>Prova</button>
          <label className="row" style={{ gap: 8, fontSize: 14 }}>Applica al passato <Toggle on={applyHistory} label="Applica ai movimenti passati" onChange={() => setApplyHistory(!applyHistory)} /></label>
        </div>
      </section>

      <ErrorBox error={error} />
      <button className="btn primary block" disabled={busy || !name.trim()} onClick={save}>{busy ? 'Salvo…' : 'Salva regola'}</button>
      {!isNew && <ConfirmButton className="btn ghost" ask="Eliminare la regola?" style={{ color: 'var(--danger)', alignSelf: 'center' }} onConfirm={remove}>Elimina regola</ConfirmButton>}
    </div>
  );
}
