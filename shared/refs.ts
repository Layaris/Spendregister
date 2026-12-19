type Row = Record<string, unknown>;

/**
 * Riferimenti che puntano a righe assenti (conto, categoria, etichetta, movimento): la copia è stata letta mentre un
 * altro dispositivo scriveva (caso 88). Chi copia ripete la lettura o si ferma, non consegna un file incoerente.
 */
export function missingRefs(tables: Record<string, Row[] | undefined>): string[] {
  const ids = (t: string) => new Set((tables[t] ?? []).map((r) => String(r.id)));
  const accounts = ids('accounts');
  const categories = ids('categories');
  const labels = ids('labels');
  const txs = ids('transactions');
  const out: string[] = [];
  for (const t of tables.transactions ?? []) {
    if (t.account_id != null && !accounts.has(String(t.account_id))) out.push(`conto ${t.account_id}`);
    if (t.category_id != null && !categories.has(String(t.category_id))) out.push(`categoria ${t.category_id}`);
  }
  for (const c of tables.categories ?? []) if (c.parent_id != null && !categories.has(String(c.parent_id))) out.push(`categoria ${c.parent_id}`);
  for (const l of tables.transaction_labels ?? []) {
    if (!labels.has(String(l.label_id))) out.push(`etichetta ${l.label_id}`);
    if (!txs.has(String(l.transaction_id))) out.push(`movimento ${l.transaction_id}`);
  }
  return [...new Set(out)];
}
