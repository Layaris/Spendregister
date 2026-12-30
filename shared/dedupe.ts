// Doppioni: la stessa notifica può arrivare da più telefoni o essere reinviata.

export interface DedupeCandidate {
  amount: number;
  currency: string;
  merchant_raw: string | null;
  occurred_at: string;
}

const WINDOW_MS = 3 * 60 * 1000;

function merchantKey(m: string | null): string {
  // Lettere di ogni alfabeto: due negozi cinesi diversi non diventano lo stesso (caso 106).
  return (m ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** Stesso negozio: nome uguale, o uno è l'inizio dell'altro (la banca lo taglia). «Pizzeria Sole» e «Pizzeria Luna» no (caso 189). */
function sameShop(ka: string, kb: string): boolean {
  if (ka === kb) return true;
  const [short, long] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  return short.length >= 4 && long.startsWith(short);
}

export function isLikelyDuplicate(a: DedupeCandidate, b: DedupeCandidate): boolean {
  if (a.amount !== b.amount || a.currency !== b.currency) return false;
  const dt = Math.abs(Date.parse(a.occurred_at) - Date.parse(b.occurred_at));
  if (!(dt <= WINDOW_MS)) return false;
  const ka = merchantKey(a.merchant_raw);
  const kb = merchantKey(b.merchant_raw);
  return !ka || !kb || sameShop(ka, kb);
}

/** Inizio della nota di una notifica contata insieme a un'altra uguale: l'app riconosce da qui che si può separare. */
export const COUNTED_ONCE = 'Contata una volta sola';

/**
 * Titolo e corpo di una notifica per riconoscere la stessa arrivata da un altro telefono: il comando iPhone ripete il
 * titolo in testa al testo, MacroDroid no; spazi e caratteri invisibili non contano. Solo le impronte: finiscono nel segno
 * «in corso», non il testo.
 */
export interface NoticePrint { title: string; body: string }
export function noticeText(title: string | null | undefined, text: string): NoticePrint {
  const plain = (v: string) => v.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const t = plain(title ?? '');
  const b = plain(text);
  return { title: t, body: t && b !== t && b.startsWith(`${t} `) ? b.slice(t.length + 1) : b };
}
export async function noticePrint(title: string | null | undefined, text: string): Promise<NoticePrint> {
  const { title: t, body: b } = noticeText(title, text);
  const print = async (v: string) => (v ? (await sha256Hex(v)).slice(0, 20) : '');
  return { title: await print(t), body: await print(b) };
}

/** Stesso corpo e stesso titolo (o uno senza). Con titoli diversi vale solo se negozio e importo letti sono gli stessi. */
export function sameNotice(a: NoticePrint, b: NoticePrint, samePayment: boolean): boolean {
  return a.body === b.body && (!a.title || !b.title || a.title === b.title || samePayment);
}

/** Lo stesso nome di negozio, non solo l'inizio: serve quando il titolo delle due notifiche è diverso. */
export const sameShopText = (a: string | null, b: string | null) => !!merchantKey(a) && merchantKey(a) === merchantKey(b);

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Riferimento della banca scritto nella notifica (RRN, numero di riferimento, ID della transazione): identifica il
 * pagamento anche se la notifica arriva più tardi o da un altro telefono (casi 212, 223), e due riferimenti diversi
 * sono due pagamenti (caso 232). Solo codici lunghi con almeno una cifra, per non prendere parole.
 */
export function bankReference(text: string): string | null {
  const re = /(?:\bRRN|\bRef(?:erence)?\b|\bRef\.|\bRiferimento|\bRif\.|\bReferensi|\bID\s+transaksi|\bTransaction\s+ID|\bTrx\s*ID|交易单号|商户单号|流水号)([^\n\d]{0,40}?)([A-Z0-9-]*\d[A-Z0-9-]{5,40})/gi;
  for (const m of text.matchAll(re)) {
    // «Ref pelanggan 1223…», «Rif. mandato …», «Riferimento conto IT60…», «Ref. no HP 0812…»: è il codice del cliente,
    // del conto o del telefono, uguale a ogni pagamento, non la ricevuta (audit Fable del 9 dic: i mesi dopo erano doppioni).
    if (/\b(?:pelanggan|cliente|customer|mandat[oe]|mandate|conto|iban|account|rekening|card|carta|kartu|hp|phone|telefono|nomor|contratto|contract|utenza|id pel)\b/i.test(m[1])) continue;
    // «Original transaction ID …» in un rimborso cita il pagamento di prima: non è la ricevuta di questo (caso 289).
    if (/\b(?:original[e]?|originario|orig\.?|asli|awal|原)\s*$/i.test(text.slice(Math.max(0, (m.index ?? 0) - 14), m.index))) continue;
    const v = m[2];
    // «Rif. operazione del 09-12-2026»: una data non è un codice (due pagamenti uguali nello stesso giorno sparivano).
    if (/^(?:\d{1,2}-\d{1,2}-\d{4}|\d{4}-\d{1,2}-\d{1,2})$/.test(v)) continue;
    if (v.replace(/\D/g, '').length >= 6) return v.toUpperCase();
  }
  return null;
}
