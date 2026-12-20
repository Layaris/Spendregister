import { isDay } from './time';
import { isCurrencyCode } from './money';

export interface Stage {
  name: string;
  start: string;
  end: string;
  currency: string;
  account_id: string | null;
}

export function readStages(raw: unknown, start: string, end: string): Stage[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list) || list.length > 40) return [];
    const stages: Stage[] = [];
    for (const s of list) {
      if (
        !s ||
        typeof s.name !== 'string' ||
        !s.name.trim() ||
        s.name.length > 80 ||
        !isDay(s.start) ||
        !isDay(s.end) ||
        s.start < start ||
        s.end > end ||
        s.end < s.start ||
        typeof s.currency !== 'string' ||
        !isCurrencyCode(s.currency) ||
        !(s.account_id === null || (typeof s.account_id === 'string' && s.account_id && s.account_id.length < 200))
      )
        return [];
      stages.push({ name: s.name.trim(), start: s.start, end: s.end, currency: s.currency, account_id: s.account_id });
    }
    stages.sort((a, b) => a.start.localeCompare(b.start));
    return stages.some((s, i) => i > 0 && stages[i - 1].end >= s.start) ? [] : stages;
  } catch {
    return [];
  }
}

export function stageFor(stages: Stage[], date: string) {
  const candidates = stages.filter((s) => date >= s.start && date <= s.end);
  return candidates.length === 1 ? candidates[0] : undefined;
}
