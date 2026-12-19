import { stripMarks } from './text';

// Negozi con nomi diversi: la stessa catena arriva come "STARBUCKS SEMINYAK", "Starbucks Coffee", "PT Starbucks".
// merchantKey toglie quello che cambia (maiuscole, accenti, numeri del punto vendita, sigle societarie);
// suggestMerges propone i gruppi da unire, che l'utente conferma uno per uno.

/** Nome di un pagamento a un QR personale di WeChat o Alipay ("WeChat QR DAo3x3"): niente categoria da indovinare. */
export const isQrMerchant = (name: string | null | undefined) => !!name && /^(WeChat|Alipay) QR\b/.test(name);

const LEGAL = new Set(['pt', 'cv', 'tbk', 'ud', 'srl', 'snc', 'sas', 'ltd', 'llc', 'inc', 'co', 'corp', 'gmbh', 'ag', 'bv', 'sa', 'sdn', 'bhd', 'pte', 'plc', 'the', 'store', 'shop', 'toko']);

/** Nomi che si uniscono in una volta sola (un gruppo di scritture: tre per nome). Oltre, la richiesta è rifiutata. */
export const MAX_MERGE = 50;

// Chiavi già calcolate: Abbonamenti confronta ogni pagamento recente con ogni abbonamento, sempre con gli stessi nomi
// (audit del 10 dic, P02). Si svuota oltre 5.000 nomi.
const keyMemo = new Map<string, string>();

export function merchantKey(name: string | null | undefined): string {
  if (!name) return '';
  const known = keyMemo.get(name);
  if (known !== undefined) return known;
  if (keyMemo.size >= 5000) keyMemo.clear();
  const key = computeKey(name);
  keyMemo.set(name, key);
  return key;
}

function computeKey(name: string): string {
  // `stripMarks` e non una lista di caratteri scritta a mano: quella copriva solo il primo blocco di segni combinanti
  // e lasciava il segno al thai e agli alfabeti fuori blocco, che diventavano due negozi diversi (audit del 12 dic 2026).
  const words = stripMarks(name)
    .toLowerCase()
    // Lettere di ogni alfabeto (caso 71: "广州地铁月票" prima diventava vuoto).
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((w) => w && !LEGAL.has(w) && !/^\d+$/.test(w) && !/^[a-z]?\d{2,}[a-z]?$/.test(w));
  return words.join(' ');
}

export interface MerchantCount { merchant: string; n: number }

// Prime parole che non dicono quale negozio è (in Bali "Warung Made" e "Warung Babi Guling" sono due posti diversi).
const GENERIC = new Set([
  'warung', 'toko', 'rumah', 'kedai', 'depot', 'bengkel', 'apotek', 'klinik', 'hotel', 'villa', 'resort', 'homestay', 'guest', 'house',
  'cafe', 'caffe', 'coffee', 'kopi', 'restaurant', 'restoran', 'ristorante', 'trattoria', 'pizzeria', 'bakery', 'bar', 'pub', 'bistro',
  'kitchen', 'grill', 'sushi', 'pizza', 'burger', 'gelato', 'spa', 'salon', 'laundry', 'market', 'supermarket', 'minimarket', 'mart',
  'pharmacy', 'farmacia', 'bank', 'pasar', 'mini', 'super', 'new', 'grand', 'royal', 'bali', 'beach', 'little', 'big', 'happy', 'green',
  // «PAYPAL *SPOTIFY» e «PAYPAL *STEAM» non sono lo stesso negozio (audit dell'8 dic sera).
  'paypal', 'pt', 'cv', 'ud', 'the', 'la', 'le', 'il', 'el', 'di', 'da', 'de', 'and', 'my', 'mr', 'mrs', 'sun', 'blue', 'red', 'black', 'white', 'golden',
]);

/** Prima parola che identifica la marca ("starbucks"), se è abbastanza lunga e non è generica. */
function brandWord(key: string): string | null {
  const w = key.split(' ')[0];
  return w && w.length >= 5 && !GENERIC.has(w) ? w : null;
}

/** Gruppi di nomi che sembrano lo stesso negozio: stessa chiave, stessa prima parola di marca ("Starbucks Seminyak",
 *  "Starbucks Coffee"), oppure una chiave è l'inizio dell'altra a fine parola (almeno 5 lettere).
 *  Il nome proposto è quello usato più spesso. */
export function suggestMerges(items: MerchantCount[], max = 30): { into: string; names: string[]; n: number }[] {
  const byKey = new Map<string, MerchantCount[]>();
  for (const it of items) {
    // Ogni QR di WeChat o Alipay è un venditore a sé (scelta del proprietario, 28 nov 2026): mai proposti da unire.
    if (isQrMerchant(it.merchant)) continue;
    const k = merchantKey(it.merchant);
    if (k.length < 3) continue;
    const g = brandWord(k) ?? k;
    const list = byKey.get(g);
    if (list) list.push(it);
    else byKey.set(g, [it]);
  }
  // Chiavi più corte per prime: ognuna raccoglie quelle che iniziano con lei.
  const keys = [...byKey.keys()].sort((a, b) => a.length - b.length || a.localeCompare(b));
  const taken = new Set<string>();
  const groups: { into: string; names: string[]; n: number }[] = [];
  for (const k of keys) {
    if (taken.has(k)) continue;
    const members = [...byKey.get(k)!];
    // Una parola generica da sola («Warung», «Hotel», «PayPal») non raccoglie i nomi che cominciano con lei (audit Fable del 9 dic).
    if (k.replace(/ /g, '').length >= 5 && !GENERIC.has(k)) {
      for (const other of keys) {
        if (other !== k && !taken.has(other) && other.startsWith(`${k} `)) {
          members.push(...byKey.get(other)!);
          taken.add(other);
        }
      }
    }
    taken.add(k);
    if (members.length < 2) continue;
    members.sort((a, b) => b.n - a.n || a.merchant.length - b.merchant.length);
    // Una proposta si unisce in una volta: al massimo MAX_MERGE nomi, i più usati; gli altri tornano proposti dopo.
    const some = members.slice(0, MAX_MERGE);
    groups.push({ into: some[0].merchant, names: some.map((m) => m.merchant), n: some.reduce((a, m) => a + m.n, 0) });
  }
  return groups.sort((a, b) => b.n - a.n).slice(0, max);
}

/**
 * Stesso negozio anche se scritto diverso ("Netflix", "NETFLIX.COM", "PAYPAL *NETFLIX"): stessa chiave, una che
 * inizia con l'altra, o la parola di marca dell'uno tra le parole dell'altro. Serve a non registrare due volte
 * una spesa ricorrente quando arriva anche la notifica vera.
 */
export function sameMerchant(a: string | null | undefined, b: string | null | undefined): boolean {
  // QR di WeChat o Alipay: lo stesso venditore solo con lo stesso codice (la chiave toglie le cifre e li rendeva uguali).
  if (isQrMerchant(a) || isQrMerchant(b)) return !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const ka = merchantKey(a);
  const kb = merchantKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  // «Warung» e «Warung Made», «PayPal» e «PAYPAL *SPOTIFY»: il nome generico da solo non è lo stesso negozio dell'altro.
  if ((ka.startsWith(`${kb} `) && !GENERIC.has(kb)) || (kb.startsWith(`${ka} `) && !GENERIC.has(ka))) return true;
  const wa = ka.split(' ');
  const wb = kb.split(' ');
  const ba = brandWord(ka) ?? (wa.length === 1 && ka.length >= 4 ? ka : null);
  const bb = brandWord(kb) ?? (wb.length === 1 && kb.length >= 4 ? kb : null);
  const brand = ba && wb.includes(ba) ? ba : bb && wa.includes(bb) ? bb : null;
  if (!brand || GENERIC.has(brand)) return false;
  // Stessa prima parola ma il resto dice negozi diversi: «Centro Tennis Aurora» e «Centro Ottico Miro», «Apple Music» e
  // «Apple TV» (caso 184: una ricevuta cancellava la rata dell'altro). Codici, numeri e parole di contorno
  // («com», «bill», «coffee»…) non distinguono: «Starbucks Seminyak» e «Starbucks Coffee» restano lo stesso.
  const extras = (ws: string[]) => ws.filter((w) => w !== brand && w.length >= 2 && !/\d/.test(w) && !NOISE.has(w) && !GENERIC.has(w));
  const ea = extras(wa);
  const eb = extras(wb);
  // Ognuno ha una parola che l'altro non ha: negozi diversi, anche se condividono la città (caso 210: «Centro Tennis
  // Bologna» e «Centro Ottico Bologna»). Un nome che aggiunge solo parole all'altro resta lo stesso negozio.
  return !(ea.some((w) => !eb.includes(w)) && eb.some((w) => !ea.includes(w)));
}

/** Parole che non distinguono un negozio da un altro (domini, forme societarie, «pagamento»…). */
const NOISE = new Set(['com', 'net', 'org', 'co', 'id', 'sg', 'my', 'th', 'io', 'www', 'inc', 'ltd', 'llc', 'pte', 'plc', 'gmbh', 'srl', 'spa', 'ab', 'bv', 'sa',
  'limited', 'tbk', 'corp', 'bill', 'billing', 'payment', 'payments', 'pay', 'subscription', 'sub', 'store', 'online', 'shop', 'official', 'indonesia', 'international']);
