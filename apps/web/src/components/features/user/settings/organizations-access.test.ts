import { describe, it, expect } from 'vitest';
import { organizationsUnlocked } from './organizations-access';

describe('organizationsUnlocked', () => {
  it('unlocks for Creator Pro or for anyone already in an org', () => {
    expect(organizationsUnlocked('free', 0)).toBe(false);
    expect(organizationsUnlocked('free', 1)).toBe(true);
    expect(organizationsUnlocked('creator_pro', 0)).toBe(true);
  });
});
