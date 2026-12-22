import spriteUrl from './assets/ledgy-icons.svg?no-inline';

// Chiavi usate anche dalle categorie già salvate o importate dai backup.
export const ICON_NAMES = [
  'back', 'next', 'down', 'close', 'plus', 'up-arrow', 'down-arrow', 'backspace', 'search',
  'filters', 'basket', 'home', 'list', 'chart', 'stats', 'more', 'dots', 'eye', 'sparkle', 'bolt',
  'check', 'verified', 'camera', 'phone', 'download', 'mic', 'rules', 'gear', 'inbox', 'trash',
  'copy', 'warn', 'bell', 'offline', 'cash', 'coins', 'leaf', 'user', 'inout', 'moneybag', 'growth',
  'days', 'piggy', 'food', 'bag', 'car', 'scooter', 'heart', 'bank', 'income', 'transfer',
  'question', 'repeat', 'health', 'ticket', 'plane', 'book', 'briefcase', 'family', 'gift', 'paw',
  'wallet', 'calendar', 'note', 'store', 'card', 'tag', 'star', 'coffee',
  // Sottocategorie e azioni
  'burger', 'glass', 'box', 'key', 'bulb', 'drop', 'flame', 'wifi', 'wrench', 'washer', 'building', 'taxi', 'bus', 'train', 'boat', 'fuel', 'plug', 'parking', 'shirt', 'laptop', 'sofa', 'palette', 'play', 'love', 'gamepad', 'cloud', 'pill', 'tooth', 'glasses', 'scissors', 'bottle', 'dumbbell', 'mountain', 'bed', 'passport', 'cap', 'split', 'send', 'select', 'info', 'target',
];

const available = new Set(ICON_NAMES);

export function Icon({ name, size = 22, label }: { name: string; size?: number; label?: string }) {
  const key = available.has(name) ? name : 'dots';
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" focusable="false"
      aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label}>
      <use href={`${spriteUrl}#ledgy-${key}`} />
    </svg>
  );
}
