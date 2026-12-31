// Run with `npm test` (Node's own test runner, which strips the TypeScript types).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {damascusToIso, emptyDraft, emptyRules, fromRules, isoToDamascus, toBody, toRules} from './draft.ts';

test('Damascus time is UTC+3 all year', () => {
  assert.equal(damascusToIso('2026-12-31T09:30'), '2026-12-31T06:30:00.000Z');
  assert.equal(damascusToIso('2026-07-01T00:15'), '2026-06-30T21:15:00.000Z');
  assert.equal(isoToDamascus('2026-12-31T06:30:00.000Z'), '2026-12-31T09:30');
});

test('only the phone rules that are set are sent, with numbers as numbers', () => {
  assert.deepEqual(toRules(emptyRules()), {});
  const rules = {...emptyRules(), battery: 'limited' as const, tripsAtLeast: '3', builds: ['apk' as const], carScreen: true};
  assert.deepEqual(toRules(rules), {battery: 'limited', tripsAtLeast: 3, builds: ['apk'], carScreen: true});
  assert.deepEqual(toRules(fromRules(toRules(rules))), toRules(rules));
});

test('each target keeps only what it needs; a test has no schedule', () => {
  const d = {
    ...emptyDraft('11111111-1111-4111-8111-111111111111'),
    titleAr: 'عنوان',
    bodyAr: 'نص',
    tap: {target: 'place', value: ' الأمويين ', lat: '33.51', lon: '36.29'},
    buttons: [{target: 'search', value: 'صيدلية', lat: '1', lon: '2', labelAr: 'ابحث', labelEn: 'Search'}],
    audience: 'users' as const,
    userIds: ['u1'],
    sendAt: '2026-12-31T09:30',
  };
  const kinds = {place: 'place', search: 'text'} as const;
  const body = toBody(d, kinds);
  assert.deepEqual(body.tap, {target: 'place', lat: 33.51, lon: 36.29, value: 'الأمويين'});
  assert.deepEqual(body.buttons, [{target: 'search', value: 'صيدلية', labelAr: 'ابحث', labelEn: 'Search'}]);
  assert.deepEqual(body.audience, {audience: 'users', userIds: ['u1'], signIn: []});
  assert.equal(body.sendAt, '2026-12-31T06:30:00.000Z');
  const t = toBody(d, kinds, true);
  assert.equal(t.test, true);
  assert.equal(t.sendAt, undefined);
});
