// Test payment provider stub. No real payment service is ever called in this demo.
// Tokens follow the common "test token" convention:
//   tok_test_ok       -> approved
//   tok_test_decline  -> declined
//   anything else     -> rejected as invalid
import { assertCents } from './money.js';

let sequence = 0;

export function authorize(token, amountCents) {
  assertCents(amountCents, 'payment amount');
  if (token === 'tok_test_ok') {
    sequence += 1;
    return { approved: true, authorizationId: `auth_test_${String(sequence).padStart(6, '0')}` };
  }
  if (token === 'tok_test_decline') {
    return { approved: false, reason: 'card_declined' };
  }
  return { approved: false, reason: 'invalid_token' };
}
