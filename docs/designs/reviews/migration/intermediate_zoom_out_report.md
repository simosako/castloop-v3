# Intermediate zoom out review

[Migration design](../../migration.md) at 06eb4c5. The reviewer read all 13 sources and the first three reports. The uninterrupted review left the design unchanged.

- M1 Major, lines 71–75 and 179–187. Keep Z1. Test 100 and 101 due items with a cover and check the existing limit early. No new queue.
- M2 Major, lines 163, 178 and 188. Consolidate Z2 and I2 into one shared path recognizer.
- M3 Major, lines 73 and 178–182. Keep I1. Use a local pre-transfer record and verify R2 identity after an uncertain upload. No extra server ledger.
- M4 Major, lines 52–75, 169–179 and 192–197. Clarify configuration, publication safeguards, download bounds and alias checks. Reuse scheduling and count due and future items separately.
- M5 Nit, lines 164 and 177. Clarify capability rollout for strict clients.

D3 and D4 already have substantial coverage at lines 177–182, 194 and 213. Test them without duplicating the mechanisms. No new architectural blocker.
