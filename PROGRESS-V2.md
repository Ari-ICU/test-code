# Donghua Studio V2 implementation

## Baseline
- Both production builds passed. The sandbox blocked the NestJS loopback listener. The rerun reached the phase 1 security checks. The old suite used shared runtime directories and called destructive clearJobs. Jobs and uploads were empty when inspected afterwards. Prior contents are unknown.
- New test runner in backend/test/isolated-suite.js copies code and tests into a fresh temporary workspace for npm test.
- No account authorization, model API, migration or live browser prompt is needed for the regression suite.

## Checklist
1. In progress — durable job lifecycle, isolation and restart tests.
2. Browser queues and workforce checkpoints.
3. Series library, terminology and memory.
4. Translation and reviewer contracts.
5. Studio and review controls.
6. Export and voice dialogue.
7. Regression, documentation and outstanding verification.
