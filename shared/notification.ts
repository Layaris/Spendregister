// Lettura delle notifiche di pagamento: lettori salvati per app, poi lettura generica.
import { amountAppearsInText, CURRENCY_TOKENS, CURRENCY_WORDS, currencyFromToken, KNOWN_CURRENCIES, MAX_AMOUNT, NOT_CURRENCY, parseAmount, WORDLIKE_CODES } from './money';

export type Direction = 'expense' | 'income';

export interface ParserDef {
  id: string;
  name: string;
  app: string;
  pattern: string;
  flags: string;
  direction: Direction;
  default_currency: string | null;
}

export interface ParsedPayment {
  amount: number;
  currency: string;
  merchant: string | null;
  direction: Direction;
  confidence: 'high' | 'medium' | 'low';
  ambiguous: boolean;
  via: string;
  /** Nome del lettore che ha letto la notifica: è la carta o la banca con cui si è pagato. */
  bank?: string;
}

export interface AiHint {
  amount?: string | number | null;
  currency?: string | null;
  merchant?: string | null;
  category?: string | null;
}

// Simboli e sigle (i più lunghi prima), nomi delle valute in maiuscolo o minuscolo, codici ISO in maiuscolo e, tranne
// quelli che sono anche parole («all», «top», «try»…), in minuscolo: la tastiera dell'iPhone spesso scrive «usd» o «Usd».
const escapeToken = (t: string) => t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const anyCase = (w: string) => [...w].map((ch) => (ch.toUpperCase() === ch.toLowerCase() ? escapeToken(ch) : `[${ch.toUpperCase()}${ch.toLowerCase()}]`)).join('');
const longestFirst = (a: string, b: string) => b.length - a.length;
const CURRENCY_ALT = [
  ...CURRENCY_TOKENS.map(([t]) => t).sort(longestFirst).map(escapeToken),
  ...CURRENCY_WORDS.map(([w]) => w).sort(longestFirst).map(anyCase),
  '[A-Z]{3}',
  ...[...KNOWN_CURRENCIES].filter((c) => !WORDLIKE_CODES.has(c) && !NOT_CURRENCY.has(c)).map(anyCase),
].join('|');
// Suffissi indonesiani e «k»: «Rp50rb», «Rp 1,2jt», «Rp 20 ribu», «Rp 15k» (U02). «k» solo attaccato al numero e mai
// davanti a un'altra lettera, così «12 USD at Kfc» resta com'è; `parseAmount` li moltiplica.
// Lo spazio (anche stretto) o l'apostrofo separano le migliaia solo davanti a esattamente tre cifre non seguite da altre
// cifre, «/», «:» o «-»: «$20 2 days» non è 202, «EUR 20,00 08/12/2026» resta leggibile, un telefono non diventa un importo
// (audit Fable medio del 9 dic).
const NUMBER = '\\d+(?:[.,]\\d+|[\\u00A0\\u202F\'’ ]\\d{3}(?![\\d/:-]))*(?:(?:k|\\s?(?:rb|ribu|jt|juta))(?![A-Za-z]))?';
const PREFIX_RE = new RegExp(`(?:^|[^A-Za-z])(${CURRENCY_ALT})\\s?(${NUMBER})`, 'g');
// Fra numero e valuta solo uno spazio sulla stessa riga: il numero del titolo («Visa •••• 1234») non va col testo.
const SUFFIX_RE = new RegExp(`(${NUMBER})[ \\t\\u00A0]?(${CURRENCY_ALT})(?![A-Za-z])`, 'g');

// Anche storni («Storno di 15,00 EUR») e «terima/menerima» (ricevere); «terima kasih» è solo «grazie» (U10).
// Accrediti delle banche indonesiane: «Transaksi kredit», «Mutasi kredit» (ma «Transaksi Kartu Kredit … di ALFAMART» è
// un acquisto con la carta di credito: «kredit» vale solo subito dopo), «Penerimaan transfer», «Saldo Anda bertambah»
// («bertambah» solo col saldo: «Poin kamu bertambah» in fondo a un pagamento non lo rende un'entrata). Non «Penerimaan
// Negara»: è il nome dei pagamenti delle tasse (MPN, NTPN), soldi che escono (D1, ripreso dalla PR 19 il 20 dic 2026).
// «Ricarica di 50 € ricevuta da Paolo»: al femminile solo con chi manda («ricevuta» da sola è lo scontrino, «una ricevuta
// da conservare» anche). Audit del 22 dic 2026.
const INCOME_WORDS =
  /\b(ricevut[oi]|ricevut[ae]\s+da\b(?!\s+\w+[aei]re\b)|in entrata|in arrivo|accredit|rimbors|refund|received|incoming|credited|masuk|diterima|dana masuk|top.?up received|stipendio|salary|storn|reversal|sent you|paid you|ti ha(?:nno)? (?:inviato|mandato|girato|trasferito|pagato)|arrivat[oi] (?:un|dei|il) (?:bonifico|accredito|soldi|denaro)|you['’]ve got money|money(?:['’]s| is) here|soldi sono arrivati|you(?:['’]ve| have) been paid|reverted|reversed|returned (?:by|from)|(?:earned|guadagnato) [^\n.]{0,4}\d[\d.,]*[^\n\d]{1,12}(?:interest|interessi)\b|interest (?:earned|credited|paid (?:in)?to your)|interessi (?:maturat|ricevut)|bunga (?:tabungan|deposito|rekening)|chargeback|emolumenti|telah ditransfer\b[^\n]{1,30} oleh\b|(?:mengirim|kirim|mentransfer|transfer) [^\n]{1,30}? ke rekening(?:mu\b| (?:anda|kamu)\b)|dapat (?:kiriman|transferan)|(?:mengirim|kirim|mentransfer|transfer) [^\n]{1,30}? ke(?:pada)? (?:anda|kamu)\b|pengembalian|dikembalikan|dikreditkan|gaji\b|menerima|terima(?!\s*kasih)|restituit[aoie]|returned to|we returned|abbiamo restituito|(?:transaksi|mutasi)\s+kredit\b|penerimaan(?!\s+negara)|saldo\b[^.\n\d]{0,30}?\sbertambah)/i;
// «100 EUR has arrived in your account from Maria», «€20 was added to your account», «Kamu dapat Rp 50.000 dari ANDI»: vale
// solo attaccato a un importo vero («10 points added to your account» in fondo a un acquisto non lo rende un'entrata).
// 23 dic 2026: un bonifico ricevuto da 100 € diventava −100 €.
const CREDITED_AMOUNT = new RegExp(`(?:(?:${CURRENCY_ALT})\\s?(?:${NUMBER})|(?:${NUMBER})\\s?(?:${CURRENCY_ALT}))\\s(?:(?:(?:has|have|was|were|has been|have been|just|has just)\\s)?(?:arrived|added|landed)\\s(?:(?:in|to|into)\\syour\\s(?:[A-Za-z]{1,12}\\s)?(?:account|balance|wallet)\\b|from\\b)|from\\s[^\\n.]{1,40}?\\s(?:(?:is|are)\\snow\\s(?:available|in\\syour)|(?:has|have|just)\\s(?:just\\s)?(?:arrived|landed))\\b|dari\\s)`, 'i');
// «You’ve got $20.00 USD from John» (24 dic 2026).
// «Kredit: IDR 100,000.00 from ANDI», «Cr Rp 100.000»: l'estratto conto in una riga.
const CREDIT_LINE = new RegExp(`(?:^|\\n|\\.\\s)\\s*(?:kredit|credit|cr)\\b:?\\s+(?:${CURRENCY_ALT})\\s?\\d`, 'i');
const GOT_FROM = /\byou(?:['’]ve| have)? got [^\d\s]{0,4}\s?\d[\d.,]*(?: [A-Z]{3})? from\b/i;
const YOU_GET = /\b(?:kamu|anda) (?:baru saja )?dapat\s/i;
const isIncome = (text: string) => {
  if (INCOME_WORDS.test(text) || GOT_FROM.test(text) || CREDIT_LINE.test(text)) return true;
  const hit = text.match(CREDITED_AMOUNT);
  return !!hit && (!/dari\s$/i.test(hit[0]) || YOU_GET.test(text.slice(Math.max(0, hit.index! - 25), hit.index! + 1)));
};
// "Cashback" da solo è un'entrata; dentro una notifica di pagamento è solo un dettaglio ("Card payment | Cashback: +$0.04").
const CASHBACK = /\bcashback\b/i;
const PAYMENT_WORDS =
  /\b(card payment|payment|paid|purchase|spent|charged|debit(?:ed)?|pagamento|pagato|acquisto|addebit|speso|pembayaran|bayar|transaksi|compra|pago|paiement|zahlung)\b/i;

// Accrediti e rimborsi in cinese (WeChat, Alipay): senza confini di parola (caso 113).
const INCOME_CJK = /(退款|到账|收款|已收|退回|入账|收入|收到了)/;

const LOGIN_HINT = /\b(?:silakan\s+)?(?:masuk|login|log in|sign in|accedi)\s+(?:ke|di|to|into|all['’]|nell['’])\s*(?:dalam\s+)?(?:aplikasi|app|akun|account|applicazione)\b/gi;

/**
 * Frase che parla di cosa succederebbe, non di cosa è successo: «Jika transaksi gagal, dana akan dikembalikan» non è un
 * rimborso avvenuto (regressione trovata scrivendo le prove di T5, audit del 12 dic di Codex).
 */
const IF_CLAUSE = /^\s*(jika|apabila|kalau|seandainya|if|qualora|se|in caso|nel caso|should)\b/i;
// «Il rimborso di 95,00 EUR verrà accreditato entro 5 giorni»: è un annuncio, non un accredito. I soldi arrivano dopo
// con la loro notifica («è stato accreditato»), e contarlo qui è contarlo due volte (audit del 13 dic 2026 di Codex).
// «Riceverai un rimborso di 95,00 EUR entro 5 giorni» è lo stesso annuncio detto dall'altra parte, e in cinese lo è
// «预计 1-3 个工作日到账» (si prevede arrivi in 1-3 giorni lavorativi): audit del 18 dic 2026.
const FUTURE_CREDIT = /\b(?:verr[àa]|sar[àa]|saranno|verranno)\s+(?:\w+\s+){0,2}(?:accreditat|rimborsat|restituit|riaccreditat|stornat)|\bwill be (?:credited|refunded|returned|reimbursed)\b|\bakan (?:dikembalikan|dikreditkan)\b|\bricever(?:ai|[àa]|ete|emo|anno)\b[^.!?\n]{0,60}?(?:rimbors|accredit|storno|stornat|cashback|indietro)|\byou will receive\s+(?:\w+\s+){0,2}(?:refund|credit|reimbursement|cashback)|\bakan menerima\s+(?:\w+\s+){0,2}(?:pengembalian|dana|refund)/i;
const FUTURE_CREDIT_CJK = /预计[^，。；！\n]{0,16}(?:到账|退回|返还)|将(?:于|在)[^，。；！\n]{0,16}(?:到账|退回|返还)|(?:到账|退回|返还)[^，。；！\n]{0,8}预计/;
/**
 * Una richiesta non è un fatto: «Hai richiesto un rimborso di 85,00 EUR» non è ancora un accredito e «Vuoi autorizzare
 * il pagamento di 85,00 EUR?» non è ancora un addebito. L'esito arriva dopo con la sua notifica, e contarli qui è
 * contarli due volte (audit di Codex del 19 dic 2026, G90-6 e G90-15: −170 € per un acquisto da 85).
 */
const REQUEST = new RegExp([
  String.raw`\b(?:hai|ho|abbiamo|avete|è stat[oa])\s+(?:\w+\s+){0,1}richiest[oa]\s+(?:\w+\s+){0,2}(?:rimbors|storn|riaccredit)`,
  String.raw`\brichiesta di (?:rimborso|storno|autorizzazione|conferma)\b`,
  String.raw`\b(?:you(?:'ve| have)? requested|refund request(?:ed)?|request(?:ed)? (?:a|for a) refund)\b`,
  String.raw`\b(?:permintaan|pengajuan) (?:refund|pengembalian)\b`,
  String.raw`\b(?:vuoi|desideri|devi|puoi)\s+(?:autorizzare|confermare|approvare)\b`,
  String.raw`\b(?:autorizza|conferma|approva)\s+(?:il|la|questo|questa|l['’])\s*(?:pagamento|transazione|acquisto|operazione|addebito)\b`,
  String.raw`\b(?:do you (?:want|wish) to|please|tap to)\s+(?:authori[sz]e|approve|confirm)\b`,
  // «Luca ti ha chiesto 10 €», «John requests $20.00»: chi chiede soldi non li ha ancora avuti (23 dic 2026).
  String.raw`\bti ha (?:ri)?chiesto\b`,
  String.raw`\b(?:requests|requested|is requesting) (?:[^\s\d]{0,4}\s?\d|money\b)`,
  // «Split bill: Luca owes you €12.00», «Luca ti deve 12 €» (24 dic 2026).
  String.raw`\b(?:owes you|ti deve)\b`,
  String.raw`\bmeminta (?:rp\b|uang\b)`,
  String.raw`\b(?:konfirmasi|setujui) (?:pembayaran|transaksi)(?: anda| ini)?\s*\?`,
].join('|'), 'i');
const REQUEST_CJK = /(请确认|待确认|请授权|待授权|待支付|请完成支付|申请退款|退款申请)/;
/** Chi incassa in un pagamento che parte da qui: una sua frase non dice che i soldi sono arrivati a me. */
const RECIPIENT = /\b(destinatari[oa]|beneficiari[oa]|recipient|payee|penerima)\b/i;
/**
 * Soldi che partono da qui, in cinese: «您向小李转账28.50元» (a Xiao Li), «转账给…». Il «款项已到账» che segue dice che
 * sono arrivati a lui, come «对方已收款», e non deve rendere entrata il pagamento (audit del 13 dic 2026 di Codex).
 */
const OUT_CJK = /(?:向|给)[^，。；！\n]{0,12}(?:转账|付款|支付|汇款)|转账给/;
/**
 * Soldi che partono da qui, nelle altre lingue: «Hai inviato 95,00 EUR a Marco», «You sent», «Anda mengirim». Come per
 * il cinese, la frase che dice che li ha ricevuti l'altro («Marco ha ricevuto il denaro») non rende entrata il
 * pagamento: resta entrata solo se il testo lo dice con una parola sua, «rimborso», «storno», «accreditato»
 * (audit del 18 dic 2026: quel bonifico in uscita diventava +95 €).
 */
const OUT_WORDS = /\b(?:hai|ho|abbiamo|avete)\s+(?:\w+\s+){0,2}(?:inviat[oi]|mandat[oi]|trasferit[oi]|girat[oi])\b|\byou (?:have )?sent\b|\banda (?:telah )?(?:mengirim|mentransfer)\b/i;
/** Ricevere, senza dire chi: in un pagamento che parte da qui il soggetto è l'altro. */
const GENERIC_IN = /\b(?:ricevut[oi]|received|diterima|menerima|terima|incassat[oi])\b/gi;

/**
 * «Pembayaran Rp 230.000 diterima. Pesananmu diproses», «Payment of IDR 1.250.000 received. Your e-ticket is ready»: il
 * negozio dice di aver ricevuto il mio pagamento, i soldi sono usciti (22 dic 2026: +230.000 invece di −230.000). Vale
 * solo se si parla di un mio ordine o biglietto e non c'è chi manda («diterima dari Budi»).
 */
const MY_ORDER = /\b(?:pesanan(?:mu| anda| kamu)|your (?:order|booking|e-?ticket|tickets?|reservation)|e-?tiket|tiket(?:mu| anda)|il tuo (?:ordine|biglietto)|la tua prenotazione)\b/i;
const SHOP_GOT_IT = /\b(?:payment|pembayaran|pagamento)\b(?:[^.!?\n]|\.\d){0,60}\b(?:received|diterima|ricevuto)\b(?! (?:from|dari|da)\b)/i;

/**
 * «Abbiamo ricevuto il tuo pagamento di 13,99 €», «Your payment of $15.49 was received», «Pembayaran Anda … telah diterima»:
 * la conferma di chi ho pagato io, senza parlare di un ordine. Audit del 24 dic 2026: +13,99 € invece di −13,99 €.
 */
const MY_PAYMENT_IN = new RegExp([
  String.raw`\b(?:received your|ricevuto il (?:tuo|vostro|suo)) (?:payment|pagamento)\b`,
  String.raw`\b(?:menerima|terima) pembayaran(?:mu| anda| kamu)\b`,
  String.raw`\b(?:your payment|il (?:tuo|vostro|suo) pagamento|pembayaran(?:mu| anda| kamu))\b(?:[^.!?\n]|\.\d){0,60}\b(?:received|ricevuto|diterima|kami terima)\b(?! (?:from|dari|da)\b)`,
].join('|'), 'i');

/** Come funzionano i rimborsi, non un rimborso: «You can request a refund within 14 days» faceva diventare entrata l'acquisto (27 dic 2026). */
const REFUND_POLICY = /\brefunds?\s[^.\d\n]{0,20}\b(?:may|might|can|could|take|within|policy)\b|\b(?:can|may|could) (?:request|get|claim|ask for)\b[^.\d\n]{0,20}\brefund|\b(?:puoi|potrai|per) (?:richiedere|chiedere|ottenere|avere)\b[^.\d\n]{0,20}\brimborso|\b(?:bisa|dapat) (?:mengajukan|meminta)\b[^.\d\n]{0,20}\b(?:refund|pengembalian)/i;
/** Entrata o spesa dal testo della notifica. */
export function directionOf(text: string): Direction {
  // In un pagamento la frase del cashback («Hai ricevuto 0,40 EUR di cashback») non fa diventare entrata l'acquisto (caso 216).
  const parts = text.split(/(?:[.!](?=\s|$)|[\n|。])+/);
  const body = PAYMENT_WORDS.test(text) && parts.some((p) => !CASHBACK.test(p)) ? parts.filter((p) => !CASHBACK.test(p)).join('. ') : text;
  // «收款方» è il beneficiario di un pagamento, non un accredito (caso 218); «收款账户» è il conto che incassa e
  // «对方已收款» vuol dire che ha incassato l'altro (T4, audit del 12 dic di Codex).
  // «付款金额￥18.00 … 二维码收款»: ho pagato io, il codice QR è di chi incassa (22 dic 2026).
  const cjk0 = body.replace(/收款(方|人|商户|商家|单位|账户|帐户)/g, '').replace(/对方(已)?(收款|到账)/g, '').replace(/付款金额|二维码收款/g, (w, _i, all: string) => (w === '二维码收款' && all.includes('付款金额') ? '' : w));
  // In un trasferimento che parte da qui l'arrivo dei soldi è dalla parte dell'altro: resta entrata solo se il testo
  // lo dice con una parola sua («退款», «收入»).
  // «若需退款，请联系商家» (se serve un rimborso, contatta il negozio) dice cosa fare, non che un rimborso è arrivato
  // (G90-5cn, 19 dic 2026).
  const cjk1 = cjk0.split(/[。！\n|]+/).filter((x) => !/^\s*(?:若|如需|如果|如有|如要|需要|想要)/.test(x)).join('。');
  const cjk = OUT_CJK.test(body) ? cjk1.replace(/(到账|已收|收到了|入账)/g, '') : cjk1;
  // Il nome del negozio non decide il verso: «Hai pagato 24,00 EUR presso Salary Man Ramen» è una spesa (caso 298).
  const shop = findMerchant(body)?.name;
  const named0 = shop && PAYMENT_WORDS.test(body) ? body.replace(shop, ' ') : body;
  const named = OUT_WORDS.test(named0) || MY_PAYMENT_IN.test(named0) || (MY_ORDER.test(named0) && SHOP_GOT_IT.test(named0)) ? named0.replace(GENERIC_IN, ' ') : named0;
  // «Masuk ke aplikasi» è l'invito ad accedere all'app, non «dana masuk» (caso 311).
  // «Il destinatario ha ricevuto il pagamento», «Dana sudah diterima oleh penerima»: a incassare è l'altro, la frase
  // non rende entrata il pagamento (T4, audit del 12 dic di Codex). Vale solo se resta un'altra frase.
  const kept = named.split(/(?:[.!](?=\s|$)|[\n|。])+/).filter((x) => !RECIPIENT.test(x) && !IF_CLAUSE.test(x) && !FUTURE_CREDIT.test(x) && !REFUND_POLICY.test(x));
  // «Resta un'altra frase» vuol dire che resta una frase che dice qualcosa sul verso: il titolo della notifica («Banca
  // Demo») è una riga a sé e teneva in vita il filtro anche quando l'unica frase informativa era stata scartata, così
  // «Hai ricevuto un bonifico di 95,00 EUR da Marco, beneficiario Luca» diventava una spesa (audit del 13 dic 2026).
  const says = (x: string) => /\d/.test(x) || isIncome(x) || PAYMENT_WORDS.test(x);
  // Con una frase che dice il pagamento e il suo importo («Hai pagato 85,00 EUR a …»), una frase senza cifre parla
  // del contorno: «Per richiedere un rimborso, contatta il negozio» non rende entrata l'acquisto (G90-5, 19 dic 2026:
  // +85 € invece di −85). Un rimborso vero porta il suo importo o sta nella frase dell'importo.
  const paying = kept.some((x) => /\d/.test(x) && PAYMENT_WORDS.test(x) && !isIncome(x));
  const told = paying ? kept.filter((x) => /\d/.test(x)) : kept;
  const mine = told.some(says) ? told : [];
  const words = (mine.length && mine.join('. ').trim() ? mine.join('. ') : named).replace(LOGIN_HINT, ' ');
  if (isIncome(words) || INCOME_CJK.test(cjk)) return 'income';
  if (CASHBACK.test(text) && !PAYMENT_WORDS.test(text)) return 'income';
  return 'expense';
}
// Operazioni non avvenute (casi 110): anche le forme flesse italiane (rifiutato, respinta, non riuscito, negato).
// Anche fondi insufficienti, pagamenti non riusciti o in lavorazione, scadenze e promemoria di rinnovo (audit Fable del 9 dic).
const SKIP_WORDS = /\b(declined|rejected|rifiutat[aeio]?|respint[aeio]|non riuscit[aeio]|negat[aeio]|ditolak|gagal|failed|unsuccessful|insufficient|could not be|tidak berhasil|tidak cukup|sedang diproses|jatuh tempo|is due|renews?\s+(?:tomorrow|on|today|in)|will renew|si rinnov(?:a|er)|fondi insufficienti|cashback up to|being processed|in lavorazione)\b/i;
// Annullati, da approvare o in attesa: non sono ancora soldi usciti o entrati (caso 297).
const NOT_YET = /\b(cancell?ed|annullat[aeio]|not (?:been )?charged|non (?:è stat[ao] )?addebitat[aeio]|requires? your approval|awaiting (?:your )?approval|no money (?:has been|was) taken|(?:is|are|still) pending|in attesa di (?:approvazione|conferma|autorizzazione)|dibatalkan|menunggu (?:persetujuan|konfirmasi|pembayaran)|bayar sebelum|selesaikan pembayaran\w*)\b/i;
// Codici di verifica: un messaggio a sé. Il promemoria in fondo a una ricevuta («Non condividere mai il tuo OTP») non
// toglie l'acquisto (caso 299): vale solo se il testo non dice anche che il pagamento è fatto.
// Blocco temporaneo sulla carta (albergo, noleggio, benzinaio) e avvisi «Pending:» in testa: i soldi non sono ancora
// usciti e l'addebito vero arriva dopo con la sua notifica, quindi contarli qui è contarli due volte (audit dell'11 dic 2026).
// «Pre-authorized payment … processed» è invece un addebito vero: il blocco è il sostantivo («pre-authorisation») o
// l'aggettivo seguito da «hold» (secondo giro dell'11 dic 2026).
// «Pagamento non autorizzato», «La tua banca non ha autorizzato il pagamento. Nessun importo addebitato»: l'operazione non
// è avvenuta, come «rifiutato» (G90-14, 19 dic 2026).
const NOT_DONE = /\bnon (?:è stat[oa] |sono stat[ie] |ha |hanno )?(?:autorizzat[aoie]|approvat[aoie]|accettat[aoie]|andat[oa] a buon fine|completat[aoie])\b|\bnessun (?:importo|addebito)\b|\bnot (?:been )?(?:authori[sz]ed|approved)\b|\b(?:was|were|has been) not (?:authori[sz]ed|approved|completed)\b|\btidak (?:disetujui|diotorisasi)\b|\bblocked (?:a|your|this) (?:payment|transaction|purchase)\b|\b(?:payment|transaction)\b[^.!?\n]{0,40}\b(?:was|has been) blocked\b|\b(?:abbiamo )?bloccato (?:un|il|questo) (?:pagamento|acquisto|addebito)\b|\bpagamento bloccato\b/i;
const HOLD = /\b(pre-?autho?ri[sz]ation|pre-?autorizzazione|preautorizzazione|autho?ri[sz](?:ation|ed) hold|hold (?:of|placed|for)|blocco temporaneo|importo bloccato)\b|(?:^|\n)\s*pending\b/i;
const SECURITY_CODE = /\b(otp|codice di verifica|verification code|kode verifikasi|kode otp)\b/i;
/** «Jangan bagikan OTP» in fondo a una ricevuta senza alcun codice è un consiglio: la spesa andava persa (27 dic 2026). */
const CODE_ADVICE = /\b(?:jangan|never|do not|don[’']t|non)\b[^.!?\n]{0,60}\b(?:otp|codice di verifica|verification code|kode verifikasi)\b/i;
const CODE_GIVEN = /\b(?:kode|code|codice|otp|pin)\b[^\d\n]{0,25}\d{4,8}\b|(?:^|[^\d.,*x])\d{6}(?![\d.,])/i;
const isCode = (text: string) => SECURITY_CODE.test(text) && !PAID.test(text) && !(CODE_ADVICE.test(text) && !CODE_GIVEN.test(text));
const PAID = /\b(hai pagato|you paid|paid|pagato|spent|charged|addebitat[aoie]|berhasil|sukses|completed|riuscit[aoie]|eseguit[aoie]|effettuat[aoie])\b/i;
/**
 * Frase che parla del pagamento, non del contorno. Serve a scegliere l'importo giusto quando il testo ne ha più d'uno:
 * un saldo, un limite, un tasso di cambio, una promozione o un minimo di spesa stanno quasi sempre in un'altra frase
 * (audit del 12 dic 2026: «Promo hingga Rp 30.000! Pembayaran Rp 45.000 di GOFOOD berhasil» registrava 30.000).
 * Più larga di PAID: «Card payment of €18.40» non contiene «paid».
 */
const PAYMENT_SENTENCE = /\b(paid|pagat[oa]|pagament[oi]|payment|pembayaran|bayar|dibayar|transaksi|transaction|acquisto|purchase|addebit(?:o|i|at[aoie])|charged|spent|spes[oa]|berhasil|sukses|completed|riuscit[aoie]|eseguit[aoie]|effettuat[aoie]|prelievo|penarikan|withdraw(?:al|n)?)\b/i;
// Rifiuti e addebiti non fatti in altre lingue e in cinese (caso 217); le parole accentate non hanno confini \b.
const SKIP_INTL = /(?:^|[^\p{L}])(refus[ée]e?s?|rejet[ée]e?s?|[ée]chou[ée]e?|rechazad[ao]s?|denegad[ao]s?|fallid[ao]s?|abgelehnt|fehlgeschlagen|recusad[ao]s?|aucun d[ée]bit|ning[uú]n cargo)(?![\p{L}])/iu;
const SKIP_CJK = /(支付失败|交易失败|扣款失败|付款失败|退款失败|申请已提交|等待商家处理|处理中|未扣款|已拒绝|被拒绝|交易关闭)/;
// «password» da sola: un messaggio di sicurezza. In fondo a una ricevuta («Never share your password») non toglie il pagamento (caso 241).
const PASSWORD_ONLY = (text: string) => /\bpassword\b/i.test(text) && !PAYMENT_WORDS.test(text) && !/\b(completed|riuscit|eseguit|completat|berhasil|sukses)/i.test(text);
// Avvisi di prezzo e di mercato (app di crypto e borsa: «BTC drops below $56,000 📉 Check it out now», 3 dic 2026):
// il numero è una quotazione, non soldi spesi. Vale solo se il testo non dice anche che un pagamento è fatto.
const PRICE_ALERT = new RegExp([
  String.raw`\b(?:drops?|dropped|falls?|fell|dips?|dipped|plunges?|plunged|crash(?:es|ed)?|rises?|rose|climbs?|climbed|jumps?|jumped|surges?|surged|soars?|soared|spikes?|spiked|breaks?|broke|crosses|crossed|hits?|reach(?:es|ed)?|trades?|trading|moves?)\s+(?:back\s+)?(?:below|above|under|over|past)\b`,
  String.raw`\b(?:is|are)\s+(?:now\s+)?(?:up|down)\s+[+-]?\d`,
  String.raw`\b(?:price|market|crypto|stock|watchlist)\s+(?:alert|movement|update)s?\b`,
  String.raw`\b(?:scende|sale|crolla|cala|sceso|salito)\s+(?:sotto|sopra|oltre)\b`,
  String.raw`\bavviso\s+(?:di\s+)?prezzo\b`,
  String.raw`\b(?:turun|naik|anjlok|melonjak)\s+(?:di\s+)?(?:bawah|atas)\b`,
  String.raw`\b(?:peringatan|notifikasi)\s+harga\b`,
].join('|'), 'i');
const PRICE_ALERT_CJK = /(跌破|突破|涨破|价格提醒|行情提醒|价格预警)/;
export const isPriceAlert = (text: string) => (PRICE_ALERT.test(text) || PRICE_ALERT_CJK.test(text)) && !PAID.test(text) && !PAYMENT_WORDS.test(text);
// Promemoria di una scadenza («Tagihan … jatuh tempo 15/12») e pubblicità («Diskon 50% hingga Rp 30.000»): l'importo
// non è stato pagato. Valgono solo se il testo non dice anche che un pagamento è fatto.
const DUE_REMINDER = /\b(jatuh tempo|payment due|due (?:on|date|by|in)|in scadenza|scade (?:il|tra|oggi|domani))\b/i;
const PROMO = /\b(promo|diskon|discount|sconto|voucher|kupon|coupon)\b[^\n]*\b(hingga|up to|fino a)\b/i;
// Un buono da usare («Voucher Rp 20.000 menunggumu!») non è una spesa nemmeno senza «hingga» (24 dic 2026).
const VOUCHER = new RegExp(`\\b(?:voucher|kupon)\\s(?:senilai |sebesar )?(?:(?:${CURRENCY_ALT})\\s?)?\\d`, 'i');
const isReminderOrPromo = (text: string) => !PAID.test(text) && (DUE_REMINDER.test(text) || ((PROMO.test(text) || VOUCHER.test(text)) && !PAYMENT_WORDS.test(text)));
/**
 * Riepiloghi del periodo («Your weekly spending is €120.00», «Questo mese hai speso 320,00 €»): la somma di spese già
 * arrivate una per una. Vale solo se è l'unico importo e non c'è un negozio (24 dic 2026: contava tutto due volte).
 */
const PERIOD = String.raw`(?:this|last) (?:week|month)|quest[ao] (?:settimana|mese)|(?:settimana|mese) scors[ao]|(?:minggu|bulan) (?:ini|lalu)`;
const SUMMARY = new RegExp(String.raw`\b(?:(?:weekly|monthly|daily) (?:spending|spend|summary|report)|spending (?:summary|report)|(?:ringkasan|rangkuman) (?:pengeluaran|mingguan|bulanan)|riepilogo (?:settimanale|mensile|giornaliero|(?:delle )?spese|della settimana|del mese)|(?:spent|speso|spending|pengeluaran)\b(?:[^.!?\n]|\.\d){0,50}\b(?:${PERIOD})|(?:${PERIOD})\b(?:[^.!?\n]|\.\d){0,40}\b(?:spent|speso|spending|pengeluaran))\b`, 'i');
/** Un addebito annunciato: quello vero arriva con la sua notifica (24 dic 2026). Si guarda solo la frase dell'importo. */
const FUTURE_CHARGE = /\b(?:will be (?:charged|debited|taken)|(?:verr[àa]|sar[àa]) addebitat[aoie]|akan (?:didebit|ditagih|didebet)|scheduled payment\b(?:[^.!?\n]|\.\d){0,60}\b(?:is|due) (?:tomorrow|on|in)|addebiteremo|pagamento programmato (?:per|il)|we(?:['’]ll| will) (?:charge|debit|take))(?![\p{L}])/iu;
/**
 * «Jika transaksi gagal, dana dikembalikan», «If declined, contact us»: dicono cosa succede in quel caso, non che è successo. Con un
 * accredito o con un importo da solo la notifica non si registrava (27 dic 2026). Una frase con un importo resta.
 */
const withoutIfs = (text: string) => text.split(/((?:[.!](?=\s|$)|[\n|。])+)/).filter((x) => /\d/.test(x) || !(IF_CLAUSE.test(x) || REFUND_POLICY.test(x))).join('');
export const isNotPayment = (text: string) => refuses(withoutIfs(text));
const refuses = (text: string) => SKIP_WORDS.test(text) || SKIP_INTL.test(text) || SKIP_CJK.test(text) || HOLD.test(text) || PASSWORD_ONLY(text)
  || NOT_YET.test(text) || NOT_DONE.test(text) || REQUEST.test(text) || REQUEST_CJK.test(text) || isCode(text) || isPriceAlert(text) || isReminderOrPromo(text) || FUTURE_CREDIT.test(text) || FUTURE_CREDIT_CJK.test(text);
// «kepada» (a) e «a.n.»/«atas nama» (intestato a) in indonesiano. Il nome finisce prima del mezzo di pagamento («pakai
// GoPay», «menggunakan Kartu Debit», «sul conto *9012»), di «for», «in data», «was/is», «Ref», di un'ora o una data
// («tgl 09/12»), di «·», « - », «(» e di «: »; un punto chiude il nome solo a fine frase («Netflix.com», «APPLE.COM/BILL»
// restano interi).
const MERCHANT_PREP = 'a favore di|c\\/o|verso|al|alla|allo|a|at|to|presso|da|di|ke|kepada|kpd\\.?|pada|from|merchant:?|a\\.n\\.?|a\\/n|atas nama|transaction with';
// Il nome finisce anche prima dell'importo in rupie scritto subito dopo («a.n. KETUT Rp. 500.000,00»: il punto di «Rp.»
// chiudeva il nome a «KETUT Rp», D3).
// Il nome finisce prima di «del 21/12», «del 21 dicembre», «ore 10:33», «pukul 10.33» e del conto di partenza («di KOPI
// KENANGAN dari Kantong Utama», «a MARIO dal conto 1234»), non a un «del» o «dari» qualsiasi («Bar del Corso», «Kopi Dari
// Hati»). Audit del 22 dic 2026.
const MONTH = '(?:gen|jan|feb|mar|apr|mag|may|mei|giu|jun|lug|jul|ago|aug|agu|set|sep|ott|oct|okt|nov|dic|dec|des)[a-z]{0,7}';
const MERCHANT_RE = new RegExp(
  `(?:\\b(?:${MERCHANT_PREP})\\s+)([A-Za-z0-9*][^\\n,;]*?)(?=\\s+(?:con|with|using|via|on|il|per|dengan|dgn|lewat\\s+(?:qris|gopay|ovo|dana|shopeepay|livin|bca|m-?banking|bi-?fast|aplikasi|kartu|rekening|transfer)|saldo\\s+(?:rp|idr|anda|akhir)|pd|kpd|sebesar|tanggal|tgl|pada|alle|at\\s+\\d|pakai|menggunakan|melalui|sul(?:la)?\\s+(?:conto|carta)|for|in data|was|has\\s+(?:been|arrived)|is\\s+(?:on|being|ready|now|delivered|tomorrow)|ref|rif|completed|telah|sudah\\s+(?:masuk|berhasil|selesai|lunas|di|ter)[a-z]*|berhasil|sukses|successful|tidak|could not|è\\s(?:stat[oa]|andat[oa]))\\b|\\s+di\\s[^\\s\\d]{0,3}\\s?\\d{1,9}(?:[.,]\\d|\\s?(?:€|eur\\b))|\\s+(?:Rp\\.?|IDR)\\s?\\d|\\s+\\d{1,2}[/:.]\\d|\\s+del\\s+\\d{1,2}(?:[/.-]\\d|\\s+${MONTH}\\b)|\\s+(?:ore|pukul|jam)\\s+\\d{1,2}[:.]\\d|\\s+(?:dari\\s+(?:kantong|rekening|rek|saldo|tabungan|kartu)|dal(?:la)?\\s+(?:conto|carta|tuo|tua)|from\\s+(?:your|my))\\b|\\s+[·|(]|\\s*\\(|\\s+[-–—]\\s|[,;\\n]|[.:](?:\\s|$)|$)`, 'i');
// «dari» (da, in indonesiano) introduce chi manda («+Rp 50.000 dari BUDI», U11), ma nei pagamenti è il conto di partenza
// («dari rekening 1234 ke TOKO»): si prova solo se le altre preposizioni non trovano un nome.
const MERCHANT_DARI = new RegExp(MERCHANT_RE.source.replace(MERCHANT_PREP, 'dari|oleh'), 'i');
// Un nome che è un importo («di 12,50 EUR», «di EUR 45,00») non è il negozio: «di» davanti all'importo è «del valore di» (U01a).
const AMOUNT_NAME = new RegExp(`^(?:(${CURRENCY_ALT})\\s?(?:${NUMBER})|(?:${NUMBER})(?:\\s?(${CURRENCY_ALT})(?![A-Za-z])|$))`);
// Parole di esito in fondo al nome («WARUNG MADE berhasil», «STARBUCKS was successful»): non sono il negozio (U01b).
// Un nome con dentro un importo non è il negozio («You made a purchase of $20.00 at Target» dava «purchase of $20»).
const AMOUNT_INSIDE = new RegExp(`(?:^|[^A-Za-z])(${CURRENCY_ALT})\\s?\\d|\\d\\s?(${CURRENCY_ALT})(?![A-Za-z])`, 'g');
const ENDS_AMOUNT = new RegExp(`^\\s*(?:$|(?:${MERCHANT_PREP})\\s)`, 'i');
/**
 * Il nome è (o contiene) un importo? Tre lettere maiuscole davanti a un numero non bastano: «KFC 24 JAM», «BAR 21»,
 * «MRT 123» sono negozi, serve una valuta vera. I codici che sono anche parole («TOP 10 Shop») contano solo se dopo il
 * numero il nome finisce o c'è un'altra preposizione («di TRY 100 da MIGROS»). Audit del 22 dic 2026.
 */
function hasAmount(name: string): boolean {
  const real = (tok: string, rest: string) => {
    const t = tok.trim();
    return !!currencyFromToken(t) && (!(/^[A-Z]{3}$/.test(t) && WORDLIKE_CODES.has(t)) || ENDS_AMOUNT.test(rest));
  };
  const head = name.match(AMOUNT_NAME);
  if (head && ((!head[1] && !head[2]) || real((head[1] ?? head[2])!, name.slice(head[0].length)))) return true;
  return [...name.matchAll(AMOUNT_INSIDE)].some((m) => real((m[1] ?? m[2])!, name.slice(m.index! + m[0].length).replace(/^[\d.,]*/, '')));
}
// Una parola di esito che resta attaccata al nome non sporca solo il nome: con lo stesso riferimento della banca,
// l'avviso «… accepted» e la ricevuta «… completed» sembravano due negozi diversi, quindi due acquisti, e la spesa
// si contava due volte (audit del 18 dic 2026: −160 € invece di −80).
// Lo stesso per le parole di stato provvisorio («… at Tech Store pending.», «processing», «in corso»): senza «is»
// davanti non sono un rifiuto né un'attesa riconosciuta, l'avviso si registra, e il nome «Tech Store pending» non era
// quello della ricevuta «completed» arrivata oltre i tre minuti (audit del 19 dic 2026: ancora −160 €).
// «complete» e «done» solo dopo il verbo («Mario Rossi is complete», D4): da soli possono essere il nome («Well Done»).
const STATUS_TAIL = /(?:\s+(?:(?:(?:was|is|has been|telah)\s+)?(?:berhasil|sukses|successful(?:ly)?|success|completed|processed|approved|accepted|confirmed|credited|disetujui|selesai|eseguit[oa]|riuscit[oa]|completat[oa]|accettat[oa]|confermat[oa]|effettuat[oa]|autorizzat[oa]|diterima|received|pending|processing|authori[sz]ed|diproses|menunggu|in corso|in attesa|in elaborazione)|(?:was|is|has been)\s+(?:complete|done)))+$/i;

// Nemmeno il proprio conto o la propria tasca («masuk ke rekening kamu dari PT MAJU», «ke Kantong Utama dari BUDI»): il nome
// è di chi manda, dopo «dari» (23 dic 2026).
// Nemmeno il numero del conto («ke rekening 1234567890 a.n. KADEK»: il nome è dopo «a.n.») né l'inizio di una frase
// inglese con l'articolo («A transaction of SGD 5.60 … at 7-ELEVEN»).
// Anche il numero da solo quando subito dopo dice a chi è intestato («Ke 1234567890 a.n. KETUT»: senza «rekening»
// davanti il nome diventava «1234567890 a.n»; scartato, la lettura riparte da «a.n.», D3). Un numero di telefono scritto
// a gruppi («ke 0812 3456 7890 Rp 50.000») non è un nome. Nemmeno il titolo «Avviso di spesa» o «Allo Bank».
const NOT_A_NAME = /^(?:cui\b|spend\b|opt\b|friends?$|refund\b|(?:spesa|pagamento|addebito|accredito|acquisto|transazione|operazione|prelievo|bonifico|bank|carta|debito|credito|rate|app|kartu|rekening)(?:\s(?:online|pos|contactless|effettuat[ao]|eseguit[ao]|su carta|lain))?$|merchant(?:$|\s*[:\d])|(?:anda|kamu)$|(?:rekening|kartu|saldo|akun|gopay|ovo|dana)(?:mu\b|\s(?:anda|kamu)\b)|kantong\b[^\n]{0,40}\sdari\s|(?:purchase|payment|charge|refund|transaction|transfer|deposit|withdrawal|new|total)\s+of\b|(?:your|my)\s+(?:card|account)\b|card\s+ending\b|(?:no\.?\s*)?(?:rekening|rek\.?|account|acct|a\/c|conto|iban)\s+[\d*x-]{4,}|[A-Za-z]{2,10}\s+\d{8,}\b|(?:[A-Za-z]{2,10}\s+)?[\d*x-]{4,}\s+(?:a\.?n\b|a\/n\b|atas nama\b)|\+?\d[\d ]{6,}$|\d{1,2}:\d{2})/i;

// Data e ora in fondo al nome («GRAMEDIA 09/12/26 14:32», «AMAZON MKTP IT in data 09/12/2026»).
// Un solo modo di leggere gli spazi (mai `\s+…\s*` di fila: su un testo con migliaia di spazi il tempo esplodeva).
const DATE_TAIL = new RegExp(`\\s+(?:(?:in data|del|on)\\s+)?(?:\\d{1,2}[/.-]\\d{1,2}(?:[/.-]\\d{2,4})?|\\d{1,2}[ -]${MONTH}[ -]\\d{2,4})(?:\\s+\\d{1,2}[:.]\\d{2})?$`, 'i');

type Found = { name: string; start: number } | null;
// L'ultima lettura: la stessa notifica chiede il negozio più volte (verso, frase dell'importo, nome).
let lastFound: { text: string; hit: Found } | null = null;

/**
 * Negozio dopo «a / at / presso…», con posizione e nome come sono scritti nel testo.
 * Più spazi di fila (anche tabulazioni e spazi non separabili, non gli a capo) si leggono come uno solo: il nome avanza
 * una lettera per volta e a ogni passo la ricerca della parola che lo chiude rileggeva tutti gli spazi rimasti, così
 * 20.000 spazi dopo il negozio costavano da 2 a 5 secondi per notifica (D2, PR 19 ripresa il 20 dic 2026). Il nome e la
 * posizione restituiti sono quelli del testo intero.
 */
function findMerchant(text: string): Found {
  if (lastFound?.text === text) return lastFound.hit;
  let hit: Found;
  if (!/[^\S\n]{2}/.test(text)) hit = findMerchantIn(text);
  else {
    // `cuts`: posizione (nel testo stretto) dello spazio rimasto al posto di ogni fila e caratteri tolti fino a lì.
    const cuts: Array<[number, number]> = [];
    let removed = 0;
    const flat = text.replace(/[^\S\n]{2,}/g, (run, offset: number) => {
      cuts.push([offset - removed, removed += run.length - 1]);
      return ' ';
    });
    const original = (i: number) => {
      let add = 0;
      for (const [at, gone] of cuts) { if (at >= i) break; add = gone; }
      return i + add;
    };
    const found = findMerchantIn(flat);
    hit = found && { name: text.slice(original(found.start), original(found.start + found.name.length)), start: original(found.start) };
  }
  lastFound = { text, hit };
  return hit;
}

/** Chi manda i soldi sta prima del verbo: «Marco Rossi ti ha inviato 12,50 €», «John sent you $20» (audit del 22 dic 2026). */
const SENDER = /(?:^|\n|[.!:]\s)([\p{L}\d][^\n.!:]{0,60}?) (?:ti ha (?:inviato|mandato|girato|trasferito|pagato)|(?:has |just )?(?:sent|paid) you|(?:(?:baru(?: saja)?|telah|sudah) )?(?:mengirim|kirim|mentransfer|transfer) [^\n]{1,30}? ke(?:pada)? (?:(?:rekening )?(?:anda|kamu)|rekeningmu))(?!\p{L})/iu;

/** Salta i nomi che sono importi e prova la preposizione dopo. */
function findMerchantIn(text: string): Found {
  const from = text.match(SENDER);
  if (from) return { name: from[1], start: from.index! + from[0].indexOf(from[1]) };
  for (const source of [MERCHANT_RE, MERCHANT_DARI]) {
    const re = new RegExp(source.source, 'gi');
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const start = m.index + m[0].length - m[1].length;
      // Una parentesi chiusa e mai aperta: il nome è partito da dentro un inciso («(di cui 2,00 € di mancia) presso …»).
      const inAside = m[1].includes(')') && !m[1].includes('(');
      // «Pagamento di SGD 5.60 da …», «di Rp 85.000 presso …»: la sola valuta, col numero subito dopo, è l'importo.
      const onlyCurrency = /^\s?\d/.test(text.slice(start + m[1].length)) && !!currencyFromToken(m[1].trim());
      if (onlyCurrency || hasAmount(m[1].trim()) || NOT_A_NAME.test(m[1].trim()) || inAside) {
        // Le preposizioni dentro il pezzo scartato («di 12 EUR presso BAR») restano da provare.
        re.lastIndex = start + 1;
        continue;
      }
      // «Imposta di bollo 34,20 EUR»: la virgola dell'importo chiudeva il nome a «bollo 34».
      const cut = /^[.,]\d/.test(text.slice(start + m[1].length)) ? m[1].replace(/\s\d[\d.]*$/, '') : m[1];
      const name = cut.replace(STATUS_TAIL, '').replace(DATE_TAIL, '');
      // «Ke 1234567890 I WAYAN SUDANA»: il numero del conto davanti non fa parte del nome.
      const account = name.match(/^\d{8,}\s(?=[A-Za-z])/)?.[0].length ?? 0;
      return { name: name.trim().length >= 2 ? name.slice(account) : m[1], start: start + account };
    }
  }
  return null;
}

// «商户：天河便利店» (ricevute cinesi con etichette). «给» anche staccato da uno spazio («付款 ¥45.00 给 星巴克», D6).
// Anche senza i due punti («商户名称 北京三快») e dopo «给» («付款128.00元给星巴克», pagato a).
const MERCHANT_CJK = /(?:(?:商户名称|商户|商家|收款方|来自)(?:\s*[:：]\s*|[ \t]+)|[元\d][ \t]?给[ \t]?)([^。\n，,;；]+)/;

// Parole di servizio da togliere quando il nome del negozio si ricava da ciò che resta sulla riga dell'importo.
const FILLER = new Set(('you paid spent payment purchase card debit credit transaction successful success completed approved accepted confirmed charged ' +
  'hai pagato speso pagamento acquisto carta addebito transazione completato riuscito eseguito accettato confermato ' +
  'anda membayar pembayaran pembayaranmu transaksi berhasil sukses disetujui selesai kartu bayar bertambah ' +
  'was autodebit ricorrente sul conto has pagado pago compra tarjeta vous avez payé paiement achat carte sie haben bezahlt zahlung kauf karte ' +
  'a at to for per di da ke ke: with con on via il la lo le the of de en sur bei an mit oleh untuk ok in at: from your tua il tuo ' +
  'debited addebitato addebitata addebitati ti hanno inviato 付款成功 支付成功 交易成功 付款金额 ' +
  'amount importo jumlah total totale sebesar rp cashback visa mastercard maestro amex qris sent saldo balance bal trx accreditato accreditati').split(/\s+/));
/** Parole di servizio solo se minuscole: con l'iniziale maiuscola sono un nome («By The Sea», «Been There»). */
const FILLER_LOWER = new Set(['were', 'been', 'by', 'ending']);
const isFiller = (w: string) => FILLER.has(w.toLowerCase()) || FILLER_LOWER.has(w);

/** Titoli che sono la banca o il portafoglio, non il negozio. */
const BANK_TITLE = /\b(?:revolut|wise|jago|seabank|bca|bri|bni|mandiri|n26|paypal|hype|satispay|bank|bank\w+|banca|banco|wallet|pay|card|carta|visa|mastercard)\b/i;

/**
 * Toglie da una parola un indirizzo senza «https://»: una lettera, poi un punto e più avanti una barra. Con una sola
 * espressione regolare una parola di 4.000 caratteri piena di punti teneva occupato il server 13 secondi (30 dic 2026).
 */
function withoutAddress(word: string): string {
  const from = word.search(/\w/);
  const dot = from < 0 ? -1 : word.indexOf('.', from + 1);
  return dot < 0 || word.lastIndexOf('/') < dot + 2 ? word : `${word.slice(0, from)} `;
}

/** Ciò che resta sulla riga dell'importo, se sembra un nome: "50 AED restaurant" → "restaurant". */
function merchantFromLine(text: string, start: number, end: number): string | null {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const nl = text.indexOf('\n', end);
  const line = `${text.slice(lineStart, start)} ${text.slice(end, nl < 0 ? text.length : nl)}`;
  const wordsOf = (part: string) => part
    .replace(/\S+/g, withoutAddress) // indirizzi tipo ntfy.sh/argomento
    // Solo WeChat e Alipay: nome tagliato dalla banca, "WEIXIN*COFFEEAROUND (H |" diventa "WEIXIN*COFFEEAROUND".
    .replace(/\s\([^)|\n]{0,4}(?=\s*(\||$))/g, (m, _g, off: number, all: string) => (/(weixin|wechat|wxpay|tenpay|alipay|zfb)\s*\*\S*[^|\n]*$/i.test(all.slice(0, off)) ? ' ' : m))
    .split(/[\s|;:,()[\]{}"“”‘’]+/)
    .map((w) => w.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '')) // punteggiatura ai bordi, non dentro ("A-A3BL" resta intero)
    .filter((w) => w && !isFiller(w) && /\p{L}/u.test(w));
  // Gli altri importi della riga (saldo, controvalore), «Your EUR balance is» e «su» non sono parti del nome (23 dic 2026).
  const words = wordsOf(line
    .replace(AMOUNT_INSIDE, (m: string, a?: string, b?: string) => {
      const tok = (a ?? b)!.trim();
      return !currencyFromToken(tok) || WORDLIKE_CODES.has(tok) || tok === 'PLN' ? m : ' ';
    })
    .replace(/\b(?:(?:your )?[A-Z]{3} balance is|direct debit|sdd|pagamento pos)\b/gi, ' ')).filter((w) => w !== 'su');
  // Google Wallet e simili: il negozio è il titolo e la riga comincia con l'importo («Esselunga⏎23,40 € con Visa ••1234»,
  // non solo «€ 23,40», che lo prendeva per caso insieme all'a capo). Il nome dell'app o della banca no: «Revolut⏎€12.50
  // Starbucks» dava «Revolut Starbucks» (audit del 22 dic 2026).
  if (!words.length && lineStart && !/[\p{L}\d]/u.test(text.slice(lineStart, start))) {
    const above = text.slice(text.lastIndexOf('\n', lineStart - 2) + 1, lineStart - 1).trim();
    const kept = above.split(/\s+/).filter((w) => /\p{L}/u.test(w) && !isFiller(w));
    if (!kept.length || above.length > 40 || paymentSpans(above).length || BANK_TITLE.test(above)) return null;
    return cleanMerchant(above);
  }
  // Una frase lunga non è un nome, anche se tolti gli importi restano poche parole («cambio applicato su 35,00 EUR. RRN …»).
  if (!words.length || wordsOf(line).length > 4) return null;
  return cleanMerchant(words.join(' ').replace(/ telah$/i, ''));
}

function cleanMerchant(m: unknown): string | null {
  // Dal telefono può arrivare qualunque cosa («merchant»: 7): solo un testo è un nome (audit Fable del 9 dic).
  if (!m || typeof m !== 'string') return null;
  const s = m.replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
  return s.length >= 2 ? s.slice(0, 120) : null;
}

const BALANCE_PREFIX = /(available balance|balance|saldo( disponibile)?|disponibile|sisa saldo|limit|limite|余额|余額|可用额度|剩余额度)(?:\s+(?:anda|kamu|is|now|akhir|tersedia|minimum|minimal|minimo|di bawah|below|sotto|sekarang|attuale|residuo|ora|low|rendah|menipis|basso|è(?: di| pari a)?|ammonta a|adalah|sebesar|of|was|(?:(?:gopay|ovo|dana|shopeepay) )?(?:(?:kamu|anda) )?(?:tinggal|tersisa)))*\s*[:：]?\s*[^\d\s]{0,4}\s*$/i;

/** In «N VALUTA M» il numero prima (in `at`) è un'ora, una carta o un codice, non l'importo. */
function numberIsOther(text: string, at: number, first: string, second: string): boolean {
  const marked = /[:/*#•·.]\s?$/.test(text.slice(Math.max(0, at - 2), at)) && !/\d[.]$/.test(text.slice(0, at));
  const grouped = (n: string) => /\d[.,\u00A0\u202F'’ ]\d/.test(n);
  // «Pizza Hut 2 ฿250»: il simbolo attaccato al secondo numero e staccato dal primo è suo (audit del 22 dic 2026).
  const attached = /^[ \t\u00A0][^\d\s]+\d/.test(text.slice(at + first.length));
  return marked || (grouped(second) && !grouped(first)) || (attached && !grouped(first));
}

/** Lettura generica: trova la prima coppia valuta + importo e un possibile esercente. */
export function parseGeneric(text: string, defaultCurrency?: string | null): ParsedPayment | null {
  // Una parola di rifiuto o di attesa in un'altra frase («… berhasil. Jika transaksi gagal, dana akan dikembalikan»,
  // «You paid $20.00 at Lidl. Your cashback is pending») non toglie il pagamento se la frase dell'importo dice che è
  // fatto; il nome del negozio non conta («Failed State Brewing»). Audit Fable del 9 dic.
  const blocked = isNotPayment(text);
  // `start`: dove comincia l'importo scritto (valuta o numero), senza il carattere che PREFIX_RE prende davanti.
  const candidates: Array<{ index: number; start: number; end: number; cur: string; num: string; tok: string }> = [];
  for (const m of text.matchAll(PREFIX_RE)) {
    const cur = currencyFromToken(m[1]);
    const index = m.index ?? 0;
    if (cur) candidates.push({ index, start: index + (m[0].startsWith(m[1]) ? 0 : 1), end: index + m[0].length, cur, num: m[2], tok: m[1] });
  }
  for (const m of text.matchAll(SUFFIX_RE)) {
    const cur = currencyFromToken(m[2]);
    const index = m.index ?? 0;
    if (cur) candidates.push({ index, start: index, end: index + m[0].length, cur, num: m[1], tok: m[2] });
  }
  // «N VALUTA M» dà due letture con la stessa valuta: «1234 EUR» e «EUR 20,00». Il numero prima è un'ora, una data, una
  // carta o un codice («10:35 Rp 50.000», «Carta 1234 EUR 20,00») se viene dopo «:», «/», «*», «#» o un puntino, o se
  // l'importo dopo ha i decimali o le migliaia e lui no; altrimenti vale lui («12,50 EUR 3 articoli»). Audit Fable del 9 dic.
  const prefixAt = new Map(candidates.map((c) => [c.start, c]));
  const drop = new Set<(typeof candidates)[number]>();
  for (const c of candidates) {
    if (c.start !== c.index) continue; // solo le letture «numero valuta»
    const p = prefixAt.get(c.end - c.tok.length);
    if (!p || p === c) continue;
    drop.add(numberIsOther(text, c.index, c.num, p.num) ? c : p);
  }
  // Anche un testo in cinese senza quelle parole («退款成功：¥45.00»): caratteri han e niente kana giapponesi.
  const chinese = /weixin|wechat|alipay|微信|支付宝|人民币|元/i.test(text) || (/[\u4e00-\u9fff]/.test(text) && !/[\u3040-\u30ff]/.test(text));
  // Codici che sono anche parole («TOP 10 deals», «GEL 2 pack») e PLN nelle notifiche indonesiane (la società elettrica,
  // non lo złoty): non valgono se c'è un altro importo con un simbolo o un codice vero.
  const indonesian = /\b(?:berhasil|pembayaran|pembelian|bayar|token|listrik|prabayar|pascabayar|tagihan|transaksi|sebesar)\b/i.test(text);
  const wordlike = (c: (typeof candidates)[number]) => {
    const t = c.tok.trim();
    return /^[A-Z]{3}$/.test(t) && (WORDLIKE_CODES.has(t) || (t === 'PLN' && indonesian));
  };
  for (const c of candidates) if (c.tok.trim() === 'PLN' && indonesian) drop.add(c);
  if (candidates.some((c) => !drop.has(c) && !wordlike(c))) for (const c of candidates) if (wordlike(c)) drop.add(c);
  candidates.splice(0, candidates.length, ...candidates.filter((c) => !drop.has(c)));
  candidates.sort((a, b) => a.index - b.index);
  // «£3.20 at Pret. You've spent £12.40 today»: il secondo è il totale della giornata, non questa spesa (23 dic 2026).
  if (candidates.length > 1) {
    const first = candidates[0];
    candidates.splice(0, candidates.length, ...candidates.filter((c) => c === first
      || !(/\b(?:spent|speso|belanja|pengeluaran)\b[^\d\n]{0,20}$/i.test(text.slice(Math.max(0, c.start - 40), c.start))
        && /^\s?(?:today|so far|this (?:week|month)|oggi|questa settimana|questo mese|hari ini|(?:minggu|bulan) ini)\b/i.test(text.slice(c.end, c.end + 25)))));
  }
  // Simbolo ambiguo seguito dal codice ISO ("¥28.50 CNY", "$12.00 SGD"): vale il codice (caso 112). Solo per i simboli usati da più valute ($, ¥, Rs, kr):
  // dopo «Rp 100.000» o «€9.00» la parola in maiuscolo è il negozio («TOP UP», «PLN», «AMD Store»), non la valuta.
  // Il solo ¥ nelle notifiche di WeChat e Alipay è yuan.
  for (const c of candidates) {
    const iso = text.slice(c.end).match(/^\s?([A-Z]{3})(?![A-Za-z])/);
    const code = iso ? currencyFromToken(iso[1]) : null;
    const symbol = /^(?:[$¥￥]|rs\.?|kr\.?)$/i.test(c.tok.trim());
    if (symbol && code) c.cur = code;
    else if (c.cur === 'JPY' && /[¥￥]/.test(c.tok) && chinese) c.cur = 'CNY';
  }
  // Saldo disponibile, cashback e simili non sono l'importo dell'operazione (caso 111).
  const before = (i: number) => text.slice(Math.max(0, i - 40), i + (text.slice(i).match(/^[^\d]*/)?.[0].length ?? 0));
  // Anche in cinese: «当前余额：800.00 CNY» è il saldo, non il prezzo (caso 310).
  // Anche «Saldo Anda Rp …», «Your balance is EUR …» (U03): solo parole brevi note fra «saldo» e l'importo.
  // «Limit kartu kredit Anda dinaikkan menjadi Rp 20.000.000»: il limite nuovo della carta (24 dic 2026).
  const isBalance = (i: number) => BALANCE_PREFIX.test(before(i))
    || /\b(?:limit|limite|plafond)\b[^.\n\d]{0,60}\b(?:menjadi|to|a)\s[^\d\s]{0,4}\s?$/i.test(text.slice(Math.max(0, i - 80), i + (text.slice(i).match(/^[^\d]*/)?.[0].length ?? 0)));
  // La commissione scritta prima del pagamento («Biaya admin Rp 6.500 untuk transfer Rp 500.000») non è l'importo (U12):
  // vale solo se c'è un altro importo, come il cashback.
  // «Minimal transaksi Rp 100.000 untuk promo»: è la soglia di una promozione, non la spesa, e la sua frase contiene
  // comunque una parola di pagamento (audit del 12 dic 2026).
  // Vale anche per un tetto («cashback hingga Rp 25.000», «up to $20»): un importo introdotto da un minimo o da un
  // massimo è il confine di una promozione, non quello che hai pagato. Non dipende dal sostantivo che lo precede, che
  // può essere «promo», «cashback», «voucher» o nessuno (audit del 12 dic 2026, secondo giro: con «untuk transaksi
  // berikutnya» nella stessa frase anche il filtro della frase di pagamento restava cieco).
  const threshold = (i: number) => /\b(?:(?:minimal|minimum|minimo|minima|spesa minima|hingga|sampai dengan|up to|fino a)\b|min\.\s)[^\d\n]{0,30}$/i.test(before(i));
  // «Pagamento originale: 85,00 EUR» in fondo alla notifica di un rimborso parziale da 12 € è il richiamo all'acquisto
  // di prima, non l'importo di adesso; in cinese «原支付金额» (G90-4, 19 dic 2026: +85 € invece di +12).
  const reference = (i: number) => /(?:\b(?:original[ei]?|originari[oa]|iniziale|initial|awal|semula)\b[^\d\n]{0,24}|原(?:支付|交易|订单|付款|消费)?(?:金额|价)[^\d\n]{0,6})$/i.test(before(i));
  // «Subtotal Rp 50.000 Pajak Rp 5.000 Total Rp 55.000»: «total» dentro «Subtotal» vinceva sul totale vero (24 dic 2026).
  const partial = (i: number) => /\bsub-?total[ei]?\b[^\d\n]{0,8}$/i.test(before(i));
  const notAmount = (i: number) => isBalance(i) || threshold(i) || reference(i) || partial(i) || /\b(cashback|biaya(?: admin)?|admin(?: fee)?|fee|commission[ei]?)\s*:?\s*[^\d\s]{0,4}\s*$/i.test(before(i));
  // Fra più importi vale quello della frase che dice che il pagamento è avvenuto: saldi, limiti, tassi di cambio,
  // promozioni, voucher e minimi di spesa stanno in un'altra frase. Allungare le liste di parole cura il singolo caso,
  // non la causa (audit del 12 dic 2026). Si filtra solo se almeno un importo è in una frase di pagamento e almeno uno
  // no: altrimenti non c'è niente da scegliere e vale la regola di prima.
  if (candidates.length > 1) {
    const ends = [...text.matchAll(/[.!?](?=\s|$)|\n/g)].map((m) => m.index ?? 0);
    // Una frase si legge una volta sola, anche con migliaia di importi dentro.
    const told = new Map<number, boolean>();
    const inPayment = (c: (typeof candidates)[number]) => {
      const from = Math.max(-1, ...ends.filter((i) => i < c.start)) + 1;
      const to = Math.min(text.length, ...ends.filter((i) => i >= c.start));
      // La frase dell'evento può essere anche quella di un accredito: «Hai ricevuto un rimborso di 12,00 EUR» vale quanto
      // «Hai pagato», se no vinceva l'importo della frase che cita il pagamento di prima.
      const known = told.get(from);
      if (known !== undefined) return known;
      const sentence = text.slice(from, to);
      const says = PAYMENT_SENTENCE.test(sentence) || isIncome(sentence);
      told.set(from, says);
      return says;
    };
    const paying = candidates.filter(inPayment);
    if (paying.length && paying.length < candidates.length) candidates.splice(0, candidates.length, ...paying);
  }
  let best: { cur: string; parsed: { value: number; ambiguous: boolean }; index: number; start: number; end: number } | null = null;
  // Prezzo, sconto e totale: vale l'importo addebitato, in qualunque ordine (caso 242: −€120 invece di −€100).
  // L'importo dopo un «=» è il totale solo se prima c'è una moltiplicazione: «2 x Rp 25.000 = Rp 50.000» vale 50.000.
  // Il solo «=» non basta: «Saldo = Rp 1.250.000» e «Kurs: 1 USD = IDR 16.100» ne hanno uno e non sono l'importo
  // della spesa (audit dell'11 dic 2026, secondo giro: 75.000 Rp diventavano 1.250.000).
  const TOTAL = /(?:(?:totale|total|addebitat[oa]?|charged|importo pagato|amount paid|you paid|hai pagato|dibayar|消费金额|支付金额|付款金额|交易金额|实付金额|实付)|\d\s{0,3}[x×*]\s{0,3}[^\n=]{0,30}=)[^\d\n]{0,30}$/i;
  const totals = candidates.filter((c) => TOTAL.test(text.slice(Math.max(0, c.index - 45), c.index + (text.slice(c.index).match(/^[^\d]*/)?.[0].length ?? 0))) && !notAmount(c.index));
  if (totals.length && candidates.length > 1) candidates.splice(0, candidates.length, ...totals, ...candidates.filter((c) => !totals.includes(c)));
  // Una notifica che comincia con «Cashback <importo>» parla del cashback: l'acquisto citato dopo («dari pembayaran
  // Rp 50.000 di …») ha già avuto la sua notifica e non va registrato un'altra volta.
  const first = candidates[0];
  if (first && /^\s*cashback\b[^\d]{0,12}$/i.test(text.slice(0, first.start))) {
    const parsed = parseAmount(first.num.trim(), first.cur);
    if (parsed && parsed.value > 0) best = { cur: first.cur, parsed, index: first.index, start: first.start, end: first.end };
  }
  // Prima gli importi che non sono saldi o cashback; se c'è solo quello (es. "Cashback 2.50 USD credited") vale lui.
  for (const pass of best ? [] : [true, false]) {
    for (const c of candidates) {
      if (pass ? notAmount(c.index) : isBalance(c.index)) continue;
      const parsed = parseAmount(c.num.trim(), c.cur);
      if (parsed && parsed.value > 0) {
        best = { cur: c.cur, parsed, index: c.index, start: c.start, end: c.end };
        break;
      }
    }
    if (best) break;
  }
  // Solo se il testo non aveva importi con la valuta: uno scartato perché è un saldo non torna da qui.
  if (!best && defaultCurrency && !candidates.length) {
    const m = text.match(new RegExp(NUMBER));
    const parsed = m ? parseAmount(m[0], defaultCurrency) : null;
    if (parsed && parsed.value > 0) best = { cur: defaultCurrency, parsed, index: m!.index ?? 0, start: m!.index ?? 0, end: (m!.index ?? 0) + m![0].length };
  }
  if (!best) return null;
  if (candidates.length === 1 && SUMMARY.test(text) && !findMerchant(text)) return null;
  if (blocked || FUTURE_CHARGE.test(text)) {
    const ends = [...text.matchAll(/[.!?](?=\s|$)|\n/g)].map((m) => m.index ?? 0);
    const from = Math.max(-1, ...ends.filter((i) => i < best!.start)) + 1;
    const to = Math.min(text.length, ...ends.filter((i) => i >= best!.end));
    const shop = findMerchant(text)?.name;
    const sentence = text.slice(from, to).replace(shop && shop.trim().length >= 2 ? shop : '\u0000', ' ');
    if (FUTURE_CHARGE.test(sentence)) return null;
    if (blocked && (isNotPayment(sentence) || !(PAID.test(sentence) || /\b(?:purchase|acquisto)\b/i.test(sentence)))) return null;
  }
  const merchant = cleanMerchant(findMerchant(text)?.name) ?? cleanMerchant(text.match(MERCHANT_CJK)?.[1])
    // «Il tuo pagamento di 85,00 € è stato ricevuto»: ciò che resta della frase non è un negozio.
    ?? (MY_PAYMENT_IN.test(text) ? null : merchantFromLine(withoutFeeAsides(text, best.start, best.end).replace(COURTESY, (m) => ' '.repeat(m.length)), best.start, best.end));
  return {
    amount: best.parsed.value,
    currency: best.cur,
    merchant,
    // «+Rp 50.000 dari BUDI», «+€25.00 from John»: il «+» davanti all'importo scelto è un'entrata (U11).
    // Se l'unico importo è quello del cashback («Cashback Rp 5.000 dari transaksi di …») è un'entrata anche se il
    // testo cita l'acquisto.
    direction: /\+\s?$/.test(text.slice(0, best.start)) || /\bcashback\s*:?\s*[^\d\s]{0,4}\s*$/i.test(before(best.index)) ? 'income' : directionOf(text),
    confidence: merchant ? 'medium' : 'low',
    ambiguous: best.parsed.ambiguous,
    via: 'generica',
  };
}

/** Applica un lettore salvato: la regex usa gruppi con nome amount, currency, merchant. */
export function parseWithParser(p: ParserDef, text: string): ParsedPayment | null {
  let re: RegExp;
  try {
    const indices = p.pattern.startsWith(VISUAL) ? 'd' : '';
    re = new RegExp(indices ? looseVisual(p.pattern) : p.pattern, indices + (p.flags.includes('i') ? 'i' : ''));
  } catch {
    return null;
  }
  const m = text.match(re);
  if (!m?.groups?.amount) return null;
  if (p.pattern.startsWith(VISUAL)) {
    // Anche in caso di selezione invertita, un saldo esplicito non diventa una spesa.
    const start = m.indices?.groups?.amount?.[0];
    if (start == null || BALANCE_PREFIX.test(text.slice(Math.max(0, start - 40), start))) return null;
    // Evita che un secondo addebito finisca dentro il nome variabile del negozio.
    if (m.groups.merchant && paymentSpans(m.groups.merchant).length) return null;
  }
  const currency = (m.groups.currency && currencyFromToken(m.groups.currency)) || p.default_currency;
  if (!currency) return null;
  const parsed = parseAmount(m.groups.amount, currency);
  if (!parsed || parsed.value <= 0) return null;
  return {
    amount: parsed.value,
    currency,
    merchant: cleanMerchant(m.groups.merchant),
    direction: p.direction,
    confidence: 'high',
    ambiguous: parsed.ambiguous,
    via: `lettore: ${p.name}`,
    bank: p.name.trim() || undefined,
  };
}

/** Usa la lettura fatta sul telefono (Apple Intelligence) solo se supera i controlli. */
export function parseFromHint(text: string, hint: AiHint): ParsedPayment | null {
  const currency = hint.currency ? currencyFromToken(String(hint.currency)) : null;
  if (!currency || hint.amount == null) return null;
  const parsed = parseAmount(String(hint.amount), currency);
  if (!parsed || parsed.value <= 0) return null;
  if (!amountAppearsInText(text, parsed.value, currency)) return null;
  return {
    amount: parsed.value,
    currency,
    merchant: cleanMerchant(hint.merchant),
    direction: directionOf(text),
    confidence: 'medium',
    ambiguous: parsed.ambiguous,
    via: 'lettura sul telefono',
  };
}

export function appMatches(parserApp: string, app: string | null | undefined): boolean {
  if (!app) return false;
  const a = parserApp.toLowerCase();
  const b = app.toLowerCase();
  return a === b || b.includes(a) || a.includes(b);
}

export function parseNotification(
  input: { app?: string | null; title?: string | null; text: string; hint?: AiHint | null },
  parsers: ParserDef[],
): ParsedPayment | null {
  // Un numero lunghissimo preso per importo (un codice dopo «Rp») non diventa un movimento: come per le spese scritte
  // a mano, oltre il massimo i totali del conto si rovinano.
  const r = readNotification(input, parsers);
  return r && r.amount <= MAX_AMOUNT ? r : null;
}

function readNotification(
  input: { app?: string | null; title?: string | null; text: string; hint?: AiHint | null },
  parsers: ParserDef[],
): ParsedPayment | null {
  const full = [input.title, input.text].filter(Boolean).join('\n');
  // Lettore guidato: solo la fonte esatta. Un formato nuovo resta fra gli avvisi non riconosciuti.
  const same = (value?: string | null) => value?.trim().toLowerCase();
  const guided = parsers.filter(p => p.pattern.startsWith(VISUAL) && same(p.app) === same(input.app || input.title));
  if (guided.length) {
    // Un avviso in fondo («Jika transaksi gagal, dana akan dikembalikan») non rende rifiutato un pagamento: come sotto,
    // decide la lettura generica, che guarda la frase dell'importo. Prima il modello non leggeva più quella fonte (24 dic).
    if ((isNotPayment(full) && !parseGeneric(full)) || /\b(?:autorizzare|autorizzi|confermi|approvare|approve|authorize)\b/i.test(full)) return null;
    for (const p of guided) {
      const parsed = parseWithParser(p, input.text.trim());
      if (parsed && !parsed.ambiguous) return parsed;
    }
    return null;
  }
  parsers = parsers.filter(p => !p.pattern.startsWith(VISUAL));
  // Un pagamento rifiutato non diventa spesa nemmeno con un lettore salvato o la lettura del telefono (casi 110, 217):
  // decide solo la lettura generica, che guarda la frase dell'importo.
  if (isNotPayment(full)) return parseGeneric(full);
  // Su iPhone l'app non arriva: la si riconosce dal titolo. Se resta sconosciuta si provano tutti i lettori.
  const matching = parsers.filter((p) => appMatches(p.app, input.app) || appMatches(p.app, input.title));
  const candidates = matching.length || input.app ? matching : parsers;
  for (const p of candidates) {
    const r = parseWithParser(p, full);
    if (r) return r;
  }
  const generic = parseGeneric(full);
  if (generic && generic.merchant && generic.confidence !== 'low') return generic;
  const fromHint = input.hint ? parseFromHint(full, input.hint) : null;
  // La lettura del telefono senza negozio prende quello trovato nel testo.
  if (fromHint) return { ...fromHint, merchant: fromHint.merchant ?? generic?.merchant ?? null };
  return generic;
}

/**
 * WeChat e Alipay mettono il loro nome prima del negozio vero: "WEIXIN*COFFEEAROUND", "Alipay*UNIQLO".
 * Il negozio è quello dopo l'asterisco. Solo per questi due (scelta del proprietario: gli altri restano come prima).
 */
const WALLET_PREFIX = /^(weixin|wechat\s*pay|wechat|wxpay|tenpay|alipay|zfb)\s*\*\s*(.+)$/i;
const WALLET_NAME: Record<string, string> = { weixin: 'WeChat', wechat: 'WeChat', wechatpay: 'WeChat', wxpay: 'WeChat', tenpay: 'WeChat', alipay: 'Alipay', zfb: 'Alipay' };
/** Pagamento a un codice QR personale ("QRCode3262", "QR Code-DAo3x3"): il nome non c'è, il codice è del venditore. */
const QR_CODE = /^(?:qr\s*-?\s*code|qrcode|qr)[\s:_-]*([a-z0-9]{3,})?$/i;

// `isQrMerchant` sta in shared/merchants.ts: la usa anche la copia sul telefono, che non deve portarsi dietro tutta
// la lettura delle notifiche nel JavaScript dell'avvio (19 dic 2026). Chi la importava da qui la trova ancora.
export { isQrMerchant } from './merchants';

/** Nome pulito: "Grab* A-A359GUFW36UCAV" diventa "Grab", "GOJEK RECURRING NON3DS" diventa "Gojek". */
export function cleanMerchantName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let src = raw.trim();
  const w = src.match(WALLET_PREFIX);
  if (w) {
    // Nome tagliato dalla banca a 20-22 caratteri: "COFFEEAROUND (H" → "COFFEEAROUND".
    const rest = w[2].replace(/\s*\([^)]*$/, '').trim();
    const qr = rest.match(QR_CODE);
    const wallet = WALLET_NAME[w[1].toLowerCase().replace(/\s+/g, '')];
    if (qr && wallet) return `${wallet} QR${qr[1] ? ` ${qr[1]}` : ''}`;
    if (rest) src = rest;
  }
  let s = src.replace(/\*.*$/, '').replace(/\b(recurring|non3ds|3ds|pos|purchase|payment|pembayaran)\b/gi, '');
  s = s.replace(/\b[A-Z0-9]*\d[A-Z0-9-]{4,}\b/g, '').replace(/[-_]+$/, '').replace(/\s+/g, ' ').trim();
  if (!s) return raw.trim();
  // Iniziali maiuscole anche con gli accenti («Caffè», non «CaffÈ»: \b conosce solo a-z) e con l'apostrofo («L'Angolo»,
  // ma «McDonald's»: una lettera sola in fondo resta minuscola).
  if (s === s.toUpperCase() && s.length > 3) {
    s = s.toLowerCase().replace(/(^|[^\p{L}\p{M}\p{N}_])(\p{L})(?=([\p{L}\p{M}\p{N}])?)/gu, (_, before: string, c: string, more?: string) =>
      before + (more || !/['’]/.test(before) ? c.toUpperCase() : c));
  }
  return s;
}

// ---- Lettore creato da una notifica vera (Cattura automatica › Ultime notifiche › Crea lettore) ----

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Testo fisso del modello: caratteri speciali protetti, numeri e spazi resi generici. */
const literal = (s: string) => escapeRe(s).replace(/\d+/g, '\\d+').replace(/\s+/g, '\\s+');

export type PaymentSpan = { start: number; end: number; parts: Array<[number, number, 'amount' | 'currency']> };
export function paymentSpans(text: string): PaymentSpan[] {
  const re = (src: RegExp) => new RegExp(src.source, 'gd');
  const hits: PaymentSpan[] = [];
  for (const m of text.matchAll(re(PREFIX_RE))) {
    const [c, n] = [m.indices![1]!, m.indices![2]!];
    if (currencyFromToken(m[1]) && parseAmount(m[2].trim(), currencyFromToken(m[1])!)?.value) hits.push({ start: c[0], end: n[1], parts: [[c[0], c[1], 'currency'], [n[0], n[1], 'amount']] });
  }
  for (const m of text.matchAll(re(SUFFIX_RE))) {
    const [n, c] = [m.indices![1]!, m.indices![2]!];
    if (currencyFromToken(m[2]) && parseAmount(m[1].trim(), currencyFromToken(m[2])!)?.value) hits.push({ start: n[0], end: c[1], parts: [[n[0], n[1], 'amount'], [c[0], c[1], 'currency']] });
  }
  hits.sort((a, b) => a.start - b.start);
  // «10:33 Rp 50.000», «Carta 1234 EUR 20,00»: vale l'importo dopo la valuta, come nella lettura generica. Prima si
  // proponeva «33 Rp» e quello giusto non si poteva scegliere (audit del 22 dic 2026).
  const out: PaymentSpan[] = [];
  for (const h of hits) {
    const last = out[out.length - 1];
    if (!last || h.start >= last.end) { out.push(h); continue; }
    const num = (x: PaymentSpan) => { const [a, b] = x.parts.find((y) => y[2] === 'amount')!; return text.slice(a, b); };
    if (last.parts[0][2] === 'amount' && h.parts[0][2] === 'currency' && numberIsOther(text, last.start, num(last), num(h))) out[out.length - 1] = h;
  }
  return out;
}

/** «Terima kasih» in fondo e «New balance» non sono il nome di un negozio. */
const COURTESY = /[.!]\s+(?:terima kasih|thank you|thanks|grazie)\b[^.\n]*|\bnew(?=\sbalance\b)/gi;
/** Parole di una commissione, e quelle con cui se ne parla senza che sia questa la spesa. */
const FEE_WORDS = /\b(?:(?:foreign|transaction|transfer|service|bank|admin|processing|conversion) )*(?:fees?|charges?)\b|\b(?:commission[ei]?|biaya|admin|pajak|ppn|iva|vat|tax(?:es)?)\b/i;
/** Premi, punti e buoni di altri negozi: «Dapat voucher Grab», «Earn 20 points at Starbucks». */
const REWARD = /\b(?:voucher|earn(?:ed)?|points?|poin|dapat(?:kan)?|cashback|promo|guadagn\w+|punti|diskon|discount|sconto|ongkir)\b/i;
/** Pagato con la carta a uno sportello o a un terminale della banca: non è un prelievo. */
const VIA_ATM = /\b(?:atm\s?\/\s?edc|edc\s?\/\s?atm|(?:melalui|via|lewat|through)\s(?:mesin\s)?atm)\b/gi;
const WITHDRAWAL = /\b(?:tarik|penarikan|withdraw\w*|preliev\w*|prelevament\w*|cash)\b/i;
/** Parole che nel testo sono la banca che scrive o il saldo, non il negozio: «bunq» valeva una commissione, «New balance: $40» le scarpe. */
const BANK_TALK = /\bnew balance(?=\s*(?::|is\b|of\b|(?:usd|eur|gbp|sgd|aud|rp|idr)\b|[$€£]|\d))|\bn26(?=:?\s+you\b)|\b(?:bunq|starling|fineco(?:bank)?|samsung\s(?:pay|wallet))\b|\b(?:sumber dana|source of funds)\b[^\n.;]*|\b(?:dari|from)\s(?:(?:rekening|your|my)\s)?(?:tabungan|savings?)\b/gi;
/** Frasi di contorno quando il negozio è già detto: rate offerte, risparmi, mance, assicurazione, prelievi («Ubah jadi cicilan 0%»). */
const OFFER = /\b(?:savings?|tabungan|cicil\w*|paga (?:in \d+ rate|a rate)|instal\w*|insurance|asuransi|tips?|atm|tarik tunai|setor tunai|withdraw)\b/i;
const FEE_ASIDE = /\b(?:no|zero|free|may|might|could|inclu\w*|senza|nessun\w*|eventual\w*|potrebbe\w*|possono|tanpa|termasuk|gratis|bebas)\b|(?:^|\s)0(?:[.,]0+)?(?=\s|[.%]|$)/i;
/**
 * Il testo senza le commissioni di cui si parla di passaggio, coperte di spazi così le posizioni restano: «Hai inviato
 * 998,70 USD. Commissione 4,10 USD», «Purchase of $998.70. Transaction fees may apply.», «… presso TRATTORIA, service
 * charge incluso». Il nome diventava «Commissione» e la spesa intera finiva in Commissioni bancarie (27 dic 2026).
 * `start`-`end`: l'importo della spesa. Una commissione che è la spesa resta: «Biaya admin Rp 15.000», «$3.50 ATM fee».
 */
function withoutFeeAsides(text: string, start: number, end: number): string {
  if (!FEE_WORDS.test(text)) return text;
  let out = text;
  const blank = (from: number, to: number) => { out = out.slice(0, from) + out.slice(from, to).replace(/[^\n]/g, ' ') + out.slice(to); };
  /** Copre la commissione con il suo importo dentro `from`-`to`, o fino in fondo se è solo nominata. */
  const cover = (from: number, to: number) => {
    const part = text.slice(from, to);
    const word = part.search(FEE_WORDS);
    if (word < 0) return;
    const own = paymentSpans(part.slice(word))[0];
    // «termasuk pajak Rp 5.000»: anche la parola che la introduce.
    const at = word - (part.slice(Math.max(0, word - 14), word).match(/\b(?:termasuk|incl\w*\.?|di cui|plus|più|ditambah)\s$/i)?.[0].length ?? 0);
    if (own) blank(from + at, from + word + own.end);
    else if (FEE_ASIDE.test(part)) blank(from + at, to);
  };
  let from = 0;
  for (const stop of [...text.matchAll(/[.!?](?=\s|$)|[\n;]/g)].map((m) => m.index ?? 0).concat(text.length)) {
    if (start >= from && start < stop) { cover(from, start); cover(end, Math.max(end, stop)); }
    else if (stop > from) cover(from, stop);
    from = stop + 1;
  }
  return out;
}
/**
 * Il testo da cui cercare la categoria di una spesa di `amount`, quando il nome del negozio non la dice: commissioni,
 * tasse e premi nominati di passaggio non decidono, e un pagamento «melalui ATM/EDC» non è un prelievo (diventava uno
 * spostamento verso i contanti e spariva dalle spese).
 */
export function categoryText(text: string, amount: number): string {
  const cover = (m: string) => ' '.repeat(m.length);
  const said = text.replace(BANK_TALK, cover);
  const plain = WITHDRAWAL.test(said) ? said : said.replace(VIA_ATM, cover);
  if (![FEE_WORDS, REWARD, OFFER].some((words) => words.test(plain))) return plain;
  const own = paymentSpans(plain).find((s) => {
    const part = (kind: 'amount' | 'currency') => { const p = s.parts.find((x) => x[2] === kind)!; return plain.slice(p[0], p[1]).trim(); };
    return parseAmount(part('amount'), currencyFromToken(part('currency'))!)?.value === amount;
  });
  if (!own) return plain;
  let at = 0;
  const clauses = withoutFeeAsides(plain, own.start, own.end).split(/([.!?](?=\s|$)|[\n;])/).map((text) => {
    const start = at;
    at += text.length;
    return { text, mine: own.start >= start && own.start < at };
  });
  const mine = clauses.find((c) => c.mine)!.text;
  const named = !WITHDRAWAL.test(mine) && findMerchant(mine) !== null;
  return clauses.map((c) => (!c.mine && (REWARD.test(c.text) || (named && OFFER.test(c.text))) ? ' ' : c.text)).join('');
}

// Il prefisso distingue i modelli guidati anche dopo esportazione, senza cambiare i lettori manuali.
export const VISUAL = '^(?<visual>)';
export function visualPattern(text: string, amount: PaymentSpan, balance: PaymentSpan | null, shop: [number, number] | null): string {
  const fields: Array<[number, number, string]> = [];
  for (const hit of [amount, balance]) {
    if (!hit) continue;
    for (const [a, b, key] of hit.parts) {
      const body = key === 'amount' ? NUMBER : escapeRe(text.slice(a, b));
      fields.push([a, b, hit === amount ? `(?<${key}>${body})` : `(?:${body})`]);
    }
  }
  if (shop) fields.push([shop[0], shop[1], '(?<merchant>[^\\r\\n]{1,120}?)']);
  let pos = 0,
    pattern = VISUAL;
  for (const [a, b, re] of fields.sort((x, y) => x[0] - y[0])) {
    if (a < pos || b <= a || b > text.length) return '';
    pattern += escapeRe(text.slice(pos, a)) + re;
    pos = b;
  }
  return pattern + escapeRe(text.slice(pos)) + '$';
}

// Ciò che cambia da un avviso all'altro anche se non è l'importo scelto: date, ore e codici lunghi (riferimenti, numeri
// d'ordine). Le cifre corte restano fisse («Carta *1234» distingue due carte), e così il numero dopo «conto» o «carta».
// Niente «lookbehind»: gli iPhone con iOS prima del 16.4 non aprirebbero l'app.
const VARIES = new RegExp(`(^|[^\\p{L}\\d])(?:${[
  String.raw`(?:conto|carta|card|account|acct|rekening|rek|kartu|iban)[\s.:*x-]{1,4}[\d*x-]{3,}`,
  String.raw`(\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}|\d{1,2}[/-]\d{1,2})`,
  String.raw`(\d{1,2}[:.]\d{2}(?::\d{2})?)`,
  String.raw`(\d{1,2}°?\s${MONTH}(?:\s\d{4})?|${MONTH}\s\d{1,2}(?:,?\s\d{4})?)`,
  String.raw`((?=[A-Z-]{0,20}\d)[A-Z\d][A-Z\d-]{5,})`,
].join('|')})(?![\\p{L}\\d])`, 'giu');
const VARY = [String.raw`\d{1,4}[/.-]\d{1,2}(?:[/.-]\d{1,4})?`, String.raw`\d{1,2}[:.]\d{2}(?::\d{2})?`,
  String.raw`(?:\d{1,2}°?\s[A-Za-z]{3,10}|[A-Za-z]{3,10}\s\d{1,2})(?:,?\s\d{4})?`, String.raw`[A-Za-z\d][A-Za-z\d-]{5,}`];
/** Testo fisso del modello guidato, con le parti che cambiano rese generiche. */
function looseText(text: string): string {
  let out = '', pos = 0;
  for (const m of text.matchAll(VARIES)) {
    const kind = m.slice(2).findIndex((x) => x != null);
    if (kind < 0) continue;
    out += escapeRe(text.slice(pos, m.index! + m[1].length)) + VARY[kind];
    pos = m.index! + m[0].length;
  }
  return out + escapeRe(text.slice(pos));
}
/**
 * Il modello guidato tiene fisso tutto il testo dell'esempio. Date, ore, riferimenti e gli importi non scelti (il saldo
 * lasciato lì) cambiano a ogni avviso: con le cifre dell'esempio il modello leggeva solo quella notifica, e dato che una
 * fonte guidata non passa dalla lettura generica nessuna spesa dopo si registrava più (audit del 22 dic 2026). Si allarga
 * alla lettura, così valgono anche i modelli già salvati.
 */
function looseVisual(pattern: string): string {
  let out = VISUAL, text = '', depth = 0, group = '';
  const flush = () => {
    let pos = 0;
    for (const hit of paymentSpans(text)) {
      const [from, to] = hit.parts.find((x) => x[2] === 'amount')!;
      out += looseText(text.slice(pos, from)) + NUMBER;
      pos = to;
    }
    out += looseText(text.slice(pos));
    text = '';
  };
  const body = pattern.slice(VISUAL.length).replace(/\$$/, '');
  for (let i = 0; i < body.length; i++) {
    const ch = body[i] === '\\' ? body.slice(i, ++i + 1) : body[i];
    if (!depth && ch === '(') flush();
    if (ch === '(') depth++;
    if (!depth) text += ch.length > 1 ? ch[1] : ch;
    else group += ch;
    if (ch === ')' && !--depth) { out += group; group = ''; }
  }
  flush();
  return out + '$';
}

/** Subito dopo il nome del negozio: una data o un'ora. */
const WHEN_NEXT = new RegExp(`^\\s+(?:\\d{1,4}[/.:-]\\d{1,2}(?!\\d)|\\d{1,2}[ -]${MONTH})`, 'i');

/**
 * Propone il modello di un lettore per una notifica: importo, valuta e negozio come gruppi, il resto come
 * testo fisso vicino. Restituisce null se il modello proposto non rilegge la notifica stessa.
 */
export function suggestPattern(text: string): string | null {
  type Hit = PaymentSpan;
  const hits = paymentSpans(text);
  const hit = hits[0];
  if (!hit) return null;
  const expected = parseGeneric(text);

  // Negozio: dopo "a / at / presso…", altrimenti ciò che segue l'importo fino al prossimo separatore.
  let shop: [number, number] | null = null;
  const mm = findMerchant(text);
  if (mm && mm.name.trim().length >= 2) shop = [mm.start, mm.start + mm.name.trimEnd().length];
  // Il negozio che la lettura generica trova in un altro modo (la prima riga di Google Wallet): senza, si proponeva ciò
  // che segue l'importo e ogni spesa si chiamava «con Visa ••1234» (24 dic 2026).
  const known = expected?.merchant ? text.indexOf(expected.merchant) : -1;
  if (!shop && known >= 0) shop = [known, known + expected!.merchant!.length];
  if (!shop) {
    const rest = text.slice(hit.end);
    const skip = rest.match(/^[^\p{L}\d\n]*/u)![0].length;
    const seg = rest.slice(skip).match(/^[^|\n;]+/)?.[0]?.trimEnd() ?? '';
    if (/\p{L}/u.test(seg) && !/^\p{Lu}{3}\b/u.test(seg.trim())) shop = [hit.end + skip, hit.end + skip + seg.length];
  }

  const block = (h: Hit) => {
    let out = '';
    let pos = h.start;
    for (const [s, e, kind] of h.parts) {
      out += text.slice(pos, s) ? '\\s?' : '';
      const tok = text.slice(s, e);
      out += kind === 'amount' ? '(?<amount>\\d[\\d.,\\s]*\\d|\\d)' : /^[A-Z]{3}$/.test(tok) ? '(?<currency>[A-Z]{3})' : `(?<currency>${escapeRe(tok)})`;
      pos = e;
    }
    return out;
  };
  const lineStart = text.lastIndexOf('\n', Math.min(hit.start, shop?.[0] ?? hit.start) - 1) + 1;
  const before = text.slice(Math.max(lineStart, Math.min(hit.start, shop?.[0] ?? hit.start) - 25), Math.min(hit.start, shop?.[0] ?? hit.start));
  const ctx = before.replace(/^\S*\s/, '').trimStart();
  const build = (withShop: boolean) => {
    let p = ctx ? literal(ctx) : '';
    if (!withShop || !shop) return p + block(hit);
    const [first, second] = hit.start < shop[0] ? ['amount', 'shop'] : ['shop', 'amount'];
    const between = first === 'amount' ? text.slice(hit.end, shop[0]) : text.slice(shop[1], hit.start);
    const gap = /^[^\p{L}\d]*$/u.test(between) ? '\\W+' : literal(between);
    p += first === 'amount' ? block(hit) + gap + '(?<merchant>.+?)' : '(?<merchant>.+?)' + gap + block(hit);
    if (second === 'shop') {
      const after = text.slice(shop[1]).split('\n')[0];
      const next = after.match(/^[^\d]{1,20}/)?.[0].replace(/\s+\S*$/, (x) => (after.length > 20 ? '' : x)) ?? '';
      // Dopo il nome c'è una data o un'ora («di TOKO BUKU 09/12/26 14:32»): il nome finisce lì. Prima entravano nel nome, e
      // ogni spesa dello stesso negozio ne aveva uno diverso (24 dic 2026).
      p += next.trim() ? literal(next.trimEnd()) : WHEN_NEXT.test(after) ? `(?=${WHEN_NEXT.source.slice(1)}|\\n|$)` : '(?=\\n|$)';
    }
    return p;
  };
  for (const withShop of [true, false]) {
    const pattern = build(withShop);
    const r = parseWithParser({ id: 'prova', name: 'prova', app: '', pattern, flags: 'i', direction: 'expense', default_currency: null }, text);
    if (r && expected && r.amount === expected.amount && r.currency === expected.currency && (!withShop || (known >= 0 ? r.merchant?.startsWith(expected.merchant!) : r.merchant))) return pattern;
  }
  return null;
}
