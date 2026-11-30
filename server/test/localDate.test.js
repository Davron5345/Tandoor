import { test } from 'node:test';
import assert from 'node:assert/strict';
import { businessDateIso, addDaysIso, BUSINESS_TIME_ZONE } from '../localDate.js';

test('business date uses Asia/Tashkent, not UTC', () => {
  assert.equal(BUSINESS_TIME_ZONE, process.env.APP_TIMEZONE || 'Asia/Tashkent');
  // 30.11 20:30 UTC = 01.12 01:30 в Ташкенте (UTC+5)
  assert.equal(businessDateIso(new Date('2026-11-30T20:30:00Z')), '2026-12-01');
  assert.equal(businessDateIso(new Date('2026-11-30T18:59:00Z')), '2026-11-30');
});

test('addDaysIso shifts calendar dates across months and years', () => {
  assert.equal(addDaysIso('2026-12-01', -3), '2026-11-28');
  assert.equal(addDaysIso('2026-12-30', 3), '2027-01-02');
});
