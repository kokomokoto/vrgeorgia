import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { tourIdFromLink } from '../src/utils/tourAccess.js';

describe('tourIdFromLink', () => {
  test('reads the tour id from a public viewer link', () => {
    assert.equal(
      tourIdFromLink('https://api.vhome.ge/v/6f4bf00e-7868-416f-a9d5-b432dc73879c'),
      '6f4bf00e-7868-416f-a9d5-b432dc73879c'
    );
  });

  test('returns empty string when the link has no tour id', () => {
    assert.equal(tourIdFromLink('https://api.vhome.ge/embed'), '');
    assert.equal(tourIdFromLink(''), '');
  });
});