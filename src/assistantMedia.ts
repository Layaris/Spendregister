/** Riduce la foto (lato lungo 1600 px, JPEG) prima di mandarla: più veloce e meno costosa. */
export async function shrink(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, ko) => {
      const i = new Image();
      i.onload = () => ok(i);
      // Un messaggio che si legge: l'evento del browser non ne ha uno e lo Scontrino restava muto (22 dic 2026).
      i.onerror = () => ko(new Error('Non riesco ad aprire questa immagine. Prova con una foto o uno screenshot (JPG o PNG).'));
      i.src = url;
    });
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export type Recognition = {
  lang: string;
  interimResults: boolean;
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onend: () => void;
  onerror: () => void;
  start: () => void;
  stop: () => void;
};
export const SpeechCtor = (): (new () => Recognition) | null => {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};

// La foto scelta tenendo premuto + (src/TabBar.tsx): l'Assistente la prende appena si apre, o subito se è già aperto.
let handed: File | null = null;
let taker: ((photo: File) => void) | null = null;
export function handPhoto(photo: File) {
  if (taker) taker(photo); else handed = photo;
}
/** La funzione che torna smette di prenderle. */
export function takePhotos(take: (photo: File) => void): () => void {
  taker = take;
  if (handed) take(handed);
  handed = null;
  return () => { taker = null; };
}
