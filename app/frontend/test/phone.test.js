import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone } from '../lib/phone.js';

test('common ways of typing an Indian mobile number all work', () => {
  for (const typed of ['98765 43210', '098765 43210', '+91 98765-43210', '919876543210']) {
    assert.equal(normalizePhone(typed), '+919876543210');
  }
});

test('things that are not phone numbers are refused', () => {
  for (const typed of ['', '12345', 'call me', '+0123456789']) assert.equal(normalizePhone(typed), null);
});