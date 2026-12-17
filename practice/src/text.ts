// Practice code for Graveyard Shift. Its tests (test/text.test.ts) are weak on purpose,
// and issues.json holds the SonarQube issues the crew is asked to fix here.
import type { LineItem } from './pricing.ts';

/** Cuts `text` to at most `max` characters, ending with "…" when it was cut. */
export function truncate(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - 1) + '…';
}

/** Lower case, words joined by "-", anything but letters and digits dropped. */
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0)
    .join('-');
}
