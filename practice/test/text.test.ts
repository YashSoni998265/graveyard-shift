// Weak on purpose: truncate is never tested at exactly `max` characters.
import { describe, expect, it } from 'vitest';
import { slugify, truncate } from '../src/text.ts';

describe('truncate', () => {
  it('keeps short text', () => {
    expect(truncate('hi', 10)).toBe('hi');
  });

  it('cuts long text and ends it with an ellipsis', () => {
    expect(truncate('graveyard shift', 6)).toBe('grave…');
  });
});

describe('slugify', () => {
  it('joins lower-case words with dashes', () => {
    expect(slugify('It Breaks  Your Code!')).toBe('it-breaks-your-code');
  });
});
