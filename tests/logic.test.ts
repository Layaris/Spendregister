import { categoryFromKeywords, KEYWORD_COUNT } from '../shared/keywords';
import { describe, expect, it } from 'vitest';
import { amountAppearsInText, formatMoney, formatMovementAmount, missingExchangeRate, parseAmount, roundMilli, toMilli } from '../shared/money';
import { categoryText, cleanMerchantName, parseFromHint, parseGeneric, parseNotification, parseWithParser, suggestPattern } from '../shared/notification';
import { evaluateRules, type Rule, type RuleInput } from '../shared/rules';
import { foldSearch, foldsLikeSql } from '../shared/text';
import { isLikelyDuplicate } from '../shared/dedupe';
import { restorePlan, rowKey, sameValue } from '../shared/restore';

describe('importo del movimento', () => {
  const spend = { currency: 'IDR', amount: -425000000, amount_eur: 0, fx_rate: null };
  it('mantiene segno e valuta originale quando il cambio manca', () => {
    expect(missingExchangeRate(spend)).toBe(true);
    expect(formatMovementAmount(spend, 'EUR', 1)).toBe('−425.000\u00a0Rp');
  });
  it('con un cambio noto conserva lo zero che deriva da un arrotondamento reale', () => {
    const tiny = { ...spend, amount: -1000, fx_rate: 0.000055 };
    expect(missingExchangeRate(tiny)).toBe(false);
    expect(formatMovementAmount(tiny, 'EUR', 1)).toBe('0,00\u00a0€');
  });
  it('nella valuta originale usa il valore registrato anche dopo una variazione del cambio', () => {
    expect(formatMovementAmount({ ...spend, amount_eur: -24000, fx_rate: 0.000056 }, 'IDR', 18000)).toBe('−425.000\u00a0Rp');
  });
});

describe('parseAmount', () => {
  it('legge le rupie con il punto delle migliaia', () => {
    expect(parseAmount('55.600', 'IDR')).toEqual({ value: 55600, ambiguous: false });
    expect(parseAmount('1.250.000', 'IDR')).toEqual({ value: 1250000, ambiguous: false });
    expect(parseAmount('55,600', 'IDR')).toEqual({ value: 55600, ambiguous: false });
  });
  it('legge i decimali in formato italiano e inglese', () => {
    expect(parseAmount('1.234,56', 'EUR')?.value).toBe(1234.56);
    expect(parseAmount('1,234.56', 'USD')?.value).toBe(1234.56);
    expect(parseAmount('2,94', 'EUR')?.value).toBe(2.94);
    expect(parseAmount('12 345,50', 'EUR')?.value).toBe(12345.5);
  });
  it('segnala il separatore ambiguo sulle valute con decimali', () => {
    expect(parseAmount('1.234', 'EUR')).toEqual({ value: 1234, ambiguous: true });
    expect(parseAmount('1.234', 'KWD')).toEqual({ value: 1.234, ambiguous: false });
  });
  it('capisce le abbreviazioni', () => {
    expect(parseAmount('45k', 'IDR')?.value).toBe(45000);
    expect(parseAmount('1,2jt', 'IDR')?.value).toBe(1200000);
  });
  it('rifiuta ciò che non è un numero', () => {
    expect(parseAmount('abc')).toBeNull();
    expect(parseAmount('1.23.4')).toBeNull();
  });
});

describe('formato e arrotondamento', () => {
  it('formatta euro e rupie', () => {
    expect(formatMoney(-2940, 'EUR')).toBe('−2,94\u00a0€');
    expect(formatMoney(55600000, 'IDR')).toBe('55.600\u00a0Rp');
    expect(formatMoney(4500000, 'USD')).toBe('4.500,00\u00a0$'); // migliaia separate anche sotto 10.000
    expect(formatMoney(687069150, 'USD', { sign: true })).toBe('+687.069,15\u00a0$');
    expect(formatMoney(1000, 'XYZ')).toBe('1,00\u00a0XYZ');
  });
  it('arrotonda ai decimali della valuta', () => {
    expect(roundMilli(2946, 'EUR')).toBe(2950);
    expect(roundMilli(toMilli(55600.4), 'IDR')).toBe(55600000);
  });
  it('verifica che l’importo compaia nel testo', () => {
    expect(amountAppearsInText('Hai pagato Rp55.600 a Grab', 55600, 'IDR')).toBe(true);
    expect(amountAppearsInText('Hai pagato Rp55.600 a Grab', 56600, 'IDR')).toBe(false);
  });
});

describe('lettura notifiche', () => {
  it('legge una notifica italiana con prefisso Rp', () => {
    const r = parseGeneric('Hai pagato Rp55.600 a Grab* A-A359GUFW36UCAV');
    expect(r).toMatchObject({ amount: 55600, currency: 'IDR', merchant: 'Grab* A-A359GUFW36UCAV', direction: 'expense' });
  });
  it('legge una notifica inglese con codice valuta dopo il numero', () => {
    const r = parseGeneric('You spent 112,000 IDR at GOJEK RECURRING NON3DS');
    expect(r).toMatchObject({ amount: 112000, currency: 'IDR', merchant: 'GOJEK RECURRING NON3DS' });
  });
  it('legge una notifica indonesiana', () => {
    const r = parseGeneric('Transaksi berhasil Rp 480.300 di TOKOPEDIA pada 15/11');
    expect(r).toMatchObject({ amount: 480300, currency: 'IDR', merchant: 'TOKOPEDIA' });
  });
  it('riconosce le entrate', () => {
    expect(parseGeneric('Hai ricevuto 250,00 € da Mario')?.direction).toBe('income');
  });
  it('ignora i codici OTP', () => {
    expect(parseGeneric('Il tuo codice di verifica è 123456')).toBeNull();
    expect(parseGeneric('Masukkan 482913 untuk pembayaran Rp 50.000 di ZORBAX. Jangan bagikan OTP ini')).toBeNull();
  });
  it('usa un lettore salvato quando l’app corrisponde', () => {
    const parser = {
      id: 'p1', name: 'Jago', app: 'com.jago.digitalBanking', flags: 'i', direction: 'expense' as const, default_currency: 'IDR',
      pattern: 'Pembayaran (?<amount>[\\d.]+) ke (?<merchant>.+?) berhasil',
    };
    expect(parseWithParser(parser, 'Pembayaran 25.000 ke KOPI KENANGAN berhasil')).toMatchObject({ amount: 25000, currency: 'IDR', merchant: 'KOPI KENANGAN', confidence: 'high' });
    const r = parseNotification({ app: 'com.jago.digitalBanking', text: 'Pembayaran 25.000 ke KOPI KENANGAN berhasil' }, [parser]);
    expect(r?.via).toBe('lettore: Jago');
  });
  it('accetta la lettura del telefono solo se l’importo è nel testo', () => {
    const text = 'Pagamento effettuato: 187.500 presso Pepito Market';
    expect(parseFromHint(text, { amount: '187.500', currency: 'IDR', merchant: 'Pepito Market' })).toMatchObject({ amount: 187500 });
    expect(parseFromHint(text, { amount: '190.000', currency: 'IDR', merchant: 'Pepito Market' })).toBeNull();
  });
  it('pulisce il nome del merchant', () => {
    expect(cleanMerchantName('Grab* A-A359GUFW36UCAV')).toBe('Grab');
    expect(cleanMerchantName('GOJEK RECURRING NON3DS')).toBe('Gojek');
    expect(cleanMerchantName('KIMBERLY SPA BATU BOLONG')).toBe('Kimberly Spa Batu Bolong');
    // Accenti e apostrofi: «CaffÈ L'OrÉAl» e «Mcdonald'S» (24 dic 2026).
    expect(cleanMerchantName("CAFFÈ L'ORÉAL MCDONALD'S")).toBe("Caffè L'Oréal Mcdonald's");
  });
  it('WeChat e Alipay: il negozio è dopo l\'asterisco, i QR personali tengono il codice del venditore', () => {
    expect(cleanMerchantName('WEIXIN*COFFEEAROUND (H')).toBe('Coffeearound');
    expect(cleanMerchantName('Alipay*UNIQLO')).toBe('Uniqlo');
    expect(cleanMerchantName('WEIXIN*Yangcheng Tong')).toBe('Yangcheng Tong');
    expect(cleanMerchantName('WEIXIN*Xikepu Fort (')).toBe('Xikepu Fort');
    expect(cleanMerchantName('Alipay*QRCode3262')).toBe('Alipay QR 3262');
    expect(cleanMerchantName('WEIXIN*QR Code-DAo3x3')).toBe('WeChat QR DAo3x3');
    expect(cleanMerchantName('WEIXIN*QRcode-Bw0EBK')).toBe('WeChat QR Bw0EBK');
    // Gli altri nomi con l'asterisco restano come prima.
    expect(cleanMerchantName('PAYPAL *NETFLIX')).toBe('Paypal');
    expect(cleanMerchantName('Grab* A-A359GUFW36UCAV')).toBe('Grab');
  });
});

const baseInput: RuleInput = {
  merchant: 'Grab', merchant_raw: 'Grab* A-A359GUFW36UCAV', text: null, app: 'com.revolut.revolut',
  currency: 'IDR', account_id: null, amount_eur: -2.94, occurred_at: '2026-11-15T14:32:00+08:00', source: 'capture',
};
const grabRule: Rule = {
  id: 'r1', name: 'Grab', enabled: true, priority: 10,
  definition: {
    conditions: [{ field: 'merchant', op: 'contains', value: 'grab' }],
    actions: { nature: 'need', labels: ['Grab'] },
    bands: [
      { max: 2, actions: { category_id: 'taxi' } },
      { min: 2, max: 6, actions: { ask: ['ristorante', 'taxi'] } },
      { min: 6, actions: { category_id: 'ristorante' } },
    ],
  },
};

describe('regole', () => {
  it('la ricerca converte solo le maiuscole previste dal filtro SQL anche nei nomi misti', () => {
    expect(foldsLikeSql('CAFFÈ BALI 10%')).toBe(true);
    expect(foldSearch('CAFFÈ BALI 10%')).toBe('caffè bali 10%');
    const mixed = 'PHỞ CAFFÈ İ 广州';
    expect(foldsLikeSql(mixed)).toBe(false);
    expect(foldSearch(mixed)).toBe('phỞ caffè İ 广州');
  });
  it('applica le fasce di importo della regola Grab', () => {
    expect(evaluateRules([grabRule], { ...baseInput, amount_eur: -1.5 }).category_id).toBe('taxi');
    expect(evaluateRules([grabRule], { ...baseInput, amount_eur: -2.94 }).ask).toEqual(['ristorante', 'taxi']);
    expect(evaluateRules([grabRule], { ...baseInput, amount_eur: -8 }).category_id).toBe('ristorante');
  });
  it('somma le etichette e lascia vincere la prima categoria', () => {
    const other: Rule = { id: 'r2', name: 'Tutto', enabled: true, priority: 50, definition: { conditions: [], actions: { category_id: 'altro', labels: ['Bali'] } } };
    const r = evaluateRules([other, grabRule], { ...baseInput, amount_eur: -8 });
    expect(r.category_id).toBe('ristorante');
    expect(r.labels).toEqual(['Grab', 'Bali']);
    expect(r.nature).toBe('need');
  });
  it('legge l’ora nel fuso del telefono', () => {
    const night: Rule = { id: 'r3', name: 'Notte', enabled: true, priority: 1, definition: { conditions: [{ field: 'hour', op: 'gte', value: 14 }], actions: { labels: ['Pomeriggio'] } } };
    expect(evaluateRules([night], baseInput).labels).toEqual(['Pomeriggio']);
  });
});

describe('doppioni', () => {
  it('riconosce la stessa spesa arrivata da due telefoni', () => {
    const a = { amount: -112000000, currency: 'IDR', merchant_raw: 'GOJEK RECURRING NON3DS', occurred_at: '2026-11-15T11:05:00+08:00' };
    const b = { ...a, occurred_at: '2026-11-15T11:05:04+08:00' };
    expect(isLikelyDuplicate(a, b)).toBe(true);
    expect(isLikelyDuplicate(a, { ...b, amount: -113000000 })).toBe(false);
    expect(isLikelyDuplicate(a, { ...b, occurred_at: '2026-11-15T11:25:00+08:00' })).toBe(false);
  });
});

import { isInstant, normalizePostedAt, zonedIso } from '../shared/time';

describe('lettori senza app (iPhone)', () => {
  const parser = { id: 'p', name: 'Jago', app: 'com.jago.digitalBanking', flags: 'i', direction: 'expense' as const, default_currency: 'IDR', pattern: 'Pembayaran (?<amount>[\\d.]+) ke (?<merchant>.+?) berhasil' };
  it('riconosce l’app dal titolo', () => {
    expect(parseNotification({ title: 'Jago', text: 'Pembayaran 25.000 ke KOPI berhasil' }, [parser])?.via).toBe('lettore: Jago');
  });
  it('senza app né titolo prova tutti i lettori', () => {
    expect(parseNotification({ text: 'Pembayaran 25.000 ke KOPI berhasil' }, [parser])?.via).toBe('lettore: Jago');
  });
  it('con un’altra app non usa il lettore', () => {
    expect(parseNotification({ app: 'com.bca', text: 'Pembayaran 25.000 ke KOPI berhasil' }, [parser])?.via).not.toBe('lettore: Jago');
  });
});

describe('fuso orario', () => {
  const now = new Date('2026-11-14T23:30:00Z');
  it('scrive l’ora nel fuso di Bali', () => {
    expect(zonedIso(now, 'Asia/Makassar')).toBe('2026-11-15T07:30:00+08:00');
    expect(zonedIso(now, 'Europe/Rome')).toBe('2026-11-15T00:30:00+01:00');
  });
  it('lascia com’è un’ora con fuso esplicito', () => {
    expect(normalizePostedAt('2026-11-15T14:32:08+08:00', 'Europe/Rome')).toBe('2026-11-15T14:32:08+08:00');
    expect(normalizePostedAt('2026-11-15T14:32:08+0800', 'UTC')).toBe('2026-11-15T14:32:08+08:00');
  });
  it('riscrive UTC ed epoch nel fuso scelto', () => {
    expect(normalizePostedAt('2026-11-14T23:30:00Z', 'Asia/Makassar')).toBe('2026-11-15T07:30:00+08:00');
    expect(normalizePostedAt(String(now.getTime()), 'Asia/Makassar')).toBe('2026-11-15T07:30:00+08:00');
    expect(normalizePostedAt(String(now.getTime() / 1000), 'Asia/Makassar')).toBe('2026-11-15T07:30:00+08:00');
  });
  it('considera locale un’ora senza fuso (MacroDroid)', () => {
    expect(normalizePostedAt('2026-11-15 07:15:00', 'Asia/Makassar')).toBe('2026-11-15T07:15:00+08:00');
    expect(normalizePostedAt('2026-07-15 07:15', 'Europe/Rome')).toBe('2026-07-15T07:15:00+02:00');
  });
  it('senza ora o con testo illeggibile usa adesso', () => {
    expect(normalizePostedAt(null, 'Asia/Makassar', now)).toBe('2026-11-15T07:30:00+08:00');
    expect(normalizePostedAt('ieri sera', 'Asia/Makassar', now)).toBe('2026-11-15T07:30:00+08:00');
  });
  it.each(['2026-02-31T10:00:00+08:00', '2026-13-01T10:00:00+08:00', '2026-11-10T25:00:00+08:00', '2026-11-10T10:70:00', '2026-11-10T10:00:00+99:00'])(
    'una data scritta bene ma impossibile (%s) vale come illeggibile: adesso', (input) => {
      expect(normalizePostedAt(input, 'Asia/Makassar', now)).toBe('2026-11-15T07:30:00+08:00');
    });
});

describe('istante ISO che esiste davvero (date degli import)', () => {
  it.each([['2026-02-28T10:00:00Z', true], ['2026-10-05T04:30:00.000Z', true], ['2024-02-29T23:59:59+08:00', true], ['2026-10-05', true],
    ['2026-02-31T10:00:00Z', false], ['2025-02-29T10:00:00Z', false], ['2026-10-07T99:00:00Z', false], ['2026-13-01T10:00:00Z', false], ['boh', false], [null, false]])(
    '%s → %s (Date.parse da solo sposta il 31 febbraio al 3 marzo)', (input, ok) => {
      expect(isInstant(input)).toBe(ok);
    });
});

describe('nome del negozio dalla riga dell’importo', () => {
  it('"50 AED restaurant" (notifica di prova del proprietario) dà il negozio', () => {
    const p = parseNotification({ title: 'ntfy.sh/23-usd-reload', text: 'ntfy.sh/23-usd-reload\n\n50 AED restaurant' }, []);
    expect(p).toMatchObject({ amount: 50, currency: 'AED', merchant: 'restaurant' });
  });
  it('la lettura del telefono senza negozio prende quello del testo', () => {
    const p = parseNotification({ text: 'ntfy.sh/x\n50 AED restaurant', hint: { amount: '50', currency: 'AED', merchant: '' } }, []);
    expect(p?.merchant).toBe('restaurant');
  });
  it('non inventa negozi da frasi lunghe o vuote', () => {
    expect(parseNotification({ text: 'Paid 70,000.00 IDR' }, [])?.merchant).toBeNull();
    expect(parseNotification({ text: 'Charged 12 USD today something happened with your account balance now' }, [])?.merchant).toBeNull();
  });
});

describe('categoria dalle parole chiave, in più lingue', () => {
  const cases: Array<[string, string]> = [
    ['restaurant', 'cat_food_restaurant'], ['Ristorante Da Mario', 'cat_food_restaurant'], ['Warung Made', 'cat_food_restaurant'],
    ['Restaurante El Sol', 'cat_food_restaurant'], ['ร้านอาหาร', 'cat_food_restaurant'], ['Starbucks', 'cat_food_bar'], ['Kopi Kenangan', 'cat_food_bar'],
    ['Café de Flore', 'cat_food_bar'], ['Uber Eats', 'cat_food_delivery'], ['Grab Food', 'cat_food_delivery'], ['Uber', 'cat_transport_taxi'],
    ['Carrefour', 'cat_food_groceries'], ['Indomaret', 'cat_food_groceries'], ['Netflix', 'cat_subs_streaming'], ['YouTube Premium', 'cat_subs_streaming'],
    ['Tinder', 'cat_subs_dating'], ['Bumble', 'cat_subs_dating'], ['Amazon Prime', 'cat_subs_shopping'], ['Amazon', 'cat_shop_other'],
    ['Claude.ai', 'cat_work_ai'], ['OpenAI ChatGPT', 'cat_work_ai'], ['Steam', 'cat_subs_games'], ['Ryanair', 'cat_transport_flights'],
    ['Farmacia Centrale', 'cat_health_pharmacy'], ['Apotek K-24', 'cat_health_pharmacy'], ['Pertamina', 'cat_vehicle_fuel'], ['Booking.com', 'cat_travel_hotel'],
    ['Barbershop', 'cat_care_hair'], ['Anytime Fitness', 'cat_care_fitness'], ['Telkomsel', 'cat_subs_phone'], ['Cloudflare', 'cat_work_hosting'],
  ];
  for (const [text, id] of cases) it(`${text} → ${id}`, () => expect(categoryFromKeywords('expense', text)).toBe(id));
  // Elenco grande (negozi e marche di Bali, Sud-Est asiatico, Italia, Europa…): resta veloce.
  const more: Array<[string, string]> = [
    ['MIE GACOAN DENPASAR', 'cat_food_fastfood'], ['Pepito Express Canggu', 'cat_food_groceries'], ['Frestive Seminyak', 'cat_food_groceries'],
    ['Finns Beach Club', 'cat_fun_going_out'], ['Potato Head Beach Club', 'cat_fun_going_out'], ['Waterbom Bali', 'cat_fun_activities'],
    ['Highlands Coffee', 'cat_food_bar'], ['Phuc Long', 'cat_food_bar'], ['Jollibee Makati', 'cat_food_fastfood'], ['Lulu Hypermarket', 'cat_food_groceries'],
    ['Salik Dubai', 'cat_vehicle_parking'], ['DEWA', 'cat_home_energy'], ['Esselunga', 'cat_food_groceries'], ['Trenitalia', 'cat_transport_train'],
    ['Frecciarossa 9541', 'cat_transport_train'], ['Autostrade per l\'Italia', 'cat_vehicle_parking'], ['Gili Getaway', 'cat_transport_ferry'],
    ['Mercury Drug', 'cat_health_pharmacy'], ['Bumrungrad International', 'cat_health_doctor'], ['Owndays', 'cat_health_optician'],
    ['Johnny Andrean', 'cat_care_hair'], ['Jari Menari', 'cat_care_spa'], ['The Yoga Barn', 'cat_care_fitness'], ['Olive Young', 'cat_care_cosmetics'],
    ['Cinema XXI', 'cat_fun_events'], ['Bet365', 'cat_fun_games'], ['Marriott Bonvoy', 'cat_travel_hotel'], ['VFS Global', 'cat_travel_visa'],
    ['Cambly', 'cat_edu_courses'], ['Periplus', 'cat_edu_books'], ['Cursor', 'cat_work_ai'], ['Lovable', 'cat_work_ai'], ['Figma', 'cat_work_software'],
    ['Hetzner Online', 'cat_work_hosting'], ['Outpost Canggu', 'cat_work_cowork'], ['Google Ads', 'cat_work_professional'], ['Commercialista Rossi', 'cat_work_professional'],
    ['Imposta di bollo', 'cat_fin_fees'], ['Central Kuta Money Exchange', 'cat_fin_atm'], ['Modello F24', 'cat_fin_taxes'], ['Atome', 'cat_fin_loans'],
    ['Bitpanda', 'cat_invest'], ['Interflora', 'cat_gifts_gifts'], ['Dana Punia', 'cat_gifts_religious'], ['Petco', 'cat_pets_food'],
    ['Lazada', 'cat_shop_other'], ['Uniqlo', 'cat_shop_clothes'], ['IKEA', 'cat_shop_home'], ['Thomann', 'cat_shop_hobby'], ['Sharaf DG', 'cat_shop_electronics'],
    ['Max.com', 'cat_subs_streaming'], ['Telkomsel', 'cat_subs_phone'], ['Airalo', 'cat_subs_phone'], ['NordVPN', 'cat_subs_cloud'],
    ['Pertamina SPBU 54.801.12', 'cat_vehicle_fuel'], ['Bali Bike Rental', 'cat_vehicle_rent'], ['Genki Sushi', 'cat_food_restaurant'], ['Genki', 'cat_health_insurance'],
    ['Pullman Bali Legian Beach', 'cat_travel_hotel'], ['Amazon Kindle', 'cat_edu_books'], ['Buy Me a Coffee', 'cat_gifts_charity'], ['火锅店', 'cat_food_restaurant'],
    ['PT Angkasa Pura', 'cat_vehicle_parking'], ['PLN Prepaid', 'cat_home_energy'], ['Sukawati Art Market', 'cat_shop_other'], ['MC DONALDS', 'cat_food_fastfood'],
  ];
  for (const [text, id] of more) it(`${text} → ${id}`, () => expect(categoryFromKeywords('expense', text)).toBe(id));
  it('molte voci, nessun rallentamento', () => {
    expect(KEYWORD_COUNT).toBeGreaterThan(4000);
    const text = 'You paid 52,900.00 IDR to SOME UNKNOWN MERCHANT NAME PT ABC at Jl. Raya Canggu No. 12 with card ****1234 via Apple Pay. Cashback +$0.12';
    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) categoryFromKeywords('expense', 'Unknown merchant', null, text);
    expect((performance.now() - t0) / 1000).toBeLessThan(0.5); // meno di mezzo millisecondo a notifica
  });
  it('le parole comuni nel testo della notifica non decidono', () => {
    for (const t of ['Payment with your Gold card', 'Top up 100 EUR', 'Paid with Apple Pay on iPhone', 'Total 50 premium', 'Transaksi aman', 'Carta di debito Mastercard'])
      expect(categoryFromKeywords('expense', t), t).toBeNull();
  });
  it('non scatta su parole comuni o sulle carte Visa', () => {
    expect(categoryFromKeywords('expense', 'Visa ****1234 total 50 fine')).toBeNull();
    expect(categoryFromKeywords('expense', 'Air')).toBeNull();
    expect(categoryFromKeywords('expense', 'Air minum')).toBe('cat_home_water');
  });
  it('le entrate usano solo le categorie di entrata', () => {
    expect(categoryFromKeywords('income', 'Salary November')).toBe('cat_income_salary');
    expect(categoryFromKeywords('income', 'Staking reward')).toBe('cat_income_crypto');
    expect(categoryFromKeywords('income', 'Netflix')).toBeNull();
  });
});

describe('entrate e spese', () => {
  it('"Card payment | Cashback" è una spesa (notifica reale del proprietario)', () => {
    const p = parseNotification({ title: 'Card payment', text: '16,200.00 IDR | Grab* A-A3BLGUWWWGKVAV | Card payment | Cashback: +$0.04' }, []);
    expect(p).toMatchObject({ amount: 16200, currency: 'IDR', direction: 'expense' });
    expect(p?.merchant).toContain('Grab');
  });
  it('anche la seconda notifica reale (52,900 IDR, cashback 0.12) è una spesa e non un rimborso', () => {
    const p = parseNotification({ title: 'Card payment', text: '52,900.00 IDR | Grab* A-A3D4M24GXEQSAV | Card payment | Cashback: +$0.12' }, []);
    expect(p).toMatchObject({ amount: 52900, currency: 'IDR', direction: 'expense' });
    expect(categoryFromKeywords('expense', p?.merchant, '52,900.00 IDR | Grab* A-A3D4M24GXEQSAV | Card payment | Cashback: +$0.12')).toBe('cat_transport_taxi');
  });
  it('un cashback da solo è un’entrata, un rimborso anche dentro un pagamento', () => {
    expect(parseNotification({ text: 'Cashback 2.50 USD credited' }, [])?.direction).toBe('income');
    expect(parseNotification({ text: 'Refund of card payment 12 EUR from Zara' }, [])?.direction).toBe('income');
  });
});

describe('lettore proposto da una notifica vera', () => {
  const check = (text: string, want: { amount: number; currency: string; merchant?: string }) => {
    const pattern = suggestPattern(text);
    expect(pattern).toBeTruthy();
    const r = parseWithParser({ id: 'x', name: 'x', app: 'x', pattern: pattern!, flags: 'i', direction: 'expense', default_currency: null }, `Titolo\n${text}`);
    expect(r).toMatchObject(want);
    return pattern!;
  };
  it('notifica Xplace "importo | negozio | Card payment | Cashback"', () => {
    const p = check('52,900.00 IDR | Grab* A-A3D4M24GXEQSAV | Card payment | Cashback: +$0.12', { amount: 52900, currency: 'IDR', merchant: 'Grab* A-A3D4M24GXEQSAV' });
    // Lo stesso modello legge le altre notifiche della stessa carta.
    const r = parseWithParser({ id: 'x', name: 'x', app: 'x', pattern: p, flags: 'i', direction: 'expense', default_currency: null }, '52.50 EUR | GENKI* GT-652379 | Card payment | Cashback: +$2.35');
    expect(r).toMatchObject({ amount: 52.5, currency: 'EUR', merchant: 'GENKI* GT-652379' });
  });
  it('notifiche con "a / at" e simbolo della valuta', () => {
    check('Hai pagato Rp55.600 a Grab* A-A359GUFW36UCAV', { amount: 55600, currency: 'IDR', merchant: 'Grab* A-A359GUFW36UCAV' });
    check('You spent 12.50 SGD at Ya Kun Kaya Toast', { amount: 12.5, currency: 'SGD', merchant: 'Ya Kun Kaya Toast' });
    check('Transaksi berhasil Rp 48.500 di INDOMARET SEMINYAK', { amount: 48500, currency: 'IDR', merchant: 'INDOMARET SEMINYAK' });
  });
  // La data entrava nel nome, e con Google Wallet il nome era «con Visa ••1234» per ogni spesa (24 dic 2026).
  it.each([
    ['Trx Kartu Debit Rp500.000,00 di TOKO BUKU 09/12/26 14:32', 'TOKO BUKU', 'Trx Kartu Debit Rp70.000,00 di LIDL 11/12/26 09:05'],
    ['Debit: IDR 100,000.00 at CIRCLE K 24-Dec-2026 10:20:11', 'CIRCLE K', 'Debit: IDR 70,000.00 at LIDL 2-Jan-2027 08:01:00'],
    ['Esselunga\n€ 23,40 con Visa ••1234', 'Esselunga', 'LIDL\n€ 7,00 con Visa ••1234'],
  ])('il negozio del lettore proposto finisce dove finisce il nome: %s', (text, merchant, next) => {
    const pattern = suggestPattern(text)!;
    const read = (t: string) => parseWithParser({ id: 'x', name: 'x', app: 'x', pattern, flags: 'i', direction: 'expense', default_currency: null }, t)?.merchant;
    expect([read(text), read(next)]).toEqual([merchant, 'LIDL']);
  });
  it('senza importo non propone nulla', () => {
    expect(suggestPattern('Il tuo codice di verifica è 482913')).toBeNull();
  });
});

import { detectRecurring, nextDate, nextDue } from '../shared/recurring';

describe('spese ricorrenti proposte', () => {
  const o = (merchant: string, day: string, eur: number) => ({ merchant, day, amount_eur: -eur * 1000, category_id: null });
  const today = '2026-11-17';
  it('riconosce un abbonamento mensile con qualche giorno di differenza', () => {
    const rows = [o('Netflix', '2026-08-03', 9.99), o('Netflix', '2026-09-03', 9.99), o('Netflix', '2026-10-02', 9.99), o('Netflix', '2026-11-03', 9.99)];
    expect(detectRecurring(rows, today)).toEqual([{ merchant: 'Netflix', period: 'month', every: 1, amount_eur: -9990, last_date: '2026-11-03', next_date: '2026-12-03', count: 4, category_id: null }]);
  });
  it('settimanale e annuale', () => {
    const week = ['2026-10-20', '2026-10-27', '2026-11-03', '2026-11-10', '2026-11-17'].map((d) => o('Yoga Barn', d, 25));
    const year = ['2023-12-01', '2024-12-02', '2025-12-01'].map((d) => o('Dominio', d, 15));
    const r = detectRecurring([...week, ...year], today);
    expect(r.map((c) => [c.merchant, c.period])).toEqual([['Yoga Barn', 'week'], ['Dominio', 'year']]);
  });
  it('non propone: due volte sole, importi molto diversi, date irregolari, cose finite o già scelte', () => {
    expect(detectRecurring([o('A', '2026-09-01', 10), o('A', '2026-10-01', 10)], today)).toEqual([]);
    expect(detectRecurring(['2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01'].map((d, i) => o('Pepito', d, [12, 80, 35, 140][i])), today)).toEqual([]);
    expect(detectRecurring(['2026-09-01', '2026-09-12', '2026-10-25', '2026-11-02'].map((d) => o('Bar', d, 5)), today)).toEqual([]);
    expect(detectRecurring(['2026-01-05', '2026-02-05', '2026-03-05', '2026-04-05'].map((d) => o('Palestra vecchia', d, 40)), today)).toEqual([]);
    const netflix = ['2026-09-03', '2026-10-03', '2026-11-03'].map((d) => o('Netflix', d, 10));
    expect(detectRecurring(netflix, today, new Set(['netflix']))).toEqual([]);
  });
  it('prossima data a fine mese', () => {
    expect(nextDate('2026-01-31', 'month')).toBe('2026-02-28');
    expect(nextDate('2026-12-15', 'month')).toBe('2027-01-15');
    expect(nextDate('2024-02-29', 'year')).toBe('2025-02-28');
  });
});

describe('negozi con nomi diversi', () => {
  it('propone di unire la stessa catena scritta in modi diversi, non i warung diversi', async () => {
    const { merchantKey, suggestMerges } = await import('../shared/merchants');
    expect(merchantKey('PT. Starbucks Coffee 0231')).toBe('starbucks coffee');
    const s = suggestMerges([
      { merchant: 'Starbucks', n: 9 }, { merchant: 'STARBUCKS SEMINYAK', n: 3 }, { merchant: 'Starbucks Coffee', n: 2 },
      { merchant: 'Warung Made', n: 5 }, { merchant: 'Warung Babi Guling', n: 4 }, { merchant: 'Pepito Market', n: 6 }, { merchant: 'PEPITO', n: 1 },
    ]);
    expect(s).toEqual([
      { into: 'Starbucks', names: ['Starbucks', 'STARBUCKS SEMINYAK', 'Starbucks Coffee'], n: 14 },
      { into: 'Pepito Market', names: ['Pepito Market', 'PEPITO'], n: 7 },
    ]);
  });
});

describe('paesi dalla valuta', () => {
  it('trova i soggiorni e ignora un abbonamento isolato', async () => {
    const { staysOf } = await import('../shared/countries');
    const days = [
      { currency: 'THB', day: '2026-10-01', spent: 10_000, count: 3 }, { currency: 'THB', day: '2026-10-03', spent: 5_000, count: 2 },
      { currency: 'THB', day: '2026-10-20', spent: 2_000, count: 1 },
    ];
    expect(staysOf(days)).toEqual([{ from: '2026-10-01', to: '2026-10-03', days: 2, spent: 15_000, count: 5 }]);
  });
});

describe('paese di ogni giorno = dove eri', () => {
  type P = import('../shared/countries').PlaceInput;
  let n = 0;
  /** Spesa del giorno `day` nella valuta `cur`, alle 12 con il fuso `tz` (solo con `phone` il fuso conta). */
  const tx = (day: string, cur: string, o: Partial<P> & { tz?: string } = {}): P => {
    const id = `t${++n}`;
    const { tz = '+08:00', ...rest } = o;
    return { id, occurred_at: `${day}T12:00:00${tz}`, currency: cur, group: id, phone_tz: false, recurring: false, country: null, ...rest };
  };
  const W = { from: '2026-01-01', to: '2026-12-31' };
  const days = (d: string[], cur: string, o: Partial<P> & { tz?: string } = {}) => d.map((x) => tx(x, cur, o));
  // Ogni riga: movimenti, viaggi, giorno da guardare, paese e motivo attesi.
  it.each([
    // Vicini a 4-5 giorni: oltre la regola delle «una o due spese», conta solo che l'abbonamento non dica dove eri.
    ['Netflix in dollari pagato dalla Cina conta in Cina (giorni vicini)',
      [...days(['2026-03-06', '2026-03-14'], 'CNY'), tx('2026-03-10', 'USD', { recurring: true })], [], '2026-03-10', 'CN', 'neighbors'],
    ['un giorno con la sola spesa in dollari: il fuso del telefono (+8) dice che non eri negli Stati Uniti',
      [...days(['2026-03-06', '2026-03-14'], 'CNY'), tx('2026-03-10', 'USD', { phone_tz: true })], [], '2026-03-10', 'CN', 'neighbors'],
    ['dollari pagati col telefono a +7: Cambogia, non Stati Uniti',
      [tx('2026-04-02', 'USD', { phone_tz: true, tz: '+07:00' })], [], '2026-04-02', 'KH', 'spending'],
    ['una o due spese in un\'altra valuta tra giorni tutti in Indonesia restano Indonesia',
      [...days(['2026-05-01', '2026-05-03'], 'IDR'), ...days(['2026-05-02', '2026-05-02'], 'SGD')], [], '2026-05-02', 'ID', 'neighbors'],
    ['tre spese a Singapore sono un giorno a Singapore',
      [...days(['2026-05-01', '2026-05-03'], 'IDR'), ...days(['2026-05-02', '2026-05-02', '2026-05-02'], 'SGD')], [], '2026-05-02', 'SG', 'spending'],
    ['le parti di una spesa divisa sono un pagamento solo',
      [...days(['2026-05-01', '2026-05-03'], 'IDR'), ...[1, 2, 3].map(() => tx('2026-05-02', 'SGD', { group: 'split1' }))], [], '2026-05-02', 'ID', 'neighbors'],
    ['un viaggio con il paese vale più delle spese del giorno',
      days(['2026-06-05', '2026-06-05'], 'IDR'), [{ id: 'tr1', name: 'Bangkok', country: 'TH', start_date: '2026-06-04', end_date: '2026-06-06' }], '2026-06-05', 'TH', 'trip'],
    ['il paese scelto a mano vale più del viaggio, per tutto il giorno',
      [tx('2026-06-05', 'IDR'), tx('2026-06-05', 'IDR', { country: 'SG' })], [{ id: 'tr1', name: 'Bangkok', country: 'TH', start_date: '2026-06-04', end_date: '2026-06-06' }], '2026-06-05', 'SG', 'manual'],
    ['senza vicini per una settimana: il paese dei 6 mesi prima («casa»)',
      [...days(['2026-02-01', '2026-02-02', '2026-02-03'], 'IDR'), tx('2026-03-20', 'USD', { recurring: true })], [], '2026-03-20', 'ID', 'home'],
    ['senza nessun altro indizio: la valuta',
      [tx('2026-03-20', 'USD', { recurring: true })], [], '2026-03-20', 'US', 'currency'],
    ['una spesa a Bali e una a Singapore il primo giorno a Singapore: pari, vale il giorno dopo',
      [tx('2026-08-01', 'IDR'), tx('2026-08-01', 'SGD'), ...days(['2026-08-02', '2026-08-02', '2026-08-02'], 'SGD')], [], '2026-08-01', 'SG', 'spending'],
    ['giorno di passaggio tra Giappone e Thailandia: decide il fuso del telefono',
      [tx('2026-07-01', 'JPY'), tx('2026-07-03', 'THB'), tx('2026-07-02', 'USD', { recurring: true, phone_tz: true, tz: '+07:00' })], [], '2026-07-02', 'TH', 'neighbors'],
    ['giorno di passaggio senza fuso: il paese del giorno prima a pari distanza',
      [tx('2026-07-01', 'JPY'), tx('2026-07-03', 'THB'), tx('2026-07-02', 'USD', { recurring: true })], [], '2026-07-02', 'JP', 'neighbors'],
  ] as Array<[string, P[], import('../shared/countries').PlaceTrip[], string, string, string]>)('%s', async (_name, txs, trips, day, country, how) => {
    const { placeDays } = await import('../shared/countries');
    const p = placeDays(txs, trips, W).get(day);
    expect(p && { country: p.country, how: p.how }).toEqual({ country, how });
    // Lo stesso risultato in qualunque ordine arrivino i movimenti (server e telefono non li leggono nello stesso ordine).
    expect(placeDays([...txs].reverse(), [...trips].reverse(), W).get(day)).toEqual(p);
  });

  it('pagina Paesi: le spese contano dove eri, gli abbonamenti si dicono a parte, i giorni senza indizi sono stimati', async () => {
    const { countriesView, placeRows } = await import('../shared/countries');
    const src = (id: string, day: string, cur: string, amount: number, eur: number, o: Record<string, unknown> = {}) => ({
      id, occurred_at: `${day}T12:00:00+08:00`, currency: cur, type: 'expense', source: 'capture', amount: -amount, amount_eur: -eur, fx_rate: eur ? 1 : null,
      merchant: 'Negozio', split_group: null, country: null, phone_tz: null, ...o,
    });
    const subs = [{ merchant: 'Netflix', amount_eur: -15_000, amount: -17_000, currency: 'USD', auto_add: 0 }];
    const rows = placeRows([
      ...['2026-10-01', '2026-10-02', '2026-10-04'].map((d, i) => src(`c${i}`, d, 'CNY', 100_000, 13_000)),
      src('nf', '2026-10-03', 'USD', 17_000, 15_000, { merchant: 'netflix ' }),
      // Stesso negozio, importo diverso: un acquisto, non l'abbonamento.
      src('nf2', '2026-10-04', 'USD', 99_000, 88_000, { merchant: 'Netflix' }),
      // Spesa senza cambio, in una valuta diversa da quella del paese.
      src('hk', '2026-10-02', 'HKD', 50_000, 0),
      // Mesi prima a Bali: «casa».
      ...Array.from({ length: 30 }, (_, i) => src(`b${i}`, `2026-0${5 + Math.floor(i / 10)}-${String(10 + (i % 10)).padStart(2, '0')}`, 'IDR', 200_000_000, 11_000)),
    ], subs);
    expect(rows.find((r) => r.id === 'nf')!.recurring).toBe(true);
    expect(rows.find((r) => r.id === 'nf2')!.recurring).toBe(false);
    // Pagamento diviso in quote di valute diverse: conta il totale in euro, non «10 USD + 120.000 IDR» (22 dic 2026).
    const split = placeRows([src('q1', '2026-10-03', 'USD', 10_000, 9_000, { merchant: 'Netflix', split_group: 'q1' }), src('q2', '2026-10-03', 'IDR', 120_000_000, 6_000, { merchant: 'Netflix', split_group: 'q1' })], subs);
    expect(split.map((r) => r.recurring)).toEqual([true, true]);
    const v = countriesView(rows, [], '2026-10-01', '2026-11-01');
    expect(v.home).toBe('ID');
    expect(v.countries.map((c) => c.country)).toEqual(['CN']);
    const cn = v.countries[0];
    expect(cn).toMatchObject({ name: 'Cina', currency: 'CNY', days: 4, count: 6, spent: 3 * 13_000 + 15_000 + 88_000, subscriptions: 15_000, amount: 300_000, missing: 1,
      missing_amounts: [{ currency: 'HKD', amount: 50_000 }], estimated_days: 0, home: false });
    expect(cn.stays).toEqual([{ from: '2026-10-01', to: '2026-10-04', days: 4, spent: cn.spent, count: 6 }]);
  });

  it.each([
    ['2026-12-01T17:15:00+08:00', true], ['2026-12-01T17:15:00-0500', true], ['2026-12-01 17:15+07:00', true],
    ['2026-12-01T09:15:00Z', false], ['2026-12-01T17:15:00', false], ['1764580500', false], [null, false],
  ] as Array<[string | null, boolean]>)('fuso del telefono in «%s»: %s', async (input, expected) => {
    const { hasZoneOffset } = await import('../shared/time');
    expect(hasZoneOffset(input)).toBe(expected);
  });

  // Paese proposto per un viaggio dal nome o dal luogo; parole intere, senza maiuscole né accenti.
  it.each([
    ['Bangkok', 'TH'], ['Tokyo e Kyoto', 'JP'], ['Giappone', 'JP'], ['Weekend a KUALA LUMPUR', 'MY'], ['Perù 2027', 'PE'], ['Isole Gili', 'ID'],
    ['Romania', 'RO'], ['Sopralluogo', null], ['Bali, Singapore', 'SG'], ['', null],
  ] as Array<[string, string | null]>)('paese del viaggio «%s» → %s', async (text, code) => {
    const { guessCountry } = await import('../shared/countries');
    expect(guessCountry(text)).toBe(code);
  });
});

describe('macro per MacroDroid', () => {
  it('le due macro MD2: indirizzo nella macro di invio, collegamenti per nome, codice Java invariato', async () => {
    const { buildMacros, MD2_SEND_NAME, MD2_BLOCK_NAME } = await import('../shared/macrodroid');
    const url = 'https://ledgy.example/api/in/abc';
    const f = buildMacros(url);
    const send = JSON.parse(f.send).macro, save = JSON.parse(f.save).macro, block = JSON.parse(f.block).macro, sep = JSON.parse(f.saveSeparate).macro;
    expect(send.m_name).toBe(MD2_SEND_NAME);
    expect(send.localVariables.find((v: { m_name: string }) => v.m_name === 'indirizzo').m_stringValue).toBe(url);
    expect(f.send + f.save + f.block + f.saveSeparate).not.toContain('INSERISCI_TOKEN');
    expect(f.save + f.block + f.saveSeparate).not.toContain(url); // l'indirizzo sta solo nella macro di invio
    const [blockCall, run] = save.m_actionList;
    expect(run).toMatchObject({ m_classType: 'ForceMacroRunAction', getByName: true, m_macroName: MD2_SEND_NAME });
    expect(blockCall).toMatchObject({ m_classType: 'ActionBlockAction', actionBlockName: MD2_BLOCK_NAME });
    expect(blockCall.inputVarsMap).toEqual({ pacchetto: '{not_app_package}', titolo: '{not_title}', testo: '{notification}', istante: '{not_timestamp}' });
    expect(block).toMatchObject({ m_name: MD2_BLOCK_NAME, isActionBlock: true });
    expect(save.exportedActionBlocks[0]).toEqual(block);
    expect(sep.exportedActionBlocks).toBeUndefined();
    expect(sep.m_actionList).toEqual(save.m_actionList);
    expect(save.m_triggerList[0].m_packageNameList).not.toContain('com.android.shell');
    expect(block.m_actionList[0].scriptText).toContain('"ledgy-md2\\n" + pkg');
    // Verifica B dell'audit del 13 dic 2026: con l'importo solo nel titolo il blocco usciva prima di scrivere la voce.
    expect(block.m_actionList[0].scriptText).toContain('if (title.length() == 0 && body.trim().length() == 0) return;');
    // T2 (audit del 12 dic di Codex): i GUID delle macro sono interi a 64 bit. Importando i modelli come JSON
    // JavaScript li arrotondava e i dieci valori diversi diventavano lo stesso: MacroDroid vedeva una macro sola.
    const ids = (t: string) => [...t.matchAll(/-?\d{16,}/g)].map((m) => m[0]);
    const built = ids(f.send + f.save + f.block + f.saveSeparate);
    expect(built.length).toBeGreaterThan(5);
    expect(new Set(built).size).toBeGreaterThan(5);
    expect(built.every((n) => String(BigInt(n)) === n)).toBe(true);
    expect(() => buildMacros('https://ledgy.example/altro')).toThrow();
  });
});

describe('stesso negozio scritto diverso', () => {
  it('riconosce Netflix in NETFLIX.COM e PAYPAL *NETFLIX, non confonde negozi diversi', async () => {
    const { sameMerchant } = await import('../shared/merchants');
    expect(sameMerchant('Netflix', 'NETFLIX.COM')).toBe(true);
    expect(sameMerchant('Netflix', 'PAYPAL *NETFLIX')).toBe(true);
    expect(sameMerchant('Biznet Home', 'BIZNET')).toBe(true);
    expect(sameMerchant('Spotify', 'Netflix')).toBe(false);
    expect(sameMerchant('Warung Made', 'Warung Babi Guling')).toBe(false);
    expect(sameMerchant('', 'Netflix')).toBe(false);
  });
  // Audit dell'8 dic sera: la chiave toglie le cifre, quindi tutti i QR di WeChat (o di Alipay) sembravano un negozio solo;
  // «PAYPAL *X» si raggruppava per «paypal».
  it.each([
    ['WeChat QR wxp7731', 'WeChat QR wxp2290', false],
    ['Alipay QR 2088123', 'Alipay QR 2088777', false],
    ['WeChat QR wxp7731', 'wechat qr WXP7731', true],
  ])('QR: %s e %s stesso venditore → %s', async (a, b, want) => {
    const { sameMerchant } = await import('../shared/merchants');
    expect(sameMerchant(a, b)).toBe(want);
  });
  it('i QR e i pagamenti PayPal di negozi diversi non si propongono da unire', async () => {
    const { suggestMerges } = await import('../shared/merchants');
    const names = ['WeChat QR wxp7731', 'WeChat QR wxp2290', 'Alipay QR 2088123', 'Alipay QR 2088777', 'PAYPAL *SPOTIFY', 'PAYPAL *STEAM'];
    expect(suggestMerges(names.map((merchant) => ({ merchant, n: 3 })))).toEqual([]);
    // Audit Fable del 9 dic: il nome generico da solo non raccoglie gli altri («Warung» con «Warung Made»…).
    const { sameMerchant } = await import('../shared/merchants');
    for (const group of [['Warung', 'Warung Made', 'Warung Babi Guling'], ['Hotel', 'Hotel Tugu', 'Hotel Mulia'], ['PayPal', 'PAYPAL *SPOTIFY', 'PAYPAL *STEAM']]) {
      expect(suggestMerges(group.map((merchant) => ({ merchant, n: 3 })))).toEqual([]);
      expect([sameMerchant(group[0], group[1]), sameMerchant(group[2], group[0])]).toEqual([false, false]);
    }
    expect(sameMerchant('Starbucks', 'Starbucks Coffee')).toBe(true);
  });
});

describe('prossimo addebito di una ricorrente', () => {
  it('la data scelta a mano vale finché non arriva una spesa dopo di lei', async () => {
    const { nextDue } = await import('../shared/recurring');
    expect(nextDue('month', 1, '2026-10-10', null, '2026-11-01')).toEqual({ next: '2026-11-10', fromTx: true });
    expect(nextDue('month', 1, '2026-10-10', '2026-11-07', '2026-11-01')).toEqual({ next: '2026-11-07', fromTx: false });
    // Addebito arrivato 3 giorni dopo la data scelta: si riparte da lì.
    expect(nextDue('month', 1, '2026-11-10', '2026-11-07', '2026-11-12')).toEqual({ next: '2026-12-10', fromTx: true });
    expect(nextDue('month', 1, null, '2026-09-05', '2026-11-01')).toEqual({ next: '2026-11-05', fromTx: false });
  });
});

describe('coda del comando iPhone v4', () => {
  it('legge più spese dal file, anche con testo su più righe, e salta i pezzi rotti', async () => {
    const { splitShortcutQueue } = await import('../shared/shortcutQueue');
    const file = '\n=====LEDGY=====\nledgy-q1\n2026-11-28T04:05:00+08:00-123456789\n2026-11-28T04:05:00+08:00\nJago\nJago\n\nPembayaran Rp 88.000 ke WARUNG\nberhasil\n'
      + '=====LEDGY=====\nledgy-q1\n2026-11-28T09:01:00+08:00-987654321\n2026-11-28T09:01:00+08:00\nRevolut\nRevolut\n\nPaid 120,000 IDR at Pepito\n'
      + '=====LEDGY=====\nrotto\n';
    const read = splitShortcutQueue(file);
    expect(read.broken).toHaveLength(1);
    expect(read.items.map(({ raw, ...x }) => { void raw; return x; })).toEqual([
      { ref: '2026-11-28T04:05:00+08:00-123456789', posted_at: '2026-11-28T04:05:00+08:00', title: 'Jago', text: 'Jago\n\nPembayaran Rp 88.000 ke WARUNG\nberhasil' },
      { ref: '2026-11-28T09:01:00+08:00-987654321', posted_at: '2026-11-28T09:01:00+08:00', title: 'Revolut', text: 'Revolut\n\nPaid 120,000 IDR at Pepito' },
    ]);
    expect(splitShortcutQueue('')).toEqual({ items: [], broken: [] });
  });
});

describe('nomi tagliati dalla banca', () => {
  it('solo per WeChat e Alipay si toglie il pezzo tagliato; gli altri negozi restano come prima', () => {
    const a = parseNotification({ app: null, title: '💳 Card payment', text: '💳 Card payment\n\n7.50 USD | WEIXIN*COFFEEAROUND (H | Card payment', hint: null }, []);
    expect(a?.merchant).toBe('WEIXIN*COFFEEAROUND');
    const b = parseNotification({ app: null, title: '💳 Card payment', text: '💳 Card payment\n\n7.50 USD | SOME SHOP (H | Card payment', hint: null }, []);
    expect(b?.merchant).toBe('SOME SHOP H');
  });
});

describe('ripristino a differenze', () => {
  const backup = (tables: Record<string, Array<Record<string, unknown>>>) => ({ format: 'ledgy-backup', version: 1, tables });
  it('valori uguali per il database anche se scritti diversi', () => {
    expect(sameValue(1, '1')).toBe(true);
    expect(sameValue(true, 1)).toBe(true);
    expect(sameValue(undefined, null)).toBe(true);
    expect(sameValue({ a: 1 }, '{"a":1}')).toBe(true);
    expect(sameValue(0, null)).toBe(false);
    expect(sameValue('', null)).toBe(false);
    expect(sameValue(1.5, 1.25)).toBe(false);
  });
  it('manda solo le righe nuove o cambiate e toglie quelle che il backup non ha', () => {
    const now = backup({
      transactions: [{ id: 'a', amount: -100 }, { id: 'b', amount: -200 }, { id: 'dopo', amount: -1 }],
      transaction_labels: [{ transaction_id: 'a', label_id: 'x' }, { transaction_id: 'dopo', label_id: 'x' }],
      budgets: [{ category_id: '*', amount: 10 }],
    });
    const old = backup({
      transactions: [{ id: 'a', amount: -100 }, { id: 'b', amount: -250 }, { id: 'c', amount: -3 }],
      transaction_labels: [{ transaction_id: 'a', label_id: 'x' }],
      budgets: [{ category_id: '*', amount: 10 }],
    });
    const p = restorePlan(old, now);
    expect(p.send.transactions.map((r) => r.id)).toEqual(['b', 'c']);
    expect(p.remove.transactions).toEqual(['dopo']);
    expect(p.remove.transaction_labels).toEqual([['dopo', 'x']]);
    expect(p.send.budgets).toEqual([]);
    expect(p.same).toBe(3);
    expect(p.writes.transactions).toBe(2);
    expect(p.deletes.transactions).toBe(1);
  });
  it('categorie: madri prima delle figlie da scrivere, figlie prima delle madri da togliere', () => {
    const now = backup({ categories: [{ id: 'madre', parent_id: null }, { id: 'figlia', parent_id: 'madre' }] });
    const old = backup({ categories: [{ id: 'nuova-figlia', parent_id: 'nuova-madre' }, { id: 'nuova-madre', parent_id: null }] });
    const p = restorePlan(old, now);
    expect(p.send.categories.map((r) => r.id)).toEqual(['nuova-madre', 'nuova-figlia']);
    expect(p.remove.categories).toEqual(['figlia', 'madre']);
    expect(rowKey('trip_items', { trip_id: 't', transaction_id: 'x', mode: 'in' })).toEqual(['t', 'x']);
    expect(rowKey('merchant_aliases', { alias: 'starbucks seminyak', merchant: 'Starbucks' })).toBe('starbucks seminyak');
  });
});

describe('ricorrenti: giorno del mese (audit 75)', () => {
  it('75 · la rata del 31 torna al 31 dopo febbraio e va al 30 ad aprile', () => {
    expect(nextDue('month', 1, '2027-02-28', '2027-01-31', '2027-03-01').next).toBe('2027-03-31');
    expect(nextDate('2027-03-31', 'month', 1, 31)).toBe('2027-04-30');
    expect(nextDue('month', 1, null, '2027-01-31', '2027-02-15').next).toBe('2027-02-28');
    expect(nextDue('month', 1, '2027-02-15', '2027-01-15', '2027-03-01').next).toBe('2027-03-15');
  });
});

describe('audit 30 nov · ora spostando una spesa (caso 15)', async () => {
  const { movedOccurredAt } = await import('../shared/time');
  it('da gennaio a luglio a Roma prende l’ora legale; e viceversa', () => {
    expect(movedOccurredAt('2026-01-12T09:30:00+01:00', '2026-07-12T09:30', 'Europe/Rome')).toBe('2026-07-12T09:30:00+02:00');
    expect(movedOccurredAt('2026-07-12T09:30:00+02:00', '2026-01-12T09:30', 'Europe/Rome')).toBe('2026-01-12T09:30:00+01:00');
  });
  it('una spesa registrata in un altro fuso tiene il suo scostamento', () => {
    expect(movedOccurredAt('2026-01-12T09:30:00+08:00', '2026-07-12T09:30', 'Europe/Rome')).toBe('2026-07-12T09:30:00+08:00');
  });
});

describe('audit 30 nov · importi scritti nei conti (caso 46)', async () => {
  const { parseSignedAmount } = await import('../shared/money');
  it('accetta i separatori italiani e il segno meno dell’app; rifiuta il testo', () => {
    expect(parseSignedAmount('1.234,56', 'EUR')).toBe(1234.56);
    expect(parseSignedAmount('1234,56', 'EUR')).toBe(1234.56);
    expect(parseSignedAmount('−10,00', 'EUR')).toBe(-10);
    expect(parseSignedAmount('−10', 'EUR')).toBe(-10);
    expect(parseSignedAmount('-10,00', 'EUR')).toBe(-10);
    expect(parseSignedAmount('1.234', 'EUR')).toBe(1234);
    expect(parseSignedAmount('abc', 'EUR')).toBeNull();
  });
});

describe('valute in ogni forma (30 nov 2026: «12 usd coffee» non letto)', () => {
  const cur = (t: string) => { const p = parseGeneric(t); return p && [p.amount, p.currency]; };
  it('il caso del proprietario: codice in minuscolo dal comando iPhone', () => {
    expect(parseGeneric('ntfy.sh/23-usd-reload\n\n12 usd coffee')).toMatchObject({ amount: 12, currency: 'USD', merchant: 'coffee' });
  });
  it('tutti i codici ISO, in maiuscolo, minuscolo o con la sola iniziale', () => {
    for (const t of ['12 USD', '12 usd', '12 Usd', '12usd', 'usd 12', 'USD12']) expect(cur(`Pagato ${t} a Bar`)).toEqual([12, 'USD']);
    expect(cur('Paid 45.000 cop at Tienda')).toBeNull(); // «cop» in minuscolo è una parola
    expect(cur('Paid 45.000 COP at Tienda')).toEqual([45000, 'COP']);
    expect(cur('Paid 1,250.50 zar')).toEqual([1250.5, 'ZAR']);
    expect(cur('Pagamento 3.500 isk')).toEqual([3500, 'ISK']);
    expect(cur('Paid 12,50 Sek Ica')).toEqual([12.5, 'SEK']);
    expect(cur('Spent 200 KES at Java House')).toEqual([200, 'KES']);
    expect(cur('Pagato 9,90 chf')).toEqual([9.9, 'CHF']);
    expect(cur('Paid 100 Try')).toBeNull(); // «try» non è la lira turca se non in maiuscolo
    expect(cur('Paid 100 TRY')).toEqual([100, 'TRY']);
    expect(cur('Transfer BTN 1234567 sebesar Rp 50.000')).toEqual([50000, 'IDR']); // Bank BTN non è una valuta
  });
  it('simboli e sigle locali', () => {
    const cases: Array<[string, number, string]> = [
      ['Pagato €12,50 a Bar', 12.5, 'EUR'], ['Paid £8 at Pret', 8, 'GBP'], ['Paid ฿250 at 7-Eleven', 250, 'THB'],
      ['Paid 50.000₫ at Pho', 50000, 'VND'], ['Paid 50.000đ at Pho', 50000, 'VND'], ['Paid ₱500 at Jollibee', 500, 'PHP'],
      ['Paid ¥1,200 at Lawson', 1200, 'JPY'], ['Paid ₩15,000 at GS25', 15000, 'KRW'], ['Paid ₹450 at Cafe', 450, 'INR'],
      ['Paid ₺120 at Simit', 120, 'TRY'], ['Paid 120 TL at Simit', 120, 'TRY'], ['Paid ₽300', 300, 'RUB'], ['Paid ₴200', 200, 'UAH'],
      ['Paid ₪40 at Aroma', 40, 'ILS'], ['Paid ₦5,000', 5000, 'NGN'], ['Paid ₸2,000', 2000, 'KZT'], ['Paid ₾30', 30, 'GEL'],
      ['Paid ₭50,000 at Joma', 50000, 'LAK'], ['Paid ៛4,000', 4000, 'KHR'], ['Paid ৳500', 500, 'BDT'], ['Paid ₮10,000', 10000, 'MNT'],
      ['Paid S$12.40 at Toast Box', 12.4, 'SGD'], ['Paid RM 15.90 at Mamak', 15.9, 'MYR'], ['Rp 50.000 Indomaret', 50000, 'IDR'],
      ['Paid R$25,00 na Padaria', 25, 'BRL'], ['Paid NT$150 at 7-Eleven', 150, 'TWD'], ['Paid HK$88 at Maxim', 88, 'HKD'],
      ['Paid A$20 at Woolies', 20, 'AUD'], ['Paid NZ$20', 20, 'NZD'], ['Paid C$15 at Tim Hortons', 15, 'CAD'],
      ['Paid MX$200 at Oxxo', 200, 'MXN'], ['Zapłacono 45,99 zł Biedronka', 45.99, 'PLN'], ['Zaplaceno 120 Kč Albert', 120, 'CZK'],
      ['Fizetve 2500 Ft Spar', 2500, 'HUF'], ['Paid Dhs 45 at Carrefour', 45, 'AED'], ['Paid 3,000 Ks at Shop', 3000, 'MMK'],
      ['Paid Rs 500 at Cargills', 500, 'INR'], ['Paid Rs 500 LKR at Cargills', 500, 'LKR'], ['Paid 28 元 at 瑞幸', 28, 'CNY'],
      ['Paid RMB 28 at Luckin', 28, 'CNY'], ['Paid 1,200円 at Lawson', 1200, 'JPY'], ['Paid S/ 35 at Tambo', 35, 'PEN'],
      ['Paid $12 at Starbucks', 12, 'USD'], ['Paid US$12 at Starbucks', 12, 'USD'],
    ];
    for (const [t, amount, currency] of cases) expect([t, cur(t)]).toEqual([t, [amount, currency]]);
  });
  it('nomi delle valute', () => {
    expect(cur('spesa 12 dollari bar')).toEqual([12, 'USD']);
    expect(cur('Pagato 7,50 euro da Mario')).toEqual([7.5, 'EUR']);
    expect(cur('Paid 100 Baht massage')).toEqual([100, 'THB']);
    expect(cur('50000 rupiah warung')).toEqual([50000, 'IDR']);
    expect(cur('20 ringgit makan')).toEqual([20, 'MYR']);
    expect(cur('Paid 500 pesos at Jollibee')).toEqual([500, 'PHP']);
    expect(cur('peso 5 kg 12 euro')).toEqual([12, 'EUR']); // «peso» italiano non è una valuta
    expect(cur('Pagato da lei 20 €')).toEqual([20, 'EUR']);
  });
});

describe('importo scritto a mano in italiano (casi 180, 181)', () => {
  it('la virgola è il decimale, il punto le migliaia; un decimale di troppo non vale', async () => {
    const { parseTypedAmount, parseSignedAmount } = await import('../shared/money');
    expect(parseTypedAmount('1,234', 'EUR')).toBeNull(); // non 1.234 €
    expect(parseTypedAmount('1,23', 'EUR')).toBe(1.23);
    expect(parseTypedAmount('1.234,56', 'EUR')).toBe(1234.56);
    expect(parseTypedAmount('1,234', 'KWD')).toBe(1.234);
    expect(parseTypedAmount('12.000', 'KWD')).toBe(12000); // come lo scrive l'app
    expect(parseTypedAmount('12000', 'KWD')).toBe(12000);
    expect(parseTypedAmount('50,000', 'IDR')).toBe(50000);
    expect(parseTypedAmount('50.000', 'IDR')).toBe(50000);
    expect(parseTypedAmount('12.5', 'EUR')).toBe(12.5);
    expect(parseTypedAmount('45k', 'IDR')).toBe(45000);
    expect(parseTypedAmount('abc', 'EUR')).toBeNull();
    expect(parseSignedAmount('−10,00', 'EUR')).toBe(-10);
  });
});

describe('terza verifica: segno e pagamenti non avvenuti (casi 216, 217, 218)', () => {
  const read = (t: string) => { const p = parseNotification({ title: 'Carta personale', text: t }, []); return p && [p.direction, p.amount, p.currency]; };
  it('216 · il cashback dentro un pagamento non lo trasforma in entrata', () => {
    expect(read('Card payment: 40.00 EUR at Coop. You received 0.40 EUR cashback.')).toEqual(['expense', 40, 'EUR']);
    expect(read('Pagamento con carta: 40,00 EUR presso Coop. Hai ricevuto 0,40 EUR di cashback.')).toEqual(['expense', 40, 'EUR']);
    expect(read('Card payment: 40.00 EUR at Coop. Cashback: 0.40 EUR.')).toEqual(['expense', 40, 'EUR']);
    expect(read('Cashback 2.50 USD credited')).toEqual(['income', 2.5, 'USD']);
  });
  it('217 · pagamenti rifiutati in francese, spagnolo e cinese non si registrano', () => {
    expect(read('Paiement refusé : 40,00 EUR chez Librairie de la Gare. Aucun débit effectué.')).toBeNull();
    expect(read('Pago rechazado: 40,00 EUR en Mercado Sur. No se ha realizado ningún cargo.')).toBeNull();
    expect(read('微信支付失败，金额 40.00 CNY。未扣款。')).toBeNull();
    expect(read('Card payment declined. No funds were withdrawn. Attempted 25.00 EUR at Kiosk.')).toBeNull();
    expect(read('Paiement : 40,00 EUR chez Librairie de la Gare.')).toEqual(['expense', 40, 'EUR']);
  });
  it('218 · il beneficiario WeChat («收款方») non fa diventare entrata un pagamento', () => {
    expect(read('微信支付成功。已支付 40.00 CNY。收款方：广州书店。')).toEqual(['expense', 40, 'CNY']);
    expect(read('微信收款到账。金额 40.00 CNY。')).toEqual(['income', 40, 'CNY']);
  });
});

describe('importo del budget (caso 222)', () => {
  it('niente decimali di troppo e niente importi negativi', async () => {
    const { parseBudgetInput } = await import('../shared/money');
    expect(typeof parseBudgetInput('1,234', 'EUR')).toBe('string');
    expect(parseBudgetInput('-100', 'EUR')).toBe('Il budget è un importo positivo');
    expect(parseBudgetInput('−100', 'EUR')).toBe('Il budget è un importo positivo');
    expect(parseBudgetInput('1,23', 'EUR')).toBe(1.23);
    expect(parseBudgetInput('1.234,56', 'EUR')).toBe(1234.56);
    expect(parseBudgetInput('20.000.000', 'IDR')).toBe(20_000_000);
  });
});

describe('lettura delle ricevute (casi 240-243, 297-299)', () => {
  const read = (t: string, parsers: any[] = []) => { const p = parseNotification({ title: 'Banco Aurora', text: t }, parsers); return p && [p.direction, p.amount]; };
  it.each([
    ['240 accredito «credited with»', 'Your account was credited with 120.00 EUR from Aurora Services.', ['income', 120]],
    ['240 controllo «You received»', 'You received 120.00 EUR from Aurora Services.', ['income', 120]],
    ['241 promemoria della password in fondo', 'Your card payment of 40.00 EUR at Carrefour was completed. Never share your password with anyone.', ['expense', 40]],
    ['241 controllo: codice di verifica', 'Verification code for a proposed payment of 40.00 EUR at Carrefour.', null],
    ['242 lordo, sconto, totale', 'Pagamento con carta presso Carrefour. Importo lordo: 120,00 EUR. Sconto: 20,00 EUR. Totale addebitato sulla tua carta: 100,00 EUR.', ['expense', 100]],
    ['242 totale per primo', 'Pagamento con carta presso Carrefour. Totale addebitato sulla tua carta: 100,00 EUR. Importo lordo: 120,00 EUR. Sconto: 20,00 EUR.', ['expense', 100]],
    ['243 rifiutato, anche con un lettore salvato', 'Card payment declined: 40.00 EUR at Carrefour. No funds were withdrawn.', null],
    ['297 annullato', 'Card payment of 80.00 EUR at Tech Store was cancelled. Your card was not charged.', null],
    ['297 da approvare', 'Card payment of 80.00 EUR at Tech Store requires your approval. No money has been taken.', null],
    ['297 rimborso in attesa', 'Your refund of 30.00 EUR from Tech Store is pending.', null],
    ['298 «Salary» nel nome del negozio', 'Hai pagato 24,00 EUR presso Salary Man Ramen', ['expense', 24]],
    ['298 controllo: stipendio vero', 'Salary received 1,500.00 EUR from ACME', ['income', 1500]],
    ['299 promemoria OTP in fondo', 'Hai pagato 40,00 EUR presso Libreria Aurora. Non condividere mai il tuo OTP.', ['expense', 40]],
    ['299 controllo: solo codice OTP', 'Il tuo codice OTP è 123456 per autorizzare un pagamento di 40,00 EUR presso Libreria Aurora.', null],
    // Avvisi di prezzo delle app di crypto e borsa (3 dic 2026): la quotazione non è una spesa.
    ['prezzo BTC sotto', 'BTC drops below $56,000📉\nBTC drops below $56,000📉\n\nCheck it out now', null],
    ['prezzo ETH sotto', 'ETH drops below $1,600 📉 Check it out now', null],
    ['prezzo sopra', 'Bitcoin rises above 60,000 USD 📈', null],
    ['prezzo in percentuale', 'SOL is down 8.5% in 24h, now $140.20', null],
    ['prezzo in italiano', 'Bitcoin scende sotto 55.000 $', null],
    ['prezzo in indonesiano', 'BTC turun di bawah Rp 900.000.000', null],
    ['controllo: acquisto di crypto', 'You paid 50.00 EUR to Binance for BTC. BTC price dropped below 56,000.', ['expense', 50]],
  ] as Array<[string, string, unknown]>)('%s', (_n, text, want) => {
    const parser = { id: 'p', name: 'Banco Aurora', app: 'Banco Aurora', pattern: '(?<amount>\\d+\\.\\d{2}) (?<currency>EUR) at (?<merchant>\\w+)', flags: 'i', direction: 'expense', default_currency: null };
    expect(read(text)).toEqual(want);
    if (_n.startsWith('243')) expect(read(text, [parser])).toBeNull();
  });
});

describe('quarta verifica: avviso del budget (caso 259)', () => {
  it.each([
    // speso, stanziato → avviso atteso (null = nessuno)
    [99_600, 100_000, { pct: 99, over: false }],
    [100_000, 100_000, { pct: 99, over: false }], // speso tutto ma non oltre: «al 99%», non «superato»
    [100_400, 100_000, { pct: 100, over: true }],
    [79_999, 100_000, null],
  ])('speso %i su %i', async (spent, amount, want) => {
    const { budgetAlert } = await import('../shared/insights');
    const a = budgetAlert('*', spent, amount, amount - spent, '2026-12');
    if (!want) return expect(a).toBeNull();
    expect(a?.pct).toBe(want.pct);
    expect(a?.id.endsWith(want.over ? ':100' : ':80')).toBe(true);
  });
});

describe('quarta verifica: ricorrenza scartata a cavallo della mezzanotte (caso 248, corretto da 5b5187b)', () => {
  // Scartata alle 00:30 di Bali (16:30 UTC del giorno prima) e alle 07:30 di Bali (stesso giorno anche in UTC):
  // l'ultimo pagamento di oggi non la fa tornare fra le proposte.
  it.each(['2026-11-30T16:30:00Z', '2026-11-30T23:59:00Z', '2026-12-01T00:00:00Z', '2026-12-01T07:30:00Z'])('scartata alle %s UTC', async (at) => {
    const { recurringView } = await import('../shared/recurring');
    const occ = (day: string) => ({ merchant: 'Palestra', day, amount_eur: -30_000, category_id: null });
    const rows = [occ('2026-09-01'), occ('2026-10-01'), occ('2026-11-01'), occ('2026-12-01')];
    const saved = [{ id: 'r1', merchant: 'Palestra', category_id: null, amount_eur: -30_000, period: 'month' as const, every: 1, status: 'dismissed', last_date: null, auto_add: 0, account_id: null, amount: null, currency: null, updated_at: at }];
    const v = recurringView(saved, rows, rows, '2026-12-01');
    expect(v.suggestions.map((s: any) => s.merchant)).not.toContain('Palestra');
    expect(v.dismissed).toBe(1);
  });
});

describe('pagina Abbonamenti: stato, totali, rinnovi con un nome diverso', () => {
  type Saved = import('../shared/recurring').SavedRecurring;
  const sub = (o: Partial<Saved> = {}): Saved => ({ id: 'r1', merchant: 'Netflix', category_id: null, amount_eur: -12_000, period: 'month', every: 1, status: 'confirmed',
    last_date: null, auto_add: 0, account_id: null, amount: null, currency: null, ...o });
  const pay = (id: string, day: string, eur = 12_000, o: Record<string, unknown> = {}) => ({ id, merchant: 'Netflix', day, amount_eur: -eur, category_id: null, source: 'capture', ...o });
  const today = '2026-12-10';
  // Ogni riga: abbonamento, pagamenti, stato atteso, id dell'ultimo pagamento, registrato da Ledgy.
  it.each([
    ['pagata questo mese con la carta', sub(), [pay('a', '2026-11-05'), pay('b', '2026-12-05')], 'paid', 'b', false],
    ['in attesa: data passata da poco', sub(), [pay('a', '2026-10-08'), pay('b', '2026-11-08')], 'due', 'b', false],
    ['mancante: data passata da più di qualche giorno', sub(), [pay('a', '2026-09-20'), pay('b', '2026-10-20')], 'late', 'b', false],
    ['mai pagata, prossima data scelta a mano', sub({ last_date: '2026-12-20' }), [], 'upcoming', null, false],
    ['registrata da Ledgy (PayPal)', sub({ auto_add: 1 }), [pay('a', '2026-12-01', 12_000, { source: 'recurring' })], 'paid', 'a', true],
  ] as Array<[string, Saved, any[], string, string | null, boolean]>)('%s', async (_n, saved, pays, state, lastId, auto) => {
    const { recurringView } = await import('../shared/recurring');
    const c = recurringView([saved], pays, pays, today).confirmed[0];
    expect({ state: c.state, last_id: c.last_id, last_auto: c.last_auto }).toEqual({ state, last_id: lastId, last_auto: auto });
  });

  it('totali al mese e all\'anno, e la rata di Ledgy sostituita dalla spesa vera', async () => {
    const { recurringView } = await import('../shared/recurring');
    const v = recurringView([sub(), sub({ id: 'r2', merchant: 'Dominio', amount_eur: -24_000, period: 'year' }), sub({ id: 'r3', merchant: 'Yoga', amount_eur: -10_000, period: 'week', every: 2 })],
      [], [], today, [{ external_id: 'rec:r1:2026-12-05', day: '2026-12-05' }, { external_id: 'rec:r1:2026-09-05', day: '2026-09-05' }, { external_id: 'rec:r2:2026-12-01', day: '2026-12-01' }]);
    expect(v.per_year).toBe(-(12_000 * 12 + 24_000 + 10_000 * 26));
    expect(v.confirmed.find((c) => c.id === 'r1')!.per_year).toBe(-144_000);
    // Solo le sostituzioni degli ultimi 60 giorni, di quell'abbonamento.
    expect(Object.fromEntries(v.confirmed.map((c) => [c.id, c.replaced]))).toEqual({ r1: '2026-12-05', r2: '2026-12-01', r3: null });
  });

  it('«È il rinnovo di Netflix?»: nome simile, importo simile, dopo l\'ultimo pagamento; non se già pagata o se hai detto no', async () => {
    const { recurringView } = await import('../shared/recurring');
    const near = pay('n1', '2026-12-06', 12_500, { merchant: 'NETFLIX.COM' });
    const rows = [pay('a', '2026-10-05'), pay('b', '2026-11-05'), near,
      pay('x1', '2026-12-07', 80_000, { merchant: 'NETFLIX.COM' }), // importo diverso: un'altra cosa
      pay('x2', '2026-12-07', 12_000, { merchant: 'Spotify' })]; // nome diverso
    const mine = rows.filter((r) => r.merchant === 'Netflix');
    expect(recurringView([sub()], rows, mine, today).checks).toEqual([
      { id: 'r1', merchant: 'Netflix', tx_id: 'n1', tx_merchant: 'NETFLIX.COM', day: '2026-12-06', amount_eur: -12_500, amount: null, currency: null },
    ]);
    // Già pagata questo mese con il nome giusto: nessuna domanda.
    const paid = [...mine, pay('c', '2026-12-05')];
    expect(recurringView([sub()], [...rows, pay('c', '2026-12-05')], paid, today).checks).toEqual([]);
    // Risposto «No».
    expect(recurringView([sub({ rejected_tx: '["n1"]' })], rows, mine, today).checks).toEqual([]);
    // Registrata da Ledgy il 5: la notifica vera col nome diverso del 6 va chiesta (così la copia si toglie).
    const auto = [...mine, pay('c', '2026-12-05', 12_000, { source: 'recurring' })];
    expect(recurringView([sub({ auto_add: 1 })], [...rows, auto[auto.length - 1]], auto, today).checks.map((c) => c.tx_id)).toEqual(['n1']);
  });
});

describe('riferimento della banca nella notifica (caso 289)', () => {
  it.each([
    ['289 rimborso che cita il pagamento', 'Refund of 30.00 EUR from Elettronica Sud. Original transaction ID 805300192745', null],
    ['289 controllo: ricevuta col suo riferimento', 'Payment of 80.00 EUR to Elettronica Sud. Transaction ID 805300192745', '805300192745'],
    // Audit Fable del 9 dic: il codice del cliente, del mandato, del conto o del telefono è uguale a ogni pagamento.
    ['F8 codice cliente', 'Pembayaran IndiHome Rp 385.000 berhasil. Ref pelanggan 122334455667', null],
    ['F8 mandato SDD', 'Addebito SDD 29,90 EUR Fastweb. Rif. mandato 0000123456789', null],
    ['F8 conto', 'Bonifico di 800,00 EUR eseguito. Riferimento conto IT60X0542811101000000123456', null],
    ['F8 telefono', 'Top up Rp 100.000 berhasil. Ref. no HP 0812-3456-7890', null],
  ])('%s', async (_n, text, want) => {
    const { bankReference } = await import('../shared/dedupe');
    expect(bankReference(text)).toBe(want);
  });
});

describe('sesta verifica: ricevute cinesi e indonesiane (casi 310, 311)', () => {
  it.each([
    ['310 saldo prima della spesa', '当前余额：800.00 CNY。消费金额：30.00 CNY。商户：天河便利店。', ['expense', 30]],
    ['310 spesa prima del saldo', '消费金额：30.00 CNY。当前余额：800.00 CNY。商户：天河便利店。', ['expense', 30]],
    ['310 controllo: senza saldo', '消费金额：30.00 CNY。商户：天河便利店。', ['expense', 30]],
    ['311 promemoria «masuk ke aplikasi» in fondo', 'Pembayaran berhasil. Anda bayar 125.000 IDR di Toko Pagi. Masuk ke aplikasi untuk melihat detail transaksi.', ['expense', 125000]],
    ['311 controllo: accredito vero', 'Dana masuk 125.000 IDR dari Nadia.', ['income', 125000]],
  ] as Array<[string, string, unknown]>)('%s', (_n, text, want) => {
    const p = parseNotification({ title: 'Banca di prova', text }, []);
    expect(p && [p.direction, p.amount]).toEqual(want);
  });
});

describe('coda del comando v8 e macro formato 2 (appendice iPhone, Android)', () => {
  it('ogni spesa tiene il suo testo; una senza codice prende un codice stabile; i pezzi senza testo sono illeggibili', async () => {
    const { splitShortcutQueue } = await import('../shared/shortcutQueue');
    const a = '\nledgy-q1\nA-1\n2026-12-01T10:00:00+08:00\nBanca\nPagati 15,00 EUR a Bar\n';
    const b = '\nledgy-q1\n\n2026-12-01T10:05:00+08:00\nBanca\nPagati 9,00 EUR a Edicola\n';
    const rotto = '\nledgy-q1\nC-3\n2026-12-01T10:06:00+08:00\nBanca\n';
    const r = splitShortcutQueue(`=====LEDGY=====${a}=====LEDGY=====${b}=====LEDGY=====${rotto}`);
    expect(r.items.map((x) => [x.ref, x.raw])).toEqual([['A-1', a], [expect.stringMatching(/^auto-/), b]]);
    expect(splitShortcutQueue(`=====LEDGY=====${b}`).items[0].ref).toBe(r.items[1].ref);
    expect(r.broken).toEqual([rotto]);
  });
  it('macro formato 2: codice e ora letti; un testo magico non sostituito si ignora', async () => {
    const { parseMacroBody } = await import('../shared/macrodroid');
    expect(parseMacroBody('ledgy-md2\ncom.bank\nBanca\nR-1\n2026-12-01T10:00:00+08:00\nPaid 5 EUR\nat Bar')).toEqual({
      app: 'com.bank', title: 'Banca', text: 'Paid 5 EUR\nat Bar', source: 'macrodroid', ref: 'R-1', posted_at: '2026-12-01T10:00:00+08:00',
    });
    expect(parseMacroBody('ledgy-md2\ncom.bank\nBanca\n{system_time}\n[time]\nPaid 5 EUR')).toEqual({ app: 'com.bank', title: 'Banca', text: 'Paid 5 EUR', source: 'macrodroid' });
  });
});

describe('budget con riporto nell’anno e budget annuali di categoria (8 dic 2026)', () => {
  const row = (extra: Record<string, unknown> = {}) => ({ category_id: '*', amount: 4_000_000, rollover_from: '2026-01', ...extra });
  // Somme delle spese: `m` nel mese, `b` nei mesi prima dall'inizio del riporto (negative = uscite).
  const sums = (m: number, b: number) => [{ category_id: 'c', m: -m, y: -m - b, b: -b, mm: 0, bm: 0, ym: 0 }];
  it.each([
    // mese, riga, speso nel mese, speso prima → disponibile del mese, riporto, residuo dell'anno
    ['primo mese: solo l’importo', '2026-01', row(), 2_000_000, 0, 4_000_000, 0, 46_000_000],
    ['l’avanzo passa al mese dopo', '2026-02', row(), 1_000_000, 2_000_000, 6_000_000, 2_000_000, 45_000_000],
    ['lo sforamento si toglie', '2026-02', row(), 0, 5_000_000, 3_000_000, -1_000_000, 43_000_000],
    ['il disponibile può finire sotto zero', '2026-03', row(), 500_000, 13_000_000, -1_000_000, -5_000_000, 34_500_000],
    ['a gennaio si riparte da zero', '2027-01', row(), 0, 0, 4_000_000, 0, 48_000_000],
    ['inizio a metà anno: l’anno è da lì a dicembre', '2026-08', row({ rollover_from: '2026-06' }), 0, 6_000_000, 6_000_000, 2_000_000, 22_000_000],
    ['riporto iniziale salvato, solo nel primo anno', '2026-07', row({ rollover_from: '2026-06', rollover_carry: 3_000_000 }), 0, 1_000_000, 10_000_000, 6_000_000, 30_000_000],
    ['l’anno dopo il riporto iniziale non conta più', '2027-02', row({ rollover_from: '2026-06', rollover_carry: 3_000_000 }), 0, 1_000_000, 7_000_000, 3_000_000, 47_000_000],
  ])('%s', async (_name, month, r, spent, before, amount, carried, yearLeft) => {
    const { computeBudget } = await import('../shared/budget');
    const v = computeBudget(month, `${month}-10`, [r], sums(spent, before), [], null);
    expect(v.total).toMatchObject({ amount, spent, left: amount - spent });
    expect(v.total!.rollover).toMatchObject({ carried, year: { left: yearLeft } });
  });
  it('prima del mese di inizio e con la percentuale il riporto non vale', async () => {
    const { budgetRanges, computeBudget } = await import('../shared/budget');
    expect(computeBudget('2025-12', '2025-12-10', [row()], sums(1_000_000, 0), [], null).total).toMatchObject({ amount: 4_000_000, rollover: null });
    const pct = [row({ amount: 0, percent: 2000 })];
    expect(computeBudget('2026-03', '2026-03-10', pct, sums(0, 9_000_000), [], { income: 1_000_000, missing: 0 }).total).toMatchObject({ amount: 200_000, rollover: null });
    // Le spese si leggono dal primo mese che serve: l'inizio del riporto, gennaio con un budget annuale, altrimenti il mese.
    expect(budgetRanges('2026-08', [row({ rollover_from: '2026-06' })]).lo).toBe('2026-06-01');
    expect(budgetRanges('2026-08', [row({ rollover_from: '2026-06' }), { category_id: 'c', amount: 1, period: 'year' }]).lo).toBe('2026-01-01');
    expect(budgetRanges('2026-08', pct).lo).toBe('2026-08-01');
  });
  it('un budget annuale conta da gennaio, resta fuori dai ritagli del mese e ha il suo avviso', async () => {
    const { computeBudget } = await import('../shared/budget');
    const { budgetAlerts } = await import('../shared/insights');
    const rows = [{ category_id: '*', amount: 1_000_000 }, { category_id: 'tech', amount: 2_000_000, period: 'year' }, { category_id: 'food', amount: 300_000 }];
    const s = [{ category_id: 'tech', m: -100_000, y: -1_500_000, b: 0, mm: 0, bm: 0, ym: 0 }, { category_id: 'phones', m: -200_000, y: -200_000, b: 0, mm: 0, bm: 0, ym: 0 },
      { category_id: 'food', m: -50_000, y: -900_000, b: 0, mm: 0, bm: 0, ym: 0 }];
    const v = computeBudget('2026-12', '2026-12-08', rows, s, [{ id: 'phones', parent_id: 'tech' }], null);
    expect(v.yearly).toEqual([{ category_id: 'tech', amount: 2_000_000, spent: 1_700_000, left: 300_000, pct: 85 }]);
    // R1 (20 dic 2026): una spesa senza cambio dei mesi prima non sta nel conto del mese; il budget dell'anno la segnala.
    const partial = computeBudget('2026-12', '2026-12-08', rows, [{ ...s[0], ym: 1 }, { ...s[1], ym: 2 }, s[2]], [{ id: 'phones', parent_id: 'tech' }], null);
    expect([partial.yearly[0].missing, partial.missing_fx, partial.categories[0].missing]).toEqual([3, 0, undefined]);
    expect(v.categories).toEqual([{ category_id: 'food', amount: 300_000, spent: 50_000, left: 250_000, pct: 17 }]);
    // L'annuale non è un ritaglio: «tutto il resto» toglie solo il cibo, e le spese contano comunque nel mese.
    expect(v.rest).toEqual({ amount: 700_000, spent: 300_000, left: 400_000 });
    expect(budgetAlerts(v, '2026-12-08')).toEqual([{ id: 'budget:tech:2026:80', kind: 'budget', amount: 300_000, category_id: 'tech', pct: 85, yearly: true }]);
    // Audit dell'11 dic 2026: un rimborso più grande delle spese dentro una categoria con budget resta suo. Prima
    // «tutto il resto» se lo prendeva (150.000 spesi invece di 200.000) e regalava 50 € di disponibile.
    const refund = computeBudget('2026-12', '2026-12-08', [{ category_id: '*', amount: 1_000_000 }, { category_id: 'food', amount: 300_000 }],
      [{ category_id: 'food', m: 50_000, y: 50_000, b: 0, mm: 0, bm: 0, ym: 0 }, { category_id: 'fun', m: -200_000, y: -200_000, b: 0, mm: 0, bm: 0, ym: 0 }], [], null);
    expect(refund.categories).toEqual([{ category_id: 'food', amount: 300_000, spent: 0, left: 300_000, pct: 0 }]);
    expect(refund.rest).toEqual({ amount: 700_000, spent: 200_000, left: 500_000 });
    // Audit del 12 dic 2026, secondo giro: lo speso in testa è la somma di quello che la ripartizione mostra (0 + 200
    // €), non il netto di tutte le categorie (150 €). Prima il rimborso del cibo scontava anche le spese delle altre.
    expect(refund.total).toMatchObject({ amount: 1_000_000, spent: 200_000, left: 800_000 });
    expect(refund.spent).toBe(200_000);
    // Disponibile già finito per gli sforamenti dei mesi prima: la prima spesa del mese è oltre.
    const over = computeBudget('2026-03', '2026-03-05', [row()], sums(10_000, 13_000_000), [], null);
    expect(budgetAlerts(over, '2026-03-05')).toEqual([{ id: 'budget:*:2026-03:100', kind: 'budget', amount: -1_010_000, category_id: '*', pct: 100 }]);
  });
});

describe('lettura generica: confronto fra quattro audit (8 dic 2026)', () => {
  const read = (t: string) => { const p = parseGeneric(t); return p && [p.direction, p.amount, p.currency, p.merchant]; };
  it.each([
    // U01a: «di» davanti all'importo non introduce il negozio.
    ['U01a «Pagamento di … presso»', 'Pagamento di 12,50 EUR con carta *1234 presso BAR ROMA', ['expense', 12.5, 'EUR', 'BAR ROMA']],
    ['U01a valuta prima', 'Autorizzato pagamento di EUR 45,00 presso AMAZON IT', ['expense', 45, 'EUR', 'AMAZON IT']],
    ['U01a «Acquisto di»', 'Acquisto di 8,90 EUR presso LIDL', ['expense', 8.9, 'EUR', 'LIDL']],
    ['U01a «Addebito di … da»', 'Addebito di 23,40 EUR da ENEL ENERGIA', ['expense', 23.4, 'EUR', 'ENEL ENERGIA']],
    ['U01a «Bonifico di … a»', 'Bonifico di 100,00 EUR a Mario Rossi eseguito', ['expense', 100, 'EUR', 'Mario Rossi']],
    ['U01a controllo: «di» indonesiano', 'Transaksi berhasil Rp 480.300 di TOKOPEDIA pada 15/11', ['expense', 480300, 'IDR', 'TOKOPEDIA']],
    // U01b: la parola di esito in fondo non fa parte del nome.
    ['U01b berhasil', 'Pembayaran Rp 55.000 ke WARUNG MADE berhasil', ['expense', 55000, 'IDR', 'WARUNG MADE']],
    ['U01b successful', 'Payment of IDR 20.000 to GOJEK successful', ['expense', 20000, 'IDR', 'GOJEK']],
    ['U01b was successful', 'Payment of USD 12.50 at STARBUCKS was successful', ['expense', 12.5, 'USD', 'STARBUCKS']],
    ['U01b approved', 'Payment of €12,50 at Bar Roma approved', ['expense', 12.5, 'EUR', 'Bar Roma']],
    ['U01b accepted', 'Card payment of 80.00 EUR at Tech Store accepted. RRN 805300192745', ['expense', 80, 'EUR', 'Tech Store']],
    ['U01b confirmed', 'Card payment of 80.00 EUR at Tech Store confirmed', ['expense', 80, 'EUR', 'Tech Store']],
    ['U01b disetujui', 'Pembayaran Rp 55.000 ke WARUNG MADE disetujui', ['expense', 55000, 'IDR', 'WARUNG MADE']],
    ['U01b selesai', 'Transaksi Rp 55.000 di WARUNG MADE selesai', ['expense', 55000, 'IDR', 'WARUNG MADE']],
    ['U01b accettato', 'Pagamento di 12,50 EUR presso BAR ROMA accettato', ['expense', 12.5, 'EUR', 'BAR ROMA']],
    // Audit del 19 dic 2026: anche lo stato provvisorio, che arriva prima della ricevuta definitiva con lo stesso RRN.
    ['U01b pending', 'Card payment of 80.00 EUR at Tech Store pending. RRN 805300192745', ['expense', 80, 'EUR', 'Tech Store']],
    ['U01b processing', 'Card payment of 80.00 EUR at Tech Store processing. RRN 805300192745', ['expense', 80, 'EUR', 'Tech Store']],
    ['U01b authorised', 'Card payment of 80.00 EUR at Tech Store authorised', ['expense', 80, 'EUR', 'Tech Store']],
    ['U01b in corso', 'Pagamento di 12,50 EUR presso BAR ROMA in corso', ['expense', 12.5, 'EUR', 'BAR ROMA']],
    ['U01b diproses', 'Pembayaran Rp 55.000 ke WARUNG MADE diproses', ['expense', 55000, 'IDR', 'WARUNG MADE']],
    ['U01b controllo: «Processing» dentro il nome', 'Paid USD 9.00 at Processing Lab Bali', ['expense', 9, 'USD', 'Processing Lab Bali']],
    // U02: suffissi indonesiani attaccati o subito dopo il numero.
    ['U02 rb', 'Bayar Rp50rb ke Warung Bu Sri', ['expense', 50000, 'IDR', 'Warung Bu Sri']],
    ['U02 jt', 'Transfer Rp 1,2jt ke Budi', ['expense', 1200000, 'IDR', 'Budi']],
    ['U02 k', 'Kamu bayar Rp 15k di Kopi', ['expense', 15000, 'IDR', 'Kopi']],
    ['U02 ribu', 'Bayar Rp 20 ribu ke Pak Made', ['expense', 20000, 'IDR', 'Pak Made']],
    ['U02 controllo: «k» di una parola', 'You spent 12 USD at Kfc', ['expense', 12, 'USD', 'Kfc']],
    // U03: «Saldo Anda Rp X» è il saldo.
    ['U03 saldo anda', 'Saldo Anda Rp 5.000.000. Pembayaran Rp 50.000 ke Indomaret', ['expense', 50000, 'IDR', 'Indomaret']],
    ['U03 balance is', 'Your balance is EUR 900,00. Payment of EUR 12,00 at Coop', ['expense', 12, 'EUR', 'Coop']],
    // U10: storni e «terima» sono entrate.
    ['U10 storno', 'Storno di 15,00 EUR da Amazon', ['income', 15, 'EUR', 'Amazon']],
    ['U10 terima', 'Kamu terima Rp 20.000 dari Sari', ['income', 20000, 'IDR', 'Sari']],
    // U11: «+» davanti all'importo vale entrata, «dari» introduce chi manda.
    ['U11 + e dari', '+Rp 50.000 dari BUDI', ['income', 50000, 'IDR', 'BUDI']],
    ['U11 + inglese', 'Revolut: +€25.00 from John', ['income', 25, 'EUR', 'John']],
    ['U11 controllo: «dari» è il conto di partenza', 'Pembayaran Rp 75.000 dari rekening 1234 ke TOKO ABC berhasil', ['expense', 75000, 'IDR', 'TOKO ABC']],
    // U12: la commissione scritta prima non è l'importo.
    ['U12 biaya admin', 'Biaya admin Rp 6.500 untuk transfer Rp 500.000 ke BUDI', ['expense', 500000, 'IDR', 'BUDI']],
    ['U12 fee', 'Fee EUR 1,50 for payment of EUR 40,00 at Coop', ['expense', 40, 'EUR', 'Coop']],
    ['U12 controllo: «fee» dentro «Coffee»', 'Coffee Rp 25.000 at Kopi Kenangan, tip Rp 5.000', ['expense', 25000, 'IDR', 'Kopi Kenangan']],
    ['U01b controllo: «is» fa parte del nome', 'Paid USD 9.00 at THIS IS', ['expense', 9, 'USD', 'THIS IS']],
  ] as Array<[string, string, unknown]>)('%s', (_n, text, want) => {
    expect(read(text)).toEqual(want);
  });
});

describe('lettura generica: audit Fable medio del 9 dic 2026', () => {
  const read = (t: string, title = '') => { const p = parseNotification({ app: 'x', title, text: t }, []); return p && [p.direction, p.amount, p.currency, p.merchant]; };
  it.each([
    // F1: il numero subito prima di «Rp 50.000» o «EUR 20,00» è un'ora, una data, una carta o un codice.
    ['F1 ora prima di Rp', 'Transaksi 08/12/26 10:35 Rp 50.000 di ALFAMART', '', ['expense', 50000, 'IDR', 'ALFAMART']],
    ['F1 carta prima di EUR', 'Carta 1234 EUR 20,00 presso LIDL', '', ['expense', 20, 'EUR', 'LIDL']],
    ['F1 anno prima di EUR', '08/12/2026 EUR 20,00 presso LIDL', '', ['expense', 20, 'EUR', 'LIDL']],
    ['F1 numero del titolo', 'EUR 20,00 presso LIDL', 'Visa •••• 1234', ['expense', 20, 'EUR', 'LIDL']],
    ['F1 controllo: «12,50 EUR 3 articoli»', 'Paid 12,50 EUR 3 items at Bar', '', ['expense', 12.5, 'EUR', 'Bar']],
    // F2: lo spazio separa le migliaia solo davanti a tre cifre.
    ['F2 «$20 2 days»', 'Paid $20 2 days ago at LIDL', '', ['expense', 20, 'USD', 'LIDL']],
    ['F2 data dopo l’importo', 'Pagamento EUR 20,00 08/12/2026 presso LIDL', '', ['expense', 20, 'EUR', 'LIDL']],
    ['F2 telefono prima', 'Pembayaran ke 0812 3456 7890 Rp 50.000 berhasil', '', ['expense', 50000, 'IDR', null]],
    ['F2 controllo: «1 234,50»', 'Hai pagato 1 234,50 EUR presso Lidl', '', ['expense', 1234.5, 'EUR', 'Lidl']],
    // F3: dopo Rp o € la parola in maiuscolo è il negozio; codici-parola e PLN in indonesiano non battono un vero importo.
    ['F3 TOP UP', 'Rp 100.000 TOP UP GoPay berhasil', '', ['expense', 100000, 'IDR', 'TOP UP GoPay']],
    ['F3 PLN', 'Pembayaran PLN 532110987654 sebesar Rp 500.000 berhasil', '', ['expense', 500000, 'IDR', 'PLN']],
    ['F3 € e AMD', 'You paid €9.00 AMD Store', '', ['expense', 9, 'EUR', 'AMD Store']],
    ['F3 TOP 10', 'TOP 10 deals! Paid Rp 50.000 at Shopee', '', ['expense', 50000, 'IDR', 'Shopee']],
    // F4: nome del negozio.
    ['F4 «a purchase of»', 'You made a purchase of $20.00 at Target', '', ['expense', 20, 'USD', 'Target']],
    ['F4 «pakai»', 'Kamu bayar Rp35.000 ke KOPI KENANGAN pakai Kartu Jago', '', ['expense', 35000, 'IDR', 'KOPI KENANGAN']],
    ['F4 saldo dopo «·»', 'Paid €12.50 at Lidl · Balance €1,203.44', '', ['expense', 12.5, 'EUR', 'Lidl']],
    ['F4 data e Ref', 'Pemb. QRIS Rp50.000 ke WARUNG MADE 08/12 14:22 Ref 512345678901', '', ['expense', 50000, 'IDR', 'WARUNG MADE']],
    ['F4 «in data»', 'Hai pagato 12,50 € presso Lidl in data 08/12/2026', '', ['expense', 12.5, 'EUR', 'Lidl']],
    // F5: non pagati, in lavorazione, scadenze; e una parola di rifiuto in un'altra frase non toglie un pagamento fatto.
    ['F5 «tidak berhasil»', 'Transaksi Rp 50.000 di Indomaret tidak berhasil', '', null],
    ['F5 fondi insufficienti', 'Insufficient funds: payment of €12.00 at Lidl could not be completed', '', null],
    ['F5 in lavorazione', 'Pembayaran Anda sebesar Rp 150.000 sedang diproses', '', null],
    ['F5 scadenza', 'Tagihan kartu kredit Anda Rp 2.500.000 jatuh tempo 15/12', '', null],
    ['F5 rinnovo', 'Reminder: your subscription of €9.99 renews tomorrow', '', null],
    ['F5 avviso in un’altra frase', 'Transaksi Rp 50.000 di ALFAMART berhasil. Jika transaksi gagal, dana akan dikembalikan', '', ['expense', 50000, 'IDR', 'ALFAMART']],
    ['F5 negozio col nome «Failed»', 'You paid $25.00 at Failed State Brewing', '', ['expense', 25, 'USD', 'Failed State Brewing']],
    ['F5 controllo: rifiuto e importo in frasi diverse', 'Transaction declined.\nAmount: EUR 20.00 at Lidl', '', null],
    // F6: verso.
    ['F6 rimborsato', 'Your payment of 30 EUR to Mario was refunded', '', ['income', 30, 'EUR', 'Mario']],
    ['F6 «in entrata»', 'Bonifico in entrata di 1.500,00 EUR da ACME SRL', '', ['income', 1500, 'EUR', 'ACME SRL']],
    // Audit dell'11 dic 2026: un blocco temporaneo sulla carta (albergo, noleggio) non è una spesa, l'addebito vero
    // arriva dopo con la sua notifica; e l'importo dopo un «=» è il totale, non il prezzo del singolo pezzo.
    ['11 dic pre-autorizzazione', 'Pre-authorisation of EUR 150,00 at Hotel Luna', '', null],
    ['11 dic pre-autorizzazione in italiano', 'Pre-autorizzazione di 150,00 EUR presso Hotel Luna', '', null],
    ['11 dic blocco dell’importo', 'Authorization hold of USD 60.00 at Hertz', '', null],
    ['11 dic «Pending:» in testa', 'Pending: EUR 25,00 at Hotel Luna', '', null],
    ['11 dic controllo: il blocco citato dopo non toglie il pagamento', 'You paid EUR 25,00 at Hotel Luna. The authorization hold was released.', '', ['expense', 25, 'EUR', 'Hotel Luna']],
    ['11 dic totale dopo l’uguale', '2 x Rp 25.000 = Rp 50.000 at Warung Sari', '', ['expense', 50000, 'IDR', 'Warung Sari']],
    ['11 dic controllo: un codice con «=» non è un totale', 'Pagamento ref=12345 di 30,00 EUR presso LIDL', '', ['expense', 30, 'EUR', 'LIDL']],
    // Secondo giro dell'11 dic: il solo «=» non fa un totale. Il saldo e il tasso di cambio ne hanno uno e non sono
    // l'importo della spesa; un addebito «pre-authorized … processed» è invece un pagamento vero.
    ['11 dic/2 saldo dopo l’uguale', 'Transaksi Rp 75.000 di ALFAMART. Saldo = Rp 1.250.000', '', ['expense', 75000, 'IDR', 'ALFAMART']],
    ['11 dic/2 cambio dopo l’uguale', 'Pembayaran USD 9.99 ke NETFLIX berhasil. Kurs: 1 USD = IDR 16.100', '', ['expense', 9.99, 'USD', 'NETFLIX']],
    ['11 dic/2 cambio in italiano', 'Pagamento di USD 50,00 presso AMAZON. Tasso di cambio 1 EUR = 1,08 USD', '', ['expense', 50, 'USD', 'AMAZON']],
    ['11 dic/2 addebito pre-autorizzato eseguito', 'Pre-authorized payment of EUR 29,00 to PALESTRA processed', '', ['expense', 29, 'EUR', 'PALESTRA']],
    // 12 dic: fra più importi vale quello della frase che dice che il pagamento è avvenuto. Saldi, limiti, tassi di
    // cambio, promozioni e voucher stanno in un'altra frase; allungare le liste di parole curava il singolo caso.
    ['12 dic saldo in un’altra frase', 'Saldo rekening Rp 1.000.000\nPembayaran Rp 35.000 di WARUNG berhasil', '', ['expense', 35000, 'IDR', 'WARUNG']],
    ['12 dic limite della carta', 'Sisa limit kartu kredit Rp 9.750.000. Transaksi Rp 250.000 di SOGO berhasil.', '', ['expense', 250000, 'IDR', 'SOGO']],
    ['12 dic cambio prima del pagamento', 'Kurs 1 USD = Rp 16.300. Pembayaran Rp 150.000 di TOKO ABC berhasil.', '', ['expense', 150000, 'IDR', 'TOKO ABC']],
    ['12 dic cambio prima, in inglese', '1 USD = 0.92 EUR. Card payment of €18.40 at CARREFOUR', '', ['expense', 18.4, 'EUR', 'CARREFOUR']],
    ['12 dic promozione prima', 'Promo hingga Rp 30.000! Pembayaran Rp 45.000 di GOFOOD berhasil.', '', ['expense', 45000, 'IDR', 'GOFOOD']],
    ['12 dic cashback «hingga»', 'Dapatkan cashback hingga Rp 25.000. Transaksi Rp 120.000 di ALFAMART berhasil.', '', ['expense', 120000, 'IDR', 'ALFAMART']],
    ['12 dic/2 tetto con parola di pagamento nella stessa frase', 'Dapatkan cashback hingga Rp 25.000 untuk transaksi berikutnya! Pembayaran Rp 45.000 berhasil di GOFOOD.', '', ['expense', 45000, 'IDR', 'GOFOOD']],
    ['12 dic/2 tetto in inglese', 'Earn up to $10 on your next transaction. Payment of $32.00 at SHELL completed.', '', ['expense', 32, 'USD', 'SHELL']],
    ['12 dic voucher usato', 'Voucher Rp 15.000 dipakai. Pembayaran Rp 85.000 di TOKOPEDIA berhasil.', '', ['expense', 85000, 'IDR', 'TOKOPEDIA']],
    ['12 dic commissione con una parola in mezzo', 'Biaya layanan Rp 2.000. Pembayaran Rp 48.000 di GOFOOD berhasil.', '', ['expense', 48000, 'IDR', 'GOFOOD']],
    ['12 dic minimo di spesa, stessa parola di pagamento', 'Minimal transaksi Rp 100.000 untuk promo. Pembayaran Rp 150.000 di GRAB berhasil.', '', ['expense', 150000, 'IDR', 'GRAB']],
    ['12 dic controllo: commissione e pagamento già giusti', 'Admin fee $0.50. Payment of $25.00 at SHOP', '', ['expense', 25, 'USD', 'SHOP']],
    ['12 dic controllo: sconto nella stessa frase del totale', 'Hai pagato 35,00 EUR presso LIDL (sconto 5,00 EUR)', '', ['expense', 35, 'EUR', 'LIDL']],
    // Audit del 12 dic di Codex (T4): la frase che parla del beneficiario non decide il verso del pagamento. «Il
    // destinatario ha ricevuto» portava il saldo da −28,50 € a +28,50 €.
    ['T4 destinatario in italiano', 'Hai inviato 28,50 EUR a Marco. Il destinatario ha ricevuto il pagamento.', '', ['expense', 28.5, 'EUR', 'Marco']],
    ['T4 recipient in inglese', 'You sent EUR 28.50 to Marco. The recipient has received the payment.', '', ['expense', 28.5, 'EUR', 'Marco']],
    ['T4 penerima in indonesiano', 'Anda mengirim Rp 28.500 ke Marco. Penerima telah menerima dana.', '', ['expense', 28500, 'IDR', 'Marco']],
    ['T4 收款账户 in cinese', '支付成功：28.50 CNY。收款账户：广州便利店。', '', ['expense', 28.5, 'CNY', '收款账户：广州便利店']],
    ['T4 controllo: un vero accredito resta un’entrata', 'Hai ricevuto 28,50 EUR da Marco', '', ['income', 28.5, 'EUR', 'Marco']],
    // T5: «restituito» è un rimborso, cioè un'entrata, non una spesa.
    ['T5 restituito in italiano', 'Ti abbiamo restituito 28,50 EUR per il pagamento presso Bar Cedro.', '', ['income', 28.5, 'EUR', 'Bar Cedro']],
    ['T5 returned in inglese', 'We returned EUR 28.50 to your card.', '', ['income', 28.5, 'EUR', 'We returned']],
    ['T5 dikembalikan in indonesiano', 'Dana sebesar Rp28.500 telah dikembalikan ke saldo Anda.', '', ['income', 28500, 'IDR', 'Dana telah dikembalikan']],
    // T6: un rimborso chiesto e ancora in lavorazione, o fallito, non è un accredito.
    ['T6 rimborso in lavorazione', 'Your refund of EUR 28.50 is being processed.', '', null],
    ['T6 richiesta in lavorazione in italiano', 'Hai richiesto un rimborso di 28,50 EUR. La richiesta è in lavorazione.', '', null],
    ['T6 rimborso fallito in cinese', '退款失败：28.50 CNY。', '', null],
    ['T6 controllo: rimborso completato', 'Your refund of EUR 28.50 is complete.', '', ['income', 28.5, 'EUR', 'refund is complete']],
  ] as Array<[string, string, string, unknown]>)('%s', (_n, text, title, want) => {
    expect(read(text, title)).toEqual(want);
  });
  it('F7 un negozio che non è un testo (dal telefono) non blocca la lettura', () => {
    expect(parseFromHint('Totale 5 EUR', { amount: 5, currency: 'EUR', merchant: 7 as unknown as string })?.merchant).toBeNull();
  });
});

describe('copia sul telefono: stessi controlli del server (U19, U09)', () => {
  it.each([
    ['CAFFE ROMA', 'caffe roma', true],
    ['CAFFÈ ROMA', 'Caffè Roma', false],
    ['Caffè Roma', 'CAFFè ROMA', true],
  ])('U09 negozi confrontati come COLLATE NOCASE: %s = %s → %s', async (a, b, want) => {
    const { nocaseKey } = await import('../shared/text');
    expect(nocaseKey(a) === nocaseKey(b)).toBe(want);
  });
  it.each(['2026-13', '2026-00', '1999-12'])('budget con il mese %s: vale il mese di oggi, come sul server', async (month) => {
    const { LocalDb } = await import('../shared/local');
    const db = new LocalDb({ cursor: 0, tables: {}, extras: { user_id: 'u', today: '2026-12-08', rates: {}, devices: [], settings: { timezone: 'Asia/Makassar' }, account: { email: null } } });
    expect((db.get(`/budgets?month=${month}&today=2026-12-08`) as { month: string }).month).toBe('2026-12');
  });
  // A4/A12: con una data che non è un giorno la copia non risponde (decide il server, 400) invece di confrontare testi.
  it.each(['/stats/fees?from=abc&to=2026-12-31', '/stats?from=2026-12-01&to=2026-02-31', '/transactions?country=ID&from=boh'])('copia sul telefono: %s va al server', async (path) => {
    const { LocalDb } = await import('../shared/local');
    const db = new LocalDb({ cursor: 0, tables: {}, extras: { user_id: 'u', today: '2026-12-08', rates: {}, devices: [], settings: { timezone: 'Asia/Makassar' }, account: { email: null } } });
    expect(db.get(path)).toBeUndefined();
  });
});

describe('audit Fable medio del 9 dic 2026', () => {
  // F1: una data dopo «Rif.» («Rif. operazione del 09-12-2026») diventava il riferimento della banca: il secondo
  // pagamento uguale dello stesso giorno era scartato come reinvio.
  it.each([
    ['data italiana', 'Pagamento di 3,00 EUR presso BAR SPORT. Rif. operazione del 09-12-2026', null],
    ['data ISO', 'Payment of 3.00 EUR at BAR SPORT. Ref date 2026-12-09', null],
    ['data e poi il codice vero', 'Pagamento di 3,00 EUR. Rif. del 09-12-2026 RRN 805300192745', '805300192745'],
    ['controllo: codice con trattini', 'Payment of 80.00 EUR. Ref: AB-123456-7', 'AB-123456-7'],
  ])('F1 riferimento della banca: %s', async (_n, text, want) => {
    const { bankReference } = await import('../shared/dedupe');
    expect(bankReference(text)).toBe(want);
  });

  // F4: il segno si decideva prima dell'arrotondamento: «−0,00 €» e «+0 Rp» per importi che a video sono zero.
  it.each([
    [-4, 'EUR', false, '0,00 €'],
    [-400, 'IDR', false, '0 Rp'],
    [4, 'EUR', true, '0,00 €'],
    [-5, 'EUR', false, '−0,01 €'],
  ])('F4 formatMoney(%i %s) senza segno sullo zero', (milli, cur, sign, want) => {
    expect(formatMoney(milli, cur, { sign })).toBe(want);
  });

  const read = (t: string) => { const p = parseGeneric(t); return p && [p.direction, p.amount, p.currency, p.merchant]; };
  it.each([
    // F6: «pakai/menggunakan <mezzo>» e «sul conto» restavano nel nome del negozio.
    ['F6 pakai', 'Kamu berhasil bayar Rp25.000 ke Warung Bu Made pakai GoPay', ['expense', 25000, 'IDR', 'Warung Bu Made']],
    ['F6 menggunakan', 'Pembayaran Rp 32.000 di KOPI KENANGAN menggunakan Kartu Debit', ['expense', 32000, 'IDR', 'KOPI KENANGAN']],
    ['F6 sul conto', 'Addebito di 9,99 € da SPOTIFY AB sul conto *9012', ['expense', 9.99, 'EUR', 'SPOTIFY AB']],
    ['F6 controllo: «sul» nel nome', 'Pagamento di 20,00 EUR presso BAR SUL MARE', ['expense', 20, 'EUR', 'BAR SUL MARE']],
    ['F6 tgl', 'm-BCA: Transaksi Debit Rp 150.000,00 di ALFAMART tgl 09/12', ['expense', 150000, 'IDR', 'ALFAMART']],
    // F12: il punto dentro il nome non lo taglia; il circuito della carta non è il negozio (Google Wallet).
    ['F12 punto nel nome', 'Hai pagato 9,99 € a Netflix.com', ['expense', 9.99, 'EUR', 'Netflix.com']],
    ['F12 punto e barra', 'Purchase of USD 12.34 at APPLE.COM/BILL. Thank you', ['expense', 12.34, 'USD', 'APPLE.COM/BILL']],
    ['F12 Google Wallet', 'Esselunga\n€ 23,40 con Visa ••1234', ['expense', 23.4, 'EUR', 'Esselunga']],
    // F16: le ultime cifre della carta seguite da «Rp» non sono l'importo; la data in fondo non è il nome.
    ['F16 carta prima dell’importo', 'BCA: Trx Kartu Debit 6019****1234 Rp500.000,00 di TOKO BUKU GRAMEDIA 09/12/26 14:32', ['expense', 500000, 'IDR', 'TOKO BUKU GRAMEDIA']],
    ['F16 «in data»', 'Spesa con carta ****1234 di EUR 42,10 presso AMAZON MKTP IT in data 09/12/2026', ['expense', 42.1, 'EUR', 'AMAZON MKTP IT']],
    ['F16 controllo: valuta dopo il numero', 'You spent 150,000 IDR at Circle K', ['expense', 150000, 'IDR', 'Circle K']],
    // F17: altre preposizioni italiane e indonesiane; «sent you» è un'entrata.
    ['F17 c/o', 'Pagamento POS di € 18,50 c/o TRATTORIA DA MARIO il 09/12 alle 13:05', ['expense', 18.5, 'EUR', 'TRATTORIA DA MARIO']],
    ['F17 a favore di', 'Addebito SDD di 29,99 EUR a favore di FASTWEB SPA', ['expense', 29.99, 'EUR', 'FASTWEB SPA']],
    ['F17 verso', 'Bonifico in uscita di 350,00 € verso Luca Bianchi', ['expense', 350, 'EUR', 'Luca Bianchi']],
    ['F17 a/n', 'Transfer ke BCA 1234567890 a/n MADE SURYA sebesar Rp 1.000.000 berhasil', ['expense', 1000000, 'IDR', 'MADE SURYA']],
    ['F17 A/c', '₹499 debited from A/c XX1234 to ZOMATO on 09-12-26. UPI Ref 434512345678', ['expense', 499, 'INR', 'ZOMATO']],
    ['F17 credited', 'Refund of Rp 150.000 from Tokopedia has been credited', ['income', 150000, 'IDR', 'Tokopedia']],
    ['F17 sent you', 'Marco sent you €35.00', ['income', 35, 'EUR', 'Marco']],
    // F7: «kepada» (a, in indonesiano) non era una preposizione.
    ['F7 kepada', 'Pembayaran QRIS sebesar Rp15.000 kepada BAKSO PAK DE berhasil', ['expense', 15000, 'IDR', 'BAKSO PAK DE']],
    // F8: nei bonifici il nome è dopo «a.n.» (atas nama), non il numero del conto.
    ['F8 a.n.', 'Transfer keluar Rp 500.000 ke rekening 1234567890 a.n. KADEK SUARTA berhasil', ['expense', 500000, 'IDR', 'KADEK SUARTA']],
    // F9: «A transaction of SGD 5.60 …» non è il negozio: vale «at 7-ELEVEN».
    ['F9 a transaction of', 'DBS: A transaction of SGD 5.60 was made with your DBS card ending 7788 on 09 Dec at 7-ELEVEN.', ['expense', 5.6, 'SGD', '7-ELEVEN']],
    // F10: un cashback che cita l'acquisto («dari transaksi di …») è un'entrata.
    ['F10 cashback da un acquisto', 'Cashback Rp 5.000 dari transaksi di Indomaret', ['income', 5000, 'IDR', 'Indomaret']],
    ['F10 cashback con l’importo dell’acquisto', 'Cashback Rp 2.500 dari pembayaran Rp 50.000 di Alfamart', ['income', 2500, 'IDR', 'Alfamart']],
    // F19: entrate lette come spese.
    ['F19 bonifico in entrata', 'Bonifico in entrata di 800,00 EUR da ACME SRL', ['income', 800, 'EUR', 'ACME SRL']],
    ['F19 pengembalian dana', 'Pengembalian dana Rp 89.000 dari Shopee berhasil', ['income', 89000, 'IDR', 'Shopee']],
    ['F19 gaji dikreditkan', 'Gaji bulan Desember Rp 12.000.000 telah dikreditkan', ['income', 12000000, 'IDR', null]],
    ['F19 nome prima dei due punti', 'Pagamento ricevuto da Mario: 30,00 €', ['income', 30, 'EUR', 'Mario']],
    // F20: notifiche in cinese di WeChat e Alipay: «￥» a tutta larghezza, yuan senza altre parole, «收入», «给».
    ['F20 ￥ di WeChat', '微信支付\n支付成功：￥28.00，商户：瑞幸咖啡', ['expense', 28, 'CNY', '瑞幸咖啡']],
    ['F20 给', '支付宝：你已成功付款128.00元给星巴克', ['expense', 128, 'CNY', '星巴克']],
    // F21: «from your card … at X»: il negozio è dopo «at».
    ['F21 your card', 'ADCB: AED 60.00 was debited from your card XXX1234 at ENOC 1055. Avl. Bal. AED 2,113.90', ['expense', 60, 'AED', 'ENOC 1055']],
    // F18: parole che non sono il negozio.
    ['F18 «di cui»', 'Hai pagato 12,00 € (di cui 2,00 € di mancia) presso Ristorante Roma', ['expense', 12, 'EUR', 'Ristorante Roma']],
    ['F18 saldo in fondo', 'Pembayaran Rp 35.000 berhasil. Saldo: Rp 1.215.000', ['expense', 35000, 'IDR', null]],
    ['F18 «al»', 'Speso 5 euro al Bar Italia', ['expense', 5, 'EUR', 'Bar Italia']],
    ['F10 controllo: cashback dentro un pagamento', 'Card payment 12.00 USD at Shop\nCashback: $0.04', ['expense', 12, 'USD', 'Shop']],
  ])('lettura generica: %s', (_n, text, want) => {
    expect(read(text)).toEqual(want);
  });

  it.each([
    ['yuan dal testo cinese', '退款成功：¥45.00已退回你的零钱', ['income', 45, 'CNY']],
    ['收入 è un’entrata', '您尾号8899的储蓄卡12月9日收入人民币5,000.00元，余额6,024.55元。', ['income', 5000, 'CNY']],
    ['controllo: yen in giapponese', 'お支払い ¥1,200 ファミリーマート', ['expense', 1200, 'JPY']],
  ])('F20 verso e valuta in cinese: %s', (_n, text, want) => {
    expect(read(text)?.slice(0, 3)).toEqual(want);
  });

  // F11: promemoria e pubblicità con un importo non sono pagamenti.
  it.each([
    ['bolletta in scadenza', 'Tagihan kartu kredit Anda Rp 3.450.000 jatuh tempo 15/12/2026'],
    ['saldo basso', 'Your GoPay balance is low: Rp 12.000'],
    ['pubblicità', 'Promo! Diskon 50% hingga Rp 30.000 di GoFood'],
  ])('F11 non è un pagamento: %s', (_n, text) => {
    expect(parseGeneric(text)).toBeNull();
  });
  // F15: un numero lunghissimo dopo la valuta diventava un movimento da centomila miliardi e rovinava i totali.
  it('F15 un importo oltre il massimo non è un pagamento', async () => {
    const { parseNotification } = await import('../shared/notification');
    expect(parseNotification({ text: 'Pagamento di 99999999999999 EUR presso BAR' }, [])).toBeNull();
    expect(parseNotification({ text: 'Pagamento di 9.999.999,00 EUR presso BAR' }, [])?.amount).toBe(9999999);
  });
  // La data in fondo al nome si cercava con due letture degli spazi di fila: con migliaia di spazi nel testo (il file
  // della coda del comando, caso 188) una sola notifica teneva occupato il server per dieci secondi.
  // D2 (PR 19, ripresa il 20 dic 2026): restava il nome letto una lettera per volta, con la parola che lo chiude cercata
  // ogni volta oltre tutti gli spazi rimasti (da 2 a 5 secondi con 20.000 spazi, tabulazioni o spazi non separabili). Il
  // tempo deve crescere come il testo: 20.000 spazi si leggono in un attimo.
  it.each([
    ['spazi e un punto', `Paid 5.00 USD at Negozio 7${' '.repeat(20_000)}.`, 'Negozio 7'],
    ['spazi in mezzo al nome', `Pagamento di 10,00 EUR presso BAR${' '.repeat(20_000)}X`, 'BAR X'],
    ['tabulazioni', `Paid €3 at X${'\t'.repeat(20_000)}Y`, 'X Y'],
    ['spazi non separabili', `Bayar Rp 5.000 ke TOKO${'\u00A0'.repeat(20_000)}Z`, 'TOKO Z'],
    ['spazi di più tipi prima di una parentesi', `Paid €3 at X${' \t\u00A0\u2009'.repeat(5_000)}Y(`, 'X Y'],
    // 30 dic 2026: qui il tempo cresceva col cubo della lunghezza (13 secondi con 4.000 caratteri).
    ['una parola lunghissima piena di punti', `Hai pagato 5,00 EUR ${'1.1,'.repeat(1_000)} Lidl`, null],
  ])('migliaia di spazi dopo il negozio non rallentano la lettura (%s)', async (_n, text, merchant) => {
    const { parseNotification } = await import('../shared/notification');
    const t = performance.now();
    const read = parseNotification({ text }, []);
    if (merchant) expect(read?.merchant).toBe(merchant);
    else expect(read?.amount).toBe(5);
    expect(performance.now() - t).toBeLessThan(1000);
  });
  it('F11 controllo: una bolletta pagata resta un pagamento', () => {
    expect(read('Pembayaran tagihan Rp 3.450.000 ke PLN berhasil')).toEqual(['expense', 3450000, 'IDR', 'PLN']);
  });
});

describe('ripartizione del reddito (9 dic 2026)', async () => {
  const { checkPlan, computeIncome, defaultPlan, incomeRange, parsePercent, readPlan, resolvePlan, splitTargets, DEFAULT_PCT } = await import('../shared/income');
  type Row = import('../shared/income').IncomeRow;
  type Tr = import('../shared/income').TransferRow;
  const E = 1000; // un euro in millesimi
  const cats = [
    { id: 'cat_home~u', parent_id: null, kind: 'expense', nature: 'must' },
    { id: 'cat_home_rent~u', parent_id: 'cat_home~u', kind: 'expense', nature: 'must' },
    { id: 'cat_home_internet~u', parent_id: 'cat_home~u', kind: 'expense', nature: 'need' },
    { id: 'cat_food~u', parent_id: null, kind: 'expense', nature: 'want' },
    { id: 'cat_food_groceries~u', parent_id: 'cat_food~u', kind: 'expense', nature: 'need' },
    { id: 'cat_food_restaurant~u', parent_id: 'cat_food~u', kind: 'expense', nature: 'want' },
    { id: 'cat_transport~u', parent_id: null, kind: 'expense', nature: 'need' },
    { id: 'cat_shopping~u', parent_id: null, kind: 'expense', nature: 'want' },
    { id: 'cat_invest~u', parent_id: null, kind: 'expense', nature: null },
    { id: 'cat_fin_atm~u', parent_id: null, kind: 'expense', nature: null },
    { id: 'cat_work~u', parent_id: null, kind: 'expense', nature: null },
    { id: 'cat_income~u', parent_id: null, kind: 'income', nature: null },
    { id: 'cat_income_salary~u', parent_id: 'cat_income~u', kind: 'income', nature: null },
    { id: 'cat_income_refund~u', parent_id: 'cat_income~u', kind: 'income', nature: null },
  ];
  const accounts = [{ id: 'main', type: 'general' }, { id: 'save', type: 'savings' }, { id: 'broker', type: 'investment' }];
  const plan = defaultPlan(cats, accounts);
  const row = (month: string, category_id: string | null, total: number, type = 'expense', extra: Partial<Row> = {}): Row =>
    ({ month, category_id, account_id: 'main', type, total, count: 1, missing: 0, review: 0, ...extra });
  const tr = (month: string, account_id: string, other: string | null, amount: number): Tr => ({ month, account_id, other, amount, amount_eur: amount, missing: 0 });
  const run = (from: string, to: string, today: string, rows: Row[], transfers: Tr[] = [], p = plan) =>
    computeIncome({ from, to, today, plan: p, saved: false, categories: cats, rows, transfers });
  const line = (s: { groups: Array<{ id: string }> }, id: string) => s.groups.find((g) => g.id === id) as any;

  // Il caso dell'esempio: 4.000 € di entrate, novembre chiuso.
  const nov: Row[] = [
    row('2026-11', 'cat_income_salary~u', 4000 * E, 'income'),
    row('2026-11', 'cat_home_rent~u', -1100 * E),
    row('2026-11', 'cat_food_groceries~u', -350 * E),
    row('2026-11', 'cat_transport~u', -450 * E),
    row('2026-11', 'cat_food_restaurant~u', -600 * E),
    row('2026-11', 'cat_shopping~u', -300 * E),
    row('2026-11', 'cat_invest~u', -500 * E),
  ];
  const novTr = [tr('2026-11', 'save', 'main', 300 * E), tr('2026-11', 'main', 'save', -300 * E)];

  it('piano consigliato: quote 25/10/10/25/10/20, figlie che seguono la madre, conti di Wallet già scelti', () => {
    expect(plan.pct).toEqual(DEFAULT_PCT);
    expect(plan.cats['cat_home~u']).toBe('home');
    expect(plan.cats['cat_home_internet~u']).toBeUndefined(); // segue Casa
    expect(plan.cats['cat_food_groceries~u']).toBe('food');
    expect(plan.cats['cat_food~u']).toBe('fun');
    expect(plan.cats['cat_transport~u']).toBe('ess');
    expect(plan.cats['cat_invest~u']).toBe('inv');
    expect(plan.cats['cat_fin_atm~u']).toBe('out');
    expect(plan.cats['cat_work~u']).toBeUndefined();
    expect(plan.income_off).toEqual(['cat_income_refund~u']);
    expect(plan.accounts).toEqual({ save: 'save', broker: 'inv' });
  });

  it('esempio da 4.000 €: margini, sforamenti, consumi, differenza e messo via', () => {
    const v = run('2026-11-01', '2026-12-01', '2026-12-09', nov, novTr);
    const s = v.total;
    expect(s.open).toBe(false);
    expect(s.partial).toBe(false);
    expect(s.income).toBe(4000 * E);
    expect(line(s, 'home')).toMatchObject({ amount: 1100 * E, target: 1000 * E });
    expect(line(s, 'food')).toMatchObject({ amount: 350 * E, target: 400 * E });
    expect(line(s, 'ess')).toMatchObject({ amount: 450 * E, target: 400 * E });
    expect(line(s, 'fun')).toMatchObject({ amount: 900 * E, target: 1000 * E });
    expect(line(s, 'save')).toMatchObject({ amount: 300 * E, target: 400 * E });
    expect(line(s, 'inv')).toMatchObject({ amount: 500 * E, target: 800 * E });
    expect(s.consumption).toBe(2800 * E);
    expect(s.before).toBe(1200 * E);
    expect(s.saved).toBe(800 * E);
    expect(s.unassigned).toBe(400 * E);
    expect(s.base_ok).toBe(true);
    expect(v.months).toEqual([]); // un mese solo: niente dettaglio mese per mese
  });

  it('senza entrate: niente quote né obiettivi, le spese restano visibili', () => {
    const s = run('2026-11-01', '2026-12-01', '2026-12-09', nov.slice(1)).total;
    expect(s.base_ok).toBe(false);
    expect(s.groups.every((g) => g.target === null)).toBe(true);
    expect(line(s, 'home').amount).toBe(1100 * E);
  });

  it('spese ed entrate senza cambio: contano 0 ma rendono il periodo provvisorio', () => {
    const rows = [...nov, row('2026-11', 'cat_transport~u', 0, 'expense', { missing: 1 }), row('2026-11', 'cat_income_salary~u', 0, 'income', { missing: 1, review: 1 })];
    const s = run('2026-11-01', '2026-12-01', '2026-12-09', rows).total;
    expect(s.missing).toBe(2);
    expect(s.review).toBe(1);
    expect(s.income_missing).toBe(1);
    expect(line(s, 'ess').missing).toBe(1);
    expect(s.income).toBe(4000 * E);
    // Anche nella categoria degli investimenti (audit del 10 dic: D10, l'intestazione diceva zero).
    const inv = run('2026-11-01', '2026-12-01', '2026-12-09', [...nov, row('2026-11', 'cat_invest~u', 0, 'expense', { missing: 1, review: 1 })]).total;
    expect([inv.missing, inv.review, line(inv, 'inv').missing]).toEqual([1, 1, 1]);
    // E fuori dai consumi ma pagata dal conto di risparmio: tocca il «messo via» (R5, 20 dic 2026: il riepilogo diceva zero).
    const out = run('2026-11-01', '2026-12-01', '2026-12-09', [...nov, row('2026-11', 'cat_fin_atm~u', 0, 'expense', { account_id: 'save', missing: 1, review: 1 })]);
    expect([out.total.missing, out.total.review, line(out.total, 'save').missing]).toEqual([1, 1, 1]);
  });

  it('mese in corso: fino a oggi compreso, parziale e aperto; niente date dopo oggi', () => {
    expect(incomeRange('2026-12-01', '2027-01-01', '2026-12-09')).toEqual({ from: '2026-12-01', to: '2026-12-10', open: true });
    const v = run('2026-12-01', '2027-01-01', '2026-12-09', [row('2026-12', 'cat_income_salary~u', 1000 * E, 'income')]);
    expect(v.to).toBe('2026-12-10');
    expect(v.total).toMatchObject({ open: true, partial: true, income: 1000 * E });
  });

  it('anno e intervallo a cavallo di dicembre e gennaio: mesi separati, totale uguale alla somma', () => {
    const rows = [
      row('2025-12', 'cat_income_salary~u', 3000 * E, 'income'), row('2025-12', 'cat_home_rent~u', -900 * E),
      row('2026-01', 'cat_income_salary~u', 3100 * E, 'income'), row('2026-01', 'cat_home_rent~u', -950 * E),
    ];
    const v = run('2025-12-01', '2026-02-01', '2026-12-09', rows);
    expect(v.months.map((m) => m.month)).toEqual(['2025-12', '2026-01']);
    expect(v.total.income).toBe(6100 * E);
    expect(line(v.total, 'home').amount).toBe(1850 * E);
    expect(v.months.map((m) => line(m, 'home').target)).toEqual([750 * E, 775 * E]);
    expect(v.months.every((m) => !m.partial)).toBe(true);
    // Da metà dicembre: il primo mese è parziale.
    const half = run('2025-12-15', '2026-02-01', '2026-12-09', rows);
    expect(half.months[0]).toMatchObject({ from: '2025-12-15', partial: true });
  });

  it('figlia associata a un altro gruppo: conta una volta sola, nel gruppo della figlia', () => {
    const p = { ...plan, cats: { ...plan.cats, 'cat_home_internet~u': 'ess' as const } };
    const s = run('2026-11-01', '2026-12-01', '2026-12-09', [...nov, row('2026-11', 'cat_home_internet~u', -35 * E)], [], p).total;
    expect(line(s, 'home').amount).toBe(1100 * E);
    expect(line(s, 'ess').amount).toBe(485 * E);
    expect(s.consumption).toBe(2835 * E);
  });

  it('obiettivi al centesimo: righe e subtotali tornano sempre alla base', () => {
    const pct = { home: 3333, food: 3333, ess: 3334, fun: 0, save: 0, inv: 0 };
    const t = splitTargets(1000 * E + 10, pct); // 1.000,01 €
    expect(Object.values(t).reduce((a, b) => a + b, 0)).toBe(1000 * E + 10);
    expect(Object.values(t).every((x) => x % 10 === 0)).toBe(true);
    const odd = splitTargets(3333, DEFAULT_PCT); // 3,333 € → 3,33 €
    expect(Object.values(odd).reduce((a, b) => a + b, 0)).toBe(3330);
  });

  it('rimborso, entrate escluse, spese divise e giroconti: nessuno conta due volte', () => {
    const rows = [
      ...nov,
      row('2026-11', 'cat_income_refund~u', 50 * E, 'income'), // rimborso: fuori dal reddito
      row('2026-11', null, 20 * E, 'income'), // entrata senza categoria: fuori
      row('2026-11', 'cat_shopping~u', 40 * E), // reso registrato nella categoria: riduce gli Sfizi
      row('2026-11', 'cat_fin_atm~u', -200 * E), // prelievo in categoria: fuori dai consumi
      row('2026-11', 'cat_work~u', -60 * E), // senza gruppo: da classificare, conta nei consumi
    ];
    const s = run('2026-11-01', '2026-12-01', '2026-12-09', rows, [tr('2026-11', 'main', null, -100 * E)]).total;
    expect(s.income).toBe(4000 * E);
    expect(s.income_out).toEqual([{ category_id: 'cat_income_refund~u', amount: 50 * E, count: 1 }, { category_id: null, amount: 20 * E, count: 1 }]);
    expect(line(s, 'fun').amount).toBe(860 * E);
    expect(s.out.amount).toBe(200 * E);
    expect(s.unmapped).toMatchObject({ amount: 60 * E, count: 1 });
    expect(s.consumption).toBe(2820 * E);
  });

  it('dal risparmio al broker: riclassifica senza contare due volte; prelievi e operazioni nel broker non contano', () => {
    const transfers = [
      ...novTr,
      tr('2026-11', 'broker', 'save', 200 * E), tr('2026-11', 'save', 'broker', -200 * E), // risparmio → broker
      tr('2026-11', 'save', 'main', -50 * E), tr('2026-11', 'main', 'save', 50 * E), // ripresi 50 dal risparmio
    ];
    const rows = [...nov, row('2026-11', 'cat_invest~u', -999 * E, 'expense', { account_id: 'broker' })]; // acquisto ETF dentro il broker
    const s = run('2026-11-01', '2026-12-01', '2026-12-09', rows, transfers).total;
    expect(line(s, 'save').amount).toBe(50 * E); // 300 − 200 spostati − 50 ripresi
    expect(line(s, 'inv').amount).toBe(700 * E); // 500 dalla categoria + 200 dal risparmio
    expect(s.saved).toBe(750 * E);
    expect(line(s, 'inv').alloc).toMatchObject({ from_categories: 500 * E, moved_in: 200 * E, transfers_in: 0 });
    expect(line(s, 'save').alloc).toMatchObject({ transfers_in: 300 * E, moved_out: 200 * E, withdrawn: 50 * E });
    // Audit dell'11 dic 2026: un acquisto registrato come spesa in «Investimenti» ma pagato dal conto del risparmio è la
    // stessa riclassifica del giroconto. Prima il conto scelto faceva saltare la riga e i 100 € sparivano da tutte e due.
    const cross = run('2026-11-01', '2026-12-01', '2026-12-09',
      [...nov, row('2026-11', 'cat_invest~u', -100 * E, 'expense', { account_id: 'save' })], transfers).total;
    expect(line(cross, 'inv').amount).toBe(800 * E);
    expect(line(cross, 'save').amount).toBe(-50 * E);
    expect(cross.saved).toBe(750 * E);
  });

  it('Risparmio liquido senza conto né categoria: «Da configurare», non zero', () => {
    const p = defaultPlan(cats, [{ id: 'main', type: 'general' }]);
    const s = run('2026-11-01', '2026-12-01', '2026-12-09', nov, [], p).total;
    expect(line(s, 'save').alloc.configured).toBe(false);
    expect(line(s, 'inv').alloc.configured).toBe(true);
  });

  it('percentuali scritte a mano e piano salvato', () => {
    expect(parsePercent('12,5')).toBe(1250);
    expect(parsePercent(' 25 % ')).toBe(2500);
    expect(parsePercent('0')).toBe(0);
    expect(parsePercent('100')).toBe(10000);
    expect(parsePercent('100,01')).toBe('Al massimo 100%');
    expect(typeof parsePercent('-5')).toBe('string');
    expect(typeof parsePercent('12,555')).toBe('string');
    expect(typeof parsePercent('abc')).toBe('string');
    expect(checkPlan({ pct: { ...DEFAULT_PCT, home: 2250 } })).toBe('Il totale è 97,5%: deve fare esattamente 100%');
    expect(checkPlan({ pct: { ...DEFAULT_PCT, home: 25.5 } })).toBe('Ogni quota va da 0 a 100%');
    expect(checkPlan({ pct: DEFAULT_PCT, cats: { x: 'nowhere' } })).toBe('Associazioni non valide');
    expect(readPlan('{rotto')).toBeNull();
    expect(readPlan(JSON.stringify({ ...plan, updated_at: '2026-12-02T10:00:00Z' }))).toMatchObject({ pct: DEFAULT_PCT, updated_at: '2026-12-02T10:00:00Z' });
  });

  it('«Calcolato con il piano attuale» per i periodi iniziati prima dell’ultima modifica', () => {
    const saved = { ...plan, updated_at: '2026-12-02T10:00:00Z' };
    expect(computeIncome({ from: '2026-11-01', to: '2026-12-01', today: '2026-12-09', plan: saved, saved: true, categories: cats, rows: [], transfers: [] }).plan_newer).toBe(true);
    expect(computeIncome({ from: '2026-12-03', to: '2026-12-10', today: '2026-12-09', plan: saved, saved: true, categories: cats, rows: [], transfers: [] }).plan_newer).toBe(false);
    expect(run('2026-12-01', '2027-01-01', '2026-12-09', []).plan_newer).toBe(false);
    expect(run('2026-11-01', '2026-12-01', '2026-12-09', []).plan_newer).toBe(true);
  });
  it('caccia ai bug: provvisorio, centesimi, piano con id cambiati, mesi lunghi, id strani, fuso del piano', () => {
    // Un'entrata senza categoria da rivedere (forse lo stipendio) rende provvisoria la base.
    const s1 = run('2026-11-01', '2026-12-01', '2026-12-09', [...nov, row('2026-11', null, 2500 * E, 'income', { review: 1 })]).total;
    expect(s1.review).toBe(1);
    // Ogni numero è in centesimi interi: tre spese da 1,005 € fanno 1,01 € l'una e 3,03 € in tutto.
    const odd = [row('2026-11', 'cat_income_salary~u', 1000 * E + 5, 'income'),
      row('2026-11', 'cat_home_rent~u', -1005), row('2026-11', 'cat_food_groceries~u', -1005), row('2026-11', 'cat_transport~u', -1005), row('2026-11', 'cat_work~u', -3)];
    const s2 = run('2026-11-01', '2026-12-01', '2026-12-09', odd).total;
    const all = [s2.income, s2.consumption, s2.before, s2.unassigned, s2.saved, ...s2.groups.flatMap((g) => [g.amount, g.target ?? 0, ...g.cats.map((c) => c.amount)])];
    expect(all.every((x) => x % 10 === 0)).toBe(true);
    expect(['home', 'food', 'ess'].map((id) => line(s2, id).amount)).toEqual([1010, 1010, 1010]);
    expect(s2.consumption).toBe(3030); // i 0,003 € senza gruppo si arrotondano a zero
    expect(s2.before).toBe(s2.income - s2.consumption);
    // Giroconto tra due conti dello stesso gruppo senza cambio: non conta, quindi non rende nulla provvisorio.
    const tw = { ...tr('2026-11', 'save', 'save', 0), missing: 1 };
    expect(run('2026-11-01', '2026-12-01', '2026-12-09', nov, [tw, { ...tw, amount: -1, amount_eur: 0 }]).total.missing).toBe(0);
    // Dal 1900: gli ultimi 36 mesi, fino al mese di oggi.
    const long = run('1900-01-01', '2026-12-10', '2026-12-09', []);
    expect([long.months[0].month, long.months.at(-1)!.month, long.months.length, long.months_hidden]).toEqual(['2024-01', '2026-12', 36, 1488]);
    // Un id come «constructor» (backup scritto a mano) non fa saltare i conti.
    const weird = [...cats, { id: 'constructor', parent_id: null, kind: 'expense', nature: null }];
    const pw = defaultPlan(weird, accounts);
    expect(Object.prototype.hasOwnProperty.call(pw.cats, 'constructor')).toBe(false);
    expect(computeIncome({ from: '2026-11-01', to: '2026-12-01', today: '2026-12-09', plan: pw, saved: false, categories: weird, rows: [row('2026-11', 'constructor', -5 * E)], transfers: [] }).total.unmapped.amount).toBe(5 * E);
    expect(checkPlan({ pct: DEFAULT_PCT, cats: JSON.parse('{"__proto__": "home"}') })).toBe('Associazioni non valide');
    // Backup in un altro profilo: gli id prendono un suffisso, il piano li ritrova; quelli spariti si tolgono.
    const moved = cats.map((c) => ({ ...c, id: `${c.id}~v`, parent_id: c.parent_id ? `${c.parent_id}~v` : null }));
    const r = resolvePlan({ ...plan, cats: { ...plan.cats, gone: 'fun' }, accounts: { save: 'save', lost: 'inv' } }, moved, [{ id: 'save~v' }]);
    expect(r.cats['cat_home~u~v']).toBe('home');
    expect(r.cats.gone).toBeUndefined();
    expect(r.income_off).toEqual(['cat_income_refund~u~v']);
    expect(r.accounts).toEqual({ 'save~v': 'save' });
    // «Calcolato con il piano attuale» col giorno della modifica nel fuso: a Bali il 1° dic alle 7 è già dicembre.
    const bali = { ...plan, updated_at: '2026-11-30T23:00:00Z' };
    const args = { from: '2026-12-01', to: '2027-01-01', today: '2026-12-09', plan: bali, saved: true, categories: cats, rows: [], transfers: [] };
    expect(computeIncome({ ...args, timezone: 'Asia/Makassar' }).plan_newer).toBe(false);
    expect(computeIncome({ ...args, from: '2026-11-30', timezone: 'Asia/Makassar' }).plan_newer).toBe(true);
  });
  it('revisione finale: conti di risparmio usati per spendere o incassare, mesi che tornano al totale', () => {
    // 500 versati sul conto deposito e poi spesi da lì in una categoria normale: non sono più messi via.
    const base = [row('2026-11', 'cat_income_salary~u', 1000 * E, 'income')];
    const spentFromSave = run('2026-11-01', '2026-12-01', '2026-12-09',
      [...base, row('2026-11', 'cat_shopping~u', -500 * E, 'expense', { account_id: 'save' })], [tr('2026-11', 'save', 'main', 500 * E)]).total;
    expect(line(spentFromSave, 'save').amount).toBe(0);
    expect(line(spentFromSave, 'save').alloc).toMatchObject({ transfers_in: 500 * E, spent_from: 500 * E });
    expect(spentFromSave.consumption).toBe(500 * E);
    expect(spentFromSave.unassigned).toBe(500 * E);
    // Interessi arrivati direttamente sul conto deposito: reddito e già messi via.
    const interest = run('2026-11-01', '2026-12-01', '2026-12-09', [...base, row('2026-11', 'cat_income_salary~u', 20 * E, 'income', { account_id: 'save' })]).total;
    expect(interest.income).toBe(1020 * E);
    expect(line(interest, 'save')).toMatchObject({ amount: 20 * E, alloc: { income_in: 20 * E } });
    // Un rimborso arrivato sul deposito (fuori dal reddito) e poi speso da lì: la quota resta a zero, non sotto.
    const refund = run('2026-11-01', '2026-12-01', '2026-12-09', [...base, row('2026-11', 'cat_income_refund~u', 100 * E, 'income', { account_id: 'save' }),
      row('2026-11', 'cat_shopping~u', -60 * E, 'expense', { account_id: 'save' }), row('2026-11', 'cat_fin_atm~u', -40 * E, 'expense', { account_id: 'save' }),
      row('2026-11', 'cat_invest~u', -999 * E, 'expense', { account_id: 'broker' })]).total; // dentro il broker: non conta
    expect(refund.income).toBe(1000 * E);
    expect(line(refund, 'save').amount).toBe(0);
    expect(refund.unassigned).toBe(940 * E);
    // Spesa in un mese, rimborso sul deposito nel mese dopo: i mesi tornano al totale; i segni passano alla riga.
    const twoMonths = run('2026-10-01', '2026-12-01', '2026-12-09', [row('2026-10', 'cat_shopping~u', -60 * E, 'expense', { account_id: 'save', review: 1 }),
      row('2026-11', 'cat_income_refund~u', 100 * E, 'income', { account_id: 'save' })]);
    expect(twoMonths.months.map((m) => line(m, 'save').amount)).toEqual([-60 * E, 100 * E]);
    expect(line(twoMonths.total, 'save')).toMatchObject({ amount: 40 * E, review: 1 });
    // Millesimi: i mesi si sommano esattamente al totale.
    const rows = [row('2026-10', 'cat_income_salary~u', 1000 * E + 4, 'income'), row('2026-11', 'cat_income_salary~u', 1000 * E + 4, 'income'),
      row('2026-10', 'cat_shopping~u', -1004), row('2026-11', 'cat_shopping~u', -1004)];
    const v = run('2026-10-01', '2026-12-01', '2026-12-09', rows);
    const sum = (k: 'income' | 'consumption') => v.months.reduce((a, m) => a + m[k], 0);
    expect([sum('income'), sum('consumption')]).toEqual([v.total.income, v.total.consumption]);
  });
});

// Audit del 13 dic 2026 di Codex, blocco 8: direzione e stato di un pagamento. Quattro cause diverse, una riga per
// causa. Il testo passa sempre dal titolo, come fa `readNotification`, perché il titolo è parte del problema.
describe('direzione e stato dei pagamenti (audit del 13 dic 2026)', () => {
  const read = (title: string, text: string) => parseNotification({ title, text, app: 'com.demo' }, []);
  it.each([
    // Il titolo è una riga a sé: non deve tenere in vita il filtro del beneficiario quando l'unica frase che parla
    // del verso è stata scartata. Prima: spesa.
    ['beneficiario con il titolo davanti', 'Banca Demo', 'Hai ricevuto un bonifico di 95,00 EUR da Marco, beneficiario Luca.', 'income', 95],
    ['beneficiario, importo col punto', 'Banca Demo', 'Hai ricevuto un bonifico di 95.00 EUR da Marco, beneficiario Luca.', 'income', 95],
    // «Se …» è una frase ipotetica come «If …»: il rimborso non è avvenuto. Prima: entrata.
    ['rimborso solo ipotetico', 'Carta', 'Hai pagato 95,00 EUR presso Alfi. Se annulli l’ordine il rimborso sarà automatico.', 'expense', 95],
    ['rimborso ipotetico, apostrofo dritto', 'Carta', "Hai pagato 95,00 EUR presso Alfi. Se annulli l'ordine il rimborso sarà automatico.", 'expense', 95],
    // «向 X 转账»: i soldi partono da qui, «已到账» dice che sono arrivati a lui. Prima: entrata.
    ['trasferimento cinese in uscita', 'WeChat', '您向小李转账28.50元，款项已到账。', 'expense', 28.5],
    // Lo stesso in italiano: «hai inviato» dice che i soldi partono, e chi li ha ricevuti è l'altro (18 dic 2026).
    ['bonifico inviato e incassato dall’altro', 'Banca Demo', 'Hai inviato 95,00 EUR a Marco. Marco ha ricevuto il denaro.', 'expense', 95],
    // Non si tocca quello che già funzionava.
    ['pagamento normale', 'Carta', 'Hai pagato 95,00 EUR presso Cartoleria Riva.', 'expense', 95],
    ['rimborso davvero accreditato', 'Carta', 'Il rimborso di 95,00 EUR è stato accreditato oggi.', 'income', 95],
    ['soldi mandati da un’altra persona', 'Banca Demo', 'Marco ti ha inviato 95,00 EUR.', 'income', 95],
    // Chi manda può anche essere la banca che restituisce i soldi: la parola «rimborso» tiene l'entrata.
    ['rimborso mandato dalla banca', 'Banca Demo', 'Abbiamo inviato il rimborso di 95,00 EUR sul tuo conto.', 'income', 95],
    // Audit di Codex del 19 dic 2026 (G90-13, 4, 5): il saldo scritto come frase non è la spesa; l'importo del
    // pagamento originale non è quello del rimborso; le istruzioni sul rimborso non rendono entrata l'acquisto.
    ['saldo detto a parole prima della spesa', 'Revolut', 'Il tuo saldo è di 1.000,00 EUR dopo il pagamento di 85,00 EUR a Farmacia Luna.', 'expense', 85],
    ['rimborso parziale con l’importo originale', 'Revolut', 'Hai ricevuto un rimborso parziale di 12,00 EUR da Farmacia Luna. Pagamento originale: 85,00 EUR.', 'income', 12],
    ['rimborso parziale, in cinese', '微信支付', '微信支付退款到账通知：退款金额¥4.00，原支付金额¥19.80，商户：瑞幸咖啡', 'income', 4],
    ['acquisto con le istruzioni per il rimborso', 'Revolut', 'Hai pagato 85,00 EUR a Farmacia Luna. Per richiedere un rimborso, contatta il negozio.', 'expense', 85],
    ['acquisto con le istruzioni, in cinese', '微信支付', '支付成功，实付金额19.80元。若需退款，请联系商家。', 'expense', 19.8],
  ])('%s', (_nome, title, text, direction, amount) => {
    const r = read(title, text);
    expect([r?.direction, r?.amount]).toEqual([direction, amount]);
  });

  it.each([
    ['accredito annunciato al futuro', 'Il rimborso di 95,00 EUR verrà accreditato entro 5 giorni lavorativi.'],
    ['accredito futuro in inglese', 'Your refund of EUR 95.00 will be credited within 5 business days.'],
    // Lo stesso annuncio detto dalla parte di chi riceve, e in cinese «预计 1-3 个工作日到账» (18 dic 2026).
    ['accredito futuro visto da chi riceve', 'Riceverai un rimborso di 95,00 EUR entro 5 giorni.'],
    ['accredito futuro cinese', '商家已同意退款，28.50 CNY 预计1-3个工作日到账。'],
    // Audit di Codex del 19 dic 2026 (G90-13b, 6, 14, 15): solo un saldo, una richiesta, un'operazione non autorizzata.
    ['solo il saldo, detto a parole', 'Il tuo saldo è di 1.000,00 EUR.'],
    ['richiesta di autorizzare', 'Vuoi autorizzare il pagamento di 85,00 EUR a Farmacia Luna?'],
    ['richiesta di autorizzare, in cinese', '请确认向瑞幸咖啡支付¥19.80'],
    ['pagamento non autorizzato', 'Pagamento di 85,00 EUR non autorizzato presso Farmacia Luna.'],
    ['la banca non ha autorizzato', 'La tua banca non ha autorizzato il pagamento di 85,00 EUR presso Farmacia Luna. Nessun importo addebitato.'],
    ['rimborso soltanto richiesto', 'Hai richiesto un rimborso di 85,00 EUR a Farmacia Luna.'],
    ['accredito futuro con l’importo prima', 'Riceverai 85,00 EUR per il rimborso da Farmacia Luna.'],
  ])('%s non è un movimento', (_nome, text) => {
    expect(read('Carta', text)).toBeNull();
  });

  it.each([
    ['annuncio della banca', 'Hai pagato 95,00 EUR presso Alfi. Il rimborso verrà accreditato entro 5 giorni lavorativi.'],
    ['annuncio visto da chi riceve', 'Hai pagato 95,00 EUR presso Alfi. Riceverai un rimborso di 10,00 EUR entro 5 giorni.'],
  ])('ma il pagamento resta se l’annuncio è in un’altra frase · %s', (_nome, text) => {
    const r = read('Carta', text);
    expect([r?.direction, r?.amount]).toEqual(['expense', 95]);
  });
});

// Rischio verificato il 20 dic 2026: due conti di Wallet con lo stesso nome non si propongono sullo stesso conto di Ledgy.
it('importazione da Wallet: per nome si propone solo un conto non ancora legato a un altro conto di Wallet', async () => {
  const { suggestAccount } = await import('../shared/wallet');
  const ours = [{ id: 'a1', name: 'Contanti', currency: 'EUR', external_id: 'wallet:w1 bk:x:5' }, { id: 'a2', name: 'Banca', currency: 'EUR', external_id: 'app:c1' }];
  const w = (id: string, name: string, currency = 'EUR') => suggestAccount({ id, name, currency }, ours);
  expect([w('w1', 'Altro nome'), w('w2', 'Contanti'), w('w3', 'banca '), w('w4', 'Banca', 'IDR')]).toEqual(['a1', 'new', 'a2', 'new']);
});

describe('lettura generica: arretrati della PR 19 (20 dic 2026)', () => {
  const read = (t: string) => { const p = parseNotification({ app: 'x', title: '', text: t }, []); return p && [p.direction, p.amount, p.currency, p.merchant]; };
  // Una riga per causa: i testi che si leggevano male e, accanto, quelli vicini che devono restare come sono.
  it.each([
    ['D1 accrediti delle banche indonesiane: entrate; carta di credito e punti no', [
      ['Transaksi kredit Rp 1.000.000 dari BUDI SANTOSO', ['income', 1000000, 'IDR', 'BUDI SANTOSO']],
      // Qui conta il verso: il nome resta quello ricavato dalla riga, come prima.
      ['Mutasi Kredit Rp 500.000,00 ke rekening 1234', ['income', 500000, 'IDR', expect.any(String)]],
      ['Penerimaan transfer Rp 500.000 dari PT ABC', ['income', 500000, 'IDR', 'PT ABC']],
      ['Saldo Anda bertambah Rp 100.000', ['income', 100000, 'IDR', null]],
      ['Transaksi Kartu Kredit BCA Rp 150.000 di ALFAMART berhasil', ['expense', 150000, 'IDR', 'ALFAMART']],
      ['Pembayaran Rp 50.000 di WARUNG MADE berhasil. Poin kamu bertambah 10', ['expense', 50000, 'IDR', 'WARUNG MADE']],
      // Le tasse pagate in banca (MPN) si chiamano «Penerimaan Negara»: sono uscite.
      ['Pembayaran Pajak (Penerimaan Negara) Rp 1.250.000 berhasil. NTPN 1234567890ABCDEF', ['expense', 1250000, 'IDR', null]],
    ]],
    ['D3 numero del conto senza «rekening»: il nome è dopo «a.n.» e finisce prima dell’importo', [
      ['m-Transfer BERHASIL Ke 1234567890 a.n. KETUT Rp. 500.000,00', ['expense', 500000, 'IDR', 'KETUT']],
      ['Transfer ke 1234-567-890 atas nama KETUT WIJAYA Rp 50.000 berhasil', ['expense', 50000, 'IDR', 'KETUT WIJAYA']],
      ['Pembayaran ke 0812 3456 7890 Rp 50.000 berhasil', ['expense', 50000, 'IDR', null]],
    ]],
    ['D4 «is complete» non fa parte del nome; «Well Done» sì', [
      ['Your transfer of 100 EUR to Mario Rossi is complete', ['expense', 100, 'EUR', 'Mario Rossi']],
      ['Paid 12 USD at Well Done', ['expense', 12, 'USD', 'Well Done']],
    ]],
    ['D6 «给» staccato dall’importo', [
      ['你已成功付款 ¥45.00 给 星巴克', ['expense', 45, 'CNY', '星巴克']],
      ['微信支付 付款128.00元给星巴克', ['expense', 128, 'CNY', '星巴克']],
    ]],
  ] as Array<[string, Array<[string, unknown]>]>)('%s', (_n, rows) => {
    expect(rows.map(([text]) => [text, read(text)])).toEqual(rows);
  });
});

describe('lettura generica: audit del 22 dic 2026', () => {
  const read = (t: string) => { const p = parseNotification({ app: 'x', title: '', text: t }, []); return p && [p.direction, p.amount, p.currency, p.merchant]; };
  it.each([
    ['tre maiuscole davanti a un numero sono un importo solo se sono una valuta', [
      ['Pembayaran Rp 50.000 di KFC 24 JAM berhasil', ['expense', 50000, 'IDR', 'KFC 24 JAM']],
      ['Hai pagato 12,50 EUR presso BAR 21', ['expense', 12.5, 'EUR', 'BAR 21']],
      ['Transaction of SGD 1.72 at BUS/MRT 12345 was approved', ['expense', 1.72, 'SGD', 'BUS/MRT 12345']],
      ['You paid $12.00 at TOP 10 Shop', ['expense', 12, 'USD', 'TOP 10 Shop']],
      ['Hai pagato di TRY 100 da MIGROS', ['expense', 100, 'TRY', 'MIGROS']],
    ]],
    ['la sola valuta davanti al numero non è il negozio', [
      ['Pagamento di Rp 85.000 da WARUNG MADE effettuato', ['expense', 85000, 'IDR', 'WARUNG MADE']],
      ['Rimborso di SGD 5.60 da UNIQLO', ['income', 5.6, 'SGD', 'UNIQLO']],
    ]],
    ['data, ora, esito e conto di partenza chiudono il nome, «del» e «dari» da soli no', [
      ['Hai speso 20 € da IPERCOOP del 21/12/2026 ore 10:33', ['expense', 20, 'EUR', 'IPERCOOP']],
      ['Hai speso 20 € da COOP del 21 dicembre', ['expense', 20, 'EUR', 'COOP']],
      ['Hai pagato 20 € a Bar del Corso', ['expense', 20, 'EUR', 'Bar del Corso']],
      ['You made a $20.00 transaction with TARGET on Dec 21, 2026 at 10:33AM ET.', ['expense', 20, 'USD', 'TARGET']],
      ['Pembayaran sebesar Rp 25.000 ke WARUNG MADE telah berhasil pada 21/12/2026', ['expense', 25000, 'IDR', 'WARUNG MADE']],
      ['Pembayaran Rp 25.000 di KOPI KENANGAN dari Kantong Utama berhasil', ['expense', 25000, 'IDR', 'KOPI KENANGAN']],
      ['Pembayaran Rp 25.000 di Kopi Dari Hati berhasil', ['expense', 25000, 'IDR', 'Kopi Dari Hati']],
    ]],
    ['chi manda i soldi sta prima del verbo o dopo «ricevuta da»', [
      ['Ricarica di 50 € ricevuta da Paolo', ['income', 50, 'EUR', 'Paolo']],
      ['Marco Rossi ti ha inviato 12,50 €', ['income', 12.5, 'EUR', 'Marco Rossi']],
      ['Hai pagato 50 € da Coop. Hai una ricevuta da conservare', ['expense', 50, 'EUR', 'Coop']],
    ]],
    ['rinnovo annunciato e pagamento ancora da fare non sono spese', [
      ['La tua offerta da 9,99 € si rinnova domani', null],
      ['Menunggu pembayaran Rp 50.000 di Tokopedia', null],
      ['Hai pagato 9,99 € a Netflix. Il tuo piano si rinnova il 21/01', ['expense', 9.99, 'EUR', 'Netflix']],
    ]],
    ['il titolo è il negozio se la riga comincia con l’importo, il nome della banca mai', [
      ['Esselunga\n23,40 € con Visa ••1234', ['expense', 23.4, 'EUR', 'Esselunga']],
      ['Revolut\n€12.50 Starbucks', ['expense', 12.5, 'EUR', 'Starbucks']],
    ]],
    ['il mio pagamento ricevuto dal negozio è una spesa, quello ricevuto da qualcuno un’entrata', [
      ['Pembayaran Rp 230.000 di TOKO SARI diterima. Pesananmu diproses penjual', ['expense', 230000, 'IDR', 'TOKO SARI']],
      ['Payment of $20.00 received from John. Your order is ready', ['income', 20, 'USD', 'John']],
      ['微信支付 付款金额￥18.00 二维码收款', ['expense', 18, 'CNY', '微信支付 二维码收款']],
      ['微信支付 二维码收款到账￥18.00', ['income', 18, 'CNY', '微信支付 二维码收款到账']],
    ]],
    ['abbreviazioni e parole di contorno non entrano nel nome', [
      ['Trx QRIS berhasil Rp. 20.000 kpd. WARUNG BU OKA', ['expense', 20000, 'IDR', 'WARUNG BU OKA']],
      ['IDR 540.000 trx di POTATO HEAD dgn Kartu Kredit xxx1234 pd 21/12', ['expense', 540000, 'IDR', 'POTATO HEAD']],
      ['Addebito di 120,00 euro sul conto 1000/1234 per ENEL ENERGIA', ['expense', 120, 'EUR', 'ENEL ENERGIA']],
      ['Your GrabFood order from Nasi Ayam is on the way. Total: Rp 95.000', ['expense', 95000, 'IDR', 'Nasi Ayam']],
      ['Your payment of Rp 186.000 was successful', ['expense', 186000, 'IDR', null]],
    ]],
    ['il numero in fondo al nome non prende il simbolo dell’importo', [
      ['Pizza Hut 2 ฿250', ['expense', 250, 'THB', 'Pizza Hut']],
      ['12,50 EUR 3 articoli', ['expense', 12.5, 'EUR', 'articoli']],
    ]],
    ['soldi arrivati sono un’entrata, quelli chiesti non ancora (23 dic 2026)', [
      ['100 EUR has arrived in your account from Maria Rossi', ['income', 100, 'EUR', 'Maria Rossi']],
      ['È arrivato un bonifico di 20,00 € da Maria Rossi', ['income', 20, 'EUR', 'Maria Rossi']],
      ['Kamu dapat Rp 50.000 dari ANDI', ['income', 50000, 'IDR', 'ANDI']],
      ['ANDI mengirim Rp 50.000 kepada Anda', ['income', 50000, 'IDR', 'ANDI']],
      ['Il tuo pagamento di 9,99 € a Spotify è stato rimborsato', ['income', 9.99, 'EUR', 'Spotify']],
      ['Luca ti ha chiesto 10 €', null],
      // Queste restano spese.
      ['You paid $20.00 at Lidl. 10 points added to your account', ['expense', 20, 'USD', 'Lidl']],
      ['Transfer Rp 50.000 dari rekening Anda ke BUDI berhasil', ['expense', 50000, 'IDR', 'BUDI']],
    ]],
    ['nel nome non restano importi, conti e parole di servizio (23 dic 2026)', [
      ['Il pagamento a NETFLIX di 12,99 € è andato a buon fine', ['expense', 12.99, 'EUR', 'NETFLIX']],
      ['Rp1.500.000 masuk ke Kantong Utama dari BUDI SANTOSO', ['income', 1500000, 'IDR', 'BUDI SANTOSO']],
      ['Rp 500.000 masuk ke rekening kamu dari PT MAJU JAYA', ['income', 500000, 'IDR', 'PT MAJU JAYA']],
      ['Pepito\n💳 Rp245,000 spent (€13.30). Your EUR balance is €210.11', ['expense', 245000, 'IDR', 'Pepito']],
      ['m-Transfer: BERHASIL Ke 1234567890 I WAYAN SUDANA Rp 500,000.00', ['expense', 500000, 'IDR', 'I WAYAN SUDANA']],
      ['Acquisto di 34,56 € su AMAZON.IT con carta *1234', ['expense', 34.56, 'EUR', 'AMAZON.IT']],
      ['Top up GoPay Rp200.000 berhasil. Saldo: Rp250.000', ['expense', 200000, 'IDR', 'Top up GoPay']],
      ['付款成功 ¥45.00 星巴克', ['expense', 45, 'CNY', '星巴克']],
    ]],
    ['il totale della giornata non è la spesa (23 dic 2026)', [
      ['£3.20 at Pret A Manger. You\'ve spent £12.40 today', ['expense', 3.2, 'GBP', 'Pret A Manger']],
      ['You spent £12.40 today at Tesco', ['expense', 12.4, 'GBP', 'Tesco']],
    ]],
    ['la conferma di chi ho pagato io è una spesa (24 dic 2026)', [
      ['Abbiamo ricevuto il tuo pagamento di 13,99 €. Grazie!', ['expense', 13.99, 'EUR', null]],
      ['Your payment of $15.49 was received', ['expense', 15.49, 'USD', null]],
      ['Pembayaranmu Rp 150.000 telah kami terima', ['expense', 150000, 'IDR', null]],
      ['Pembayaran dari BUDI Rp 150.000 telah diterima', ['income', 150000, 'IDR', 'BUDI']],
    ]],
    ['riepiloghi, limiti, buoni, blocchi e addebiti annunciati non sono spese (24 dic 2026)', [
      ['Your weekly spending is €120.00', null],
      ['Questo mese hai speso 320,00 €', null],
      ['Ringkasan pengeluaran bulan ini: Rp 3.200.000', null],
      ['Limit kartu kredit Anda dinaikkan menjadi Rp 20.000.000', null],
      ['Saldo Anda di bawah Rp 50.000', null],
      ['Saldo GoPay kamu tinggal Rp12.000', null],
      ['Voucher Rp 20.000 menunggumu!', null],
      ['We’ve blocked a payment of €50.00 at Amazon', null],
      ['Your subscription to Spotify for €10.99 will be charged tomorrow', null],
      ['Split bill: Luca owes you €12.00', null],
      // Queste restano spese.
      ['£3.20 at Pret. You’ve spent £42.10 this week', ['expense', 3.2, 'GBP', 'Pret']],
      ['Pagamento di 12,00 EUR presso Lidl. Sarà addebitato sul conto il 10/01', ['expense', 12, 'EUR', 'Lidl']],
    ]],
    ['accrediti detti in altri modi (24 dic 2026)', [
      ['500.00 EUR from ACME SRL is now in your EUR balance', ['income', 500, 'EUR', 'ACME SRL']],
      ['You’ve got $20.00 USD from John', ['income', 20, 'USD', 'John']],
      ['Payment reversed: €50.00 from Amazon', ['income', 50, 'EUR', 'Amazon']],
      ['Kredit: IDR 100,000.00 from ANDI', ['income', 100000, 'IDR', 'ANDI']],
      ['KETUT mentransfer Rp 500.000 ke rekeningmu', ['income', 500000, 'IDR', 'KETUT']],
      ['Bunga tabungan Rp 1.200', ['income', 1200, 'IDR', 'Bunga tabungan']],
      ['500 EUR from MARIO BIANCHI has arrived in your account', ['income', 500, 'EUR', 'MARIO BIANCHI']],
      ['You earned €0.45 in interest', ['income', 0.45, 'EUR', 'earned interest']],
      ['Hai guadagnato 0,45 € di interessi', ['income', 0.45, 'EUR', 'interessi']],
      ['Your money’s here: 1,000 EUR from ACME SRL', ['income', 1000, 'EUR', 'ACME SRL']],
    ]],
    ['il totale vince sul subtotale e il nome finisce al punto giusto (24 dic 2026)', [
      ['Subtotal Rp 50.000 Pajak Rp 5.000 Total Rp 55.000 di SOLARIA', ['expense', 55000, 'IDR', 'SOLARIA']],
      ['Kamu telah membayar Rp 45.500 ke Warung Bu Oki lewat QRIS', ['expense', 45500, 'IDR', 'Warung Bu Oki']],
      ['Pagamento di € 45,20 presso IPER MONTEBELLO autorizzato il 24/12/26 ore 10:33', ['expense', 45.2, 'EUR', 'IPER MONTEBELLO']],
      ['Debit: IDR 100,000.00 at CIRCLE K LEGIAN 24-Dec-2026 10:20:11', ['expense', 100000, 'IDR', 'CIRCLE K LEGIAN']],
      ['Imposta di bollo 34,20 EUR addebitata', ['expense', 34.2, 'EUR', 'bollo']],
      ['Transaction Alert: SGD 14.80 charged to card ending 1234 at NTUC FAIRPRICE', ['expense', 14.8, 'SGD', 'NTUC FAIRPRICE']],
      ['Debit Rp 300.000,- TRSF KE BUDI Saldo Rp 4.200.000,-', ['expense', 300000, 'IDR', 'BUDI']],
      ['Voucher King 12,50 €', ['expense', 12.5, 'EUR', 'Voucher King']],
      ['By The Sea 12,50 €', ['expense', 12.5, 'EUR', 'By Sea']],
      ['Autodebit Rp99.000 untuk Netflix berhasil', ['expense', 99000, 'IDR', 'Netflix']],
      ['Pembayaranmu sebesar Rp62.000 untuk GrabFood telah berhasil', ['expense', 62000, 'IDR', 'GrabFood']],
      ['Bayar pakai saldo GoPay Rp 50.000 di KOPI KENANGAN berhasil', ['expense', 50000, 'IDR', 'KOPI KENANGAN']],
    ]],
  ] as Array<[string, Array<[string, unknown]>]>)('%s', (_n, rows) => {
    expect(rows.map(([text]) => [text, read(text)])).toEqual(rows);
  });
});

describe('regole: «è uguale a» su importo, ora e giorno (22 dic 2026)', () => {
  it.each([
    ['amount_eur', '2,50', true], ['amount_eur', 2.5, true], ['amount_eur', '2,51', false],
    ['hour', '09', true], ['hour', '9', true], ['weekday', '1', true], ['weekday', '', false],
  ] as const)('%s = %s → %s', (field, value, hit) => {
    const input: RuleInput = { ...baseInput, amount_eur: -2.5, occurred_at: '2026-12-21T09:15:00+08:00' };
    expect(evaluateRules([{ id: 'r', name: 'r', enabled: true, priority: 1, definition: { conditions: [{ field, op: 'equals', value }], actions: { category_id: 'x' } } }], input).category_id).toBe(hit ? 'x' : undefined);
  });
});

it.each([
  ['Paid $12.50 to ZORBAX. You can request a refund within 14 days', 'expense', 12.5],
  ['Hai pagato 12,50 € a ZORBAX. Refunds may take 5 days', 'expense', 12.5],
  ['Your refund of $12.50 from ZORBAX may take 5 days', 'income', 12.5],
  ['Min. transaksi Rp 100.000. Pembayaran Rp 50.000 ke ZORBAX berhasil', 'expense', 50000],
  ['Hai ricevuto 12,50 € da ZORBAX. If declined, contact us', 'income', 12.5],
  ['Kamu menerima Rp 50.000 dari ZORBAX\nJika transaksi gagal, dana dikembalikan', 'income', 50000],
  ['ZORBAX\n$12.50. If declined, contact us', 'expense', 12.5],
  ['You received $12.50 from ZORBAX. You can request a refund at any time', 'income', 12.5],
])('contorno, verso e importo (27 dic 2026): %s', (text, direction, amount) => expect(parseGeneric(text)).toMatchObject({ direction, amount }));
it.each(['If declined, contact us', 'Jika transaksi gagal, dana Rp 50.000 dikembalikan', 'Pembayaran Rp 50.000 gagal. Jika perlu, hubungi kami'])('resta fuori: %s', (text) => expect(parseGeneric(text)).toBeNull());

describe('le frasi di contorno non decidono nome e categoria (27 dic 2026)', () => {
  // Nome e categoria di ogni testo. Prima la spesa intera finiva in Commissioni bancarie, Tasse, Taxi o Prelievi.
  it.each([
    ['Hai inviato 998,70 USD. Commissione 4,10 USD', null, null],
    ['Purchase of $998.70. Transaction fees may apply.', null, null],
    ['Transfer BI-FAST Rp 5.000.000 ke ANDI PRATAMA berhasil', 'ANDI PRATAMA', null],
    ['Pembayaran listrik PLN Rp 500.000 berhasil. Biaya admin Rp 2.500', 'listrik PLN', 'cat_home_energy'],
    ['Biaya admin Rp 6.500 untuk transfer Rp 500.000 ke BUDI', 'BUDI', null],
    ['You paid $20.00 at ZORBAX. No foreign transaction fee.', 'ZORBAX', null],
    ['Hai speso 20,00 € presso ZORBAX, service charge incluso', 'ZORBAX', null],
    ['Pembayaran Rp 55.000 di ZORBAX berhasil, termasuk pajak Rp 5.000', 'ZORBAX', null],
    ['Kamu bayar Rp 55.000 ke ZORBAX. Dapat voucher Grab Rp 10.000', 'ZORBAX', null],
    ['Debit kartu Rp 55.000 di ZORBAX pada 27/12/26 melalui ATM/EDC BCA', 'ZORBAX', null],
    // Le frasi di contorno della banca: saldo, fonte dei soldi, rate offerte, il nome della banca stessa.
    ['You paid $12.50 at ZORBAX. New balance: $40.00', 'ZORBAX', null],
    ['Paid $12.50. New balance: $40.00. Thank you for using bunq', null, null],
    ['bunq: You spent $12.50 at ZORBAX', 'ZORBAX', null],
    ['Pembayaran Rp 50.000 ke ZORBAX berhasil. Sumber dana: Tabungan', 'ZORBAX', null],
    ['Pembayaran Rp 50.000 ke ZORBAX berhasil. Ubah jadi cicilan 0%', 'ZORBAX', null],
    ['Transfer Rp 500.000 ke BCA ****1234 a.n. BUDI ZORB berhasil', 'BUDI ZORB', null],
    ['Avviso di spesa\nHai pagato 12,50 € presso ZORBAX', 'ZORBAX', null],
    ['Transaksi pada kartu\nRp 50.000 di ZORBAX', 'ZORBAX', null],
    ['Pembayaran Rp 50.000 di ZORBAX\nJangan bagikan OTP', 'ZORBAX', null],
    ['You have $60.00 left to spend. Paid $12.50 to ZORBAX', 'ZORBAX', null],
    // Quando la spesa è proprio quella, resta com'era.
    ['Sent $100.00 to Rainy day savings pot', 'Rainy day savings pot', 'cat_invest'],
    ['Biaya admin bulanan Rp 15.000 telah didebet dari rekening Anda', null, 'cat_fin_fees'],
    ["You've been charged a $3.50 ATM fee", "You've ATM fee", 'cat_fin_fees'],
    ['€3,95\nCanone mensile, commissione', null, 'cat_fin_fees'],
    ['Pembayaran pajak Rp 500.000 berhasil', 'pajak', 'cat_fin_taxes'],
    ['Tarik tunai Rp 500.000 melalui ATM BCA', null, 'cat_fin_atm'],
  ])('%s', (text, merchant, category) => {
    const p = parseGeneric(text)!;
    expect([p.merchant, categoryFromKeywords('expense', p.merchant, categoryText(text, p.amount))]).toEqual([merchant, category]);
  });
});
