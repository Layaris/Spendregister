// Regressioni del registro dell'audit del 30 novembre 2026 (docs/audit-completo-2026-11-30.md).
// Ogni prova porta il numero del caso; dati sintetici, Worker e D1 locali, cambi fissi (IDR, SGD, USD, AED).
import { describe, expect, it } from 'vitest';
import { balances, Client, guest, items, own, phone, spent } from './helpers';

const send = (c: Client, url: string, b: unknown) => c.post(url, b);

describe('audit 30 nov · cattura, doppioni e notifiche', () => {
  it('108 · due consegne simultanee dello stesso riferimento: una sola spesa (anche in sequenza)', async () => {
    const c = await guest();
    const url = await phone(c);
    for (let i = 0; i < 6; i++) {
      const b = { title: 'Revolut', text: `Hai pagato ${10 + i},00 EUR a Bar Simultaneo`, ref: `rif-${i}` };
      const [r1, r2] = await Promise.all([send(c, url, b), send(c, url, b)]);
      expect([r1.status, r2.status]).toEqual([200, 200]);
      expect([r1.json.status, r2.json.status].filter((s) => s === 'duplicate')).toHaveLength(1);
    }
    expect((await send(c, url, { title: 'Revolut', text: 'Hai pagato 10,00 EUR a Bar Simultaneo', ref: 'rif-0' })).json.status).toBe('duplicate');
    expect(await items(c)).toHaveLength(6);
    expect(await spent(c)).toBe(75_000);
  });

  it('104 · due pagamenti uguali in ore diverse sono due spese; il reinvio con la stessa ora resta uno', async () => {
    const c = await guest();
    const url = await phone(c);
    const text = 'Hai pagato 8,00 EUR a Bar Centrale';
    await send(c, url, { title: 'Revolut', text, posted_at: '2026-11-20T09:00:00+08:00' });
    await send(c, url, { title: 'Revolut', text, posted_at: '2026-11-20T09:20:00+08:00' });
    await send(c, url, { title: 'Revolut', text, posted_at: '2026-11-21T09:00:00+08:00' });
    expect((await send(c, url, { title: 'Revolut', text, posted_at: '2026-11-20T09:00:00+08:00' })).json.status).toBe('duplicate');
    expect(await items(c)).toHaveLength(3);
    expect(await spent(c)).toBe(24_000);
  });

  it('97 · due reinvii simultanei della stessa spesa in coda: una riga, entrambi con successo', async () => {
    const c = await guest();
    for (let i = 0; i < 6; i++) {
      const b = { amount: 10, currency: 'EUR', merchant: `Coda ${i}`, client_id: `coda-simultanea-${i}` };
      const rs = await Promise.all([c.post('/api/transactions', b), c.post('/api/transactions', b)]);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 201]);
      expect(rs[0].json.id).toBe(rs[1].json.id);
    }
    expect(await items(c)).toHaveLength(6);
  });

  it('106 · negozi cinesi diversi non sono doppioni; lo stesso nome sì', async () => {
    const c = await guest();
    const url = await phone(c);
    await send(c, url, { title: 'WeChat', text: '支付 25.00 CNY 商户 广州书店', merchant: '广州书店', amount: 25, currency: 'CNY', posted_at: '2026-11-20T10:00:00+08:00' });
    await send(c, url, { title: 'WeChat', text: '支付 25.00 CNY 商户 天河超市', merchant: '天河超市', amount: 25, currency: 'CNY', posted_at: '2026-11-20T10:02:00+08:00' });
    let list = await items(c);
    expect(list.filter((t) => t.duplicate_of)).toHaveLength(0);
    await send(c, url, { title: 'WeChat 2', text: '支付 25.00 CNY 商户 天河超市', merchant: '天河超市', amount: 25, currency: 'CNY', posted_at: '2026-11-20T10:03:00+08:00' });
    list = await items(c);
    expect(list.filter((t) => t.duplicate_of)).toHaveLength(1);
  });

  it('110 · un pagamento rifiutato non viene addebitato (italiano e inglese), quello riuscito sì', async () => {
    const c = await guest();
    const url = await phone(c);
    const before = (await balances(c)).Contanti;
    expect((await send(c, url, { title: 'Banca', text: 'Pagamento con carta rifiutato: 19,00 EUR presso Cartoleria Sole.' })).json.status).toBe('unrecognized');
    expect((await send(c, url, { title: 'Banca', text: 'Pagamento rifiutata: 19,00 EUR presso Cartoleria Sole.' })).json.status).toBe('unrecognized');
    expect((await send(c, url, { title: 'Banca', text: 'Card payment declined: 19.00 EUR at Cartoleria Sole.' })).json.status).toBe('unrecognized');
    expect((await balances(c)).Contanti).toBe(before);
    await send(c, url, { title: 'Banca', text: 'Pagamento con carta: 19,00 EUR presso Cartoleria Sole.' });
    expect((await balances(c)).Contanti).toBe(before - 19_000);
  });

  it('111 · il saldo disponibile nella notifica non è l’importo dell’acquisto', async () => {
    const c = await guest();
    const url = await phone(c);
    await send(c, url, { title: 'Banca', text: 'Available balance: 85.00 EUR. Card payment: 15.00 EUR at Cartoleria Sole.' });
    await send(c, url, { title: 'Banca', text: 'Card payment: 15.00 EUR at Cartoleria Luna. Available balance: 70.00 EUR.' });
    expect((await items(c)).map((t) => t.amount).sort()).toEqual([-15_000, -15_000]);
  });

  it('112 · ¥ seguito da CNY è yuan con i centesimi; il solo ¥ in WeChat è yuan; JPY resta yen', async () => {
    const c = await guest();
    const url = await phone(c);
    await send(c, url, { title: 'WeChat', text: 'Paid ¥28.50 CNY at WEIXIN*Cartoleria Sole.' });
    await send(c, url, { title: 'WeChat', text: 'WeChat Pay: paid ¥12.30 at WEIXIN*Libreria Est.' });
    await send(c, url, { title: 'Banca', text: 'Paid 29 JPY at Konbini.' });
    const list = await items(c);
    expect(list.map((t) => [t.currency, Math.abs(t.amount)]).sort()).toEqual([['CNY', 12_300], ['CNY', 28_500], ['JPY', 29_000]]);
  });

  it('113 · il rimborso WeChat in cinese è un’entrata; il pagamento resta un’uscita', async () => {
    const c = await guest();
    const url = await phone(c);
    await send(c, url, { title: 'WeChat', text: '退款到账：28.50 CNY。商户：百货商店。' });
    await send(c, url, { title: 'Banca', text: 'Hai ricevuto un rimborso di 28,50 CNY da Negozio' });
    await send(c, url, { title: 'WeChat', text: '支付成功：10.00 CNY。商户：百货商店。' });
    expect((await items(c)).map((t) => [t.type, t.amount]).sort()).toEqual([['expense', -10_000], ['income', 28_500], ['income', 28_500]]);
  });
});
