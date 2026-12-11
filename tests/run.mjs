// Node runner: `node tests/run.mjs` (exit code 1 on any failure).
import { defineTests } from './cases.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS:', name); }
  catch (e) { failed++; console.error('FAIL:', name, '->', e.message); }
}
function assertEq(a, b) { if (a !== b) throw new Error(`Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

defineTests(test, assertEq);
console.log(`\nTotal: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
