---
inclusion: always
---

# I decide the expected outcomes

- I (Ahmed Habibovic) decide which outcome each case should have. The `expected` value of an earlier case is an owner-approved promise.
- When an audit or test fails, keep the earlier expectation. Fix the later policy or the checker. Never edit `expected`, delete a protected case, or loosen `test/protected-promise.test.mjs` to make a failure pass.
- If a promise seems wrong, report the case, the facts, the later clause and the conflict, then ask me. Do not change policy intent yourself.
- A `reversed` result in the CLI report is a valid finding and exits 0. Only the protected-promise test turns it into a failure.
- Record my approval only when I give it.
