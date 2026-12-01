// Nomi leggibili delle app più comuni (pacchetti Android verificati sul Play Store, nomi iOS).
export const KNOWN_APPS: Record<string, string> = {
  'com.revolut.revolut': 'Revolut',
  'com.transferwise.android': 'Wise',
  'com.jago.digitalBanking': 'Jago',
  'id.co.bankbkemobile.digitalbank': 'SeaBank',
  'com.bca': 'BCA',
  'com.grabtaxi.passenger': 'Grab',
  'com.gojek.app': 'Gojek',
  'com.google.android.apps.walletnfcrel': 'Google Wallet',
  'com.apple.Passbook': 'Apple Wallet',
};

/** Le automazioni iPhone non dicono da quale app arriva la notifica: la si ricava dal titolo, se possibile. */
export function guessAppFromTitle(title: string | null | undefined): string | null {
  if (!title) return null;
  const t = title.toLowerCase();
  for (const [pkg, name] of Object.entries(KNOWN_APPS)) if (t.includes(name.toLowerCase())) return pkg;
  return null;
}

export function appLabel(app: string | null | undefined): string | null {
  if (!app) return null;
  if (KNOWN_APPS[app]) return KNOWN_APPS[app];
  const lower = app.toLowerCase();
  for (const [pkg, name] of Object.entries(KNOWN_APPS)) if (pkg.toLowerCase() === lower || name.toLowerCase() === lower) return name;
  return app.includes('.') ? app.split('.').pop() ?? app : app;
}

/** Chiave della fonte di una notifica (per ricordare carta e conto): l'app su Android, il titolo su iPhone. */
/** Fonte precisa: app e titolo insieme (una banca con più carte manda titoli diversi dalla stessa app, caso 64). */
export function titleKey(app: string | null | undefined, title: string | null | undefined): string | null {
  if (!app || !title) return null;
  return `${app}|${title}`.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 160);
}

export function sourceKey(app: string | null | undefined, title: string | null | undefined): string | null {
  const k = (app || title || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
  return k || null;
}

/**
 * Ultime 4 cifre della carta scritte nella notifica («card ending 1111», «carta che termina con 1111», «**1111»):
 * due carte della stessa banca sullo stesso telefono vanno ognuna sul suo conto (caso 300).
 */
export function cardEnding(text: string | null | undefined): string | null {
  const m = /(?:ending(?:\s+in)?|ends\s+(?:in|with)|termina(?:nte)?\s+(?:con|in)|finale|berakhiran|akhiran|[*•xX]{2,})\s*:?\s*(\d{4})\b/i.exec(text ?? '');
  return m ? m[1] : null;
}
