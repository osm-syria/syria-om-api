// Run with `npm test` (Node's own test runner, which strips the TypeScript types).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {splitLinks} from './links.ts';

test('web addresses become links, without the punctuation after them', () => {
  assert.deepEqual(splitLinks('See https://example.org/a?b=1. Thanks'), [
    {text: 'See '},
    {text: 'https://example.org/a?b=1', href: 'https://example.org/a?b=1'},
    {text: '. Thanks'},
  ]);
  assert.deepEqual(splitLinks('www.osm.org، شكراً'), [
    {text: 'www.osm.org', href: 'https://www.osm.org'},
    {text: '، شكراً'},
  ]);
});

test('phone numbers become tel: links, short numbers stay text', () => {
  assert.deepEqual(splitLinks('اتصل على +963 944 123 456'), [
    {text: 'اتصل على '},
    {text: '+963 944 123 456', href: 'tel:+963944123456'},
  ]);
  assert.deepEqual(splitLinks('Road 12345 km 40'), [{text: 'Road 12345 km 40'}]);
});

test('text without links is one piece', () => {
  assert.deepEqual(splitLinks('الطريق مغلق'), [{text: 'الطريق مغلق'}]);
  assert.deepEqual(splitLinks(''), []);
});
