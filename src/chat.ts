// La conversazione con l'Assistente. Vive qui e non nella pagina: l'AI può metterci decine di secondi, e cambiando schermata
// intanto la risposta (o le spese lette da uno scontrino) andava persa (audit del 30 dic 2026).
import { readStored } from './util';

export interface Draft {
  /** Invio tentato: l'esito può essere incerto, la bozza non si modifica più. */
  tried?: boolean;
  account_id?: string | null; type: 'expense' | 'income'; amount: number; currency: string; merchant: string | null;
  date: string; time: string | null; note: string | null; category_id: string | null; cid?: string; done?: boolean;
}
export interface Msg { role: 'user' | 'assistant'; text?: string; image?: boolean; drafts?: Draft[]; saved?: number; error?: string }
/** `saving`: i messaggi le cui bozze si stanno registrando. `round` cambia quando cambia il profilo. */
export interface Chat { msgs: Msg[]; busy: boolean; saving: ReadonlySet<number>; round: number }

const KEY = 'ledgy-chat';
let chat: Chat | null = null;
const listeners = new Set<() => void>();

export const getChat = (): Chat => (chat ??= { msgs: readStored<Msg[]>('session', KEY, []), busy: false, saving: new Set(), round: 0 });

/** `round`: di quale conversazione è ciò che arriva; se intanto è cambiato il profilo non vale più. */
export function changeChat(change: (c: Chat) => Partial<Chat>, round = getChat().round) {
  const now = getChat();
  if (round !== now.round) return;
  chat = { ...now, ...change(now) };
  if (chat.msgs !== now.msgs) try { sessionStorage.setItem(KEY, JSON.stringify(chat.msgs.slice(-30))); } catch { /* ignora */ }
  for (const fn of listeners) fn();
}

export function onChat(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** All'uscita e al cambio di profilo (`clearCache` in src/api.ts). */
export function forgetChat() {
  if (chat) chat = { msgs: [], busy: false, saving: new Set(), round: chat.round + 1 };
  try { sessionStorage.removeItem(KEY); } catch { /* niente */ }
  for (const fn of listeners) fn();
}
