// Exported from the Claude Code session that built Bellwether (workflow run wf_c56c2dc0-fab).
// Workflow: escrow-publish. First run: 2026-12-05 22:30 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'escrow-publish',
  description: 'Publish the escrow live run (escrow runbook section 6 items 1-5), then independent verification and fixes',
  phases: [{ title: 'Implement' }, { title: 'Verify' }, { title: 'Fix' }],
}
const FACTS = `Repo /home/user/bellwether. Follow docs/escrow-runbook.md section 6, items 1 to 5 EXACTLY (read the whole section and section 4.9 first). Do NOT commit, push or deploy (item 6 is the operator's). Send no transaction. Never read or print /mnt/project-files/hackathon/secrets/. NEVER edit anything under docs/planning/. Keep README 'How it was built' and the conflict-of-interest sentence byte-identical.
Facts (the escrow live run finished Sat 5 Dec 2026, all read on chain by the operator):
- Report: packages/escrow/state/arbitrumSepolia-escrow-report.json ended 'all checks passed': epoch 0 final, r = 0/3, disputes #245=2 #246=2 #247=2 (all As promised); payments 9 (0 held); TokenStore 0; payout key 0.18 USDC captured; no refunds because r-hat = 0. Item 1 says to commit packages/escrow/data/escrow-report-arbitrumSepolia.json: copy the report from state/ to data/ if live.ts did not already write it there (check where it is), and copy state/arbitrumSepolia-escrow-deployment.json to data/escrow-deployment-arbitrumSepolia.json. Check neither contains anything secret (no private keys).
- Deployment: vault 0xbBC214d8aD2DEABBe301bf55D20a42EDcB6Fa16A, operator 0x19f280cAbE6439DdD64663d95F3be7d85939b82a, TokenStore 0x89db8Fa1EA19EC23C812A736f49aD918b7E46153, payout key 0xE75bFc1Fb5DB18022B7Be6b73A569875A886E396.
- 9 buyers HD 9200-9208 paid 0.02 USDC each via x402 auth-capture; first authorize tx (buyer 9200) 0xacb1317ffcbfdbf38bb78b1b299280853ccb7b25be0d16c8a8b65c6e08d31e8a.
- Lifecycle: commit 0x49a2ef9d77e119a0f4d3d55c711f824da6adbbae8d7b4be480cb94626de7406d, close 0xdfd8ffa212ef0dc4883c3793956ca0a94ef62c8861eee59789b220fa8cc83ff7, requestRandomness 0xd956287be9423febc4fee9d5ab4c53f467e6578b7b9f7bae6cf33bd5b3084753, drawSample 0xb826fa77dede946d5ef76c9e9785b5fd2d956424c07f0b425f80ba72b519bb7f, fileDisputes 0xf2fa3f84bac774e4614f70ba5a7f62311669fc5089d13c9fc237e6a02b683f09, finalize 0xd1fca48bd9ea956e1fc78a03f284ce93b8275ceae12e9706ac5ae8f680c95c1c, settleBatch 0x89f39aa30d48b5f06d2d57b4f82d188b91796b9a8b2049769ffdef1cc70d2133, withdrawFees (0.00081 ETH back to deployer) 0x638ad7b8d8ebd13aa18627fdb44f4ef2abb331fbb40b91c2d9903590b19a12ee.
- Disputes: #245 slot 0 sale 8, #246 slot 1 sale 1? NO: #246 slot 1 sale 0, #247 slot 2 sale 2. Case pages https://v2-testnet.kleros.builders/#/cases/<id>/overview. No refusal, spare unused.
- Labels (now publishable, all cases ruled), from the seller log: sales 0,1,2 honest; 3,4,5 cheat (wrong citation, default kind); 6,7,8 honest. So 3 of 9 cheats, the random sample (sales 8, 0, 2) drew only honest sales, and the court ruled all three As promised: it agreed with every label. r-hat = 0/3, so buyers got 0 back and the seller got all 0.18 USDC by capture. Be honest about this: the run proves the escrow rail end to end (authorize, court, settle by capture/void) but, like any small sample, it missed the 3 cheats; refunds by void are exercised on forks (section 7) only. Do not overclaim 'each buyer got r-hat back' as if money moved: say r-hat = 0 so each buyer's refund was 0.
- Juror: check who voted in 245-247 (read-only; e.g. the dashboard sale panel logic or KlerosCore/DisputeKit events). If only 0x245314a76FC9b8e48Fea7Abb3B9B07E34E13d8C6 voted, README/site lines that say one AI juror cast every vote in cases 226-244 may stay as they are (the escrow cases are separate and not on the dashboard); otherwise mention who voted in the escrow section.
- Item 5: keep escrow r-hat out of ENS, showcase and dashboard.
- Credits (item 4): Diogo (kleros-x402 escrow deployment, x402 auth-capture patch, collect-only custom operator), Coinbase commerce-payments v1.1, @x402/* 2.33.0.`

phase('Implement')
const impl = await agent(`${FACTS}\n\nTASK: carry out escrow runbook section 6 items 1-5. Also grep README.md, TESTING.md, docs/submission.md, docs/live-demo.md, docs/security/*.md, packages/escrow/README.md and docs/CREDITS.md for any remaining claim that the escrow run is planned / not yet run / fork-only and fix each that is now false (true history may stay). Run pnpm --filter @bellwether/escrow test and typecheck if you touched code (you should not need to). Return every file and line you changed and anything you could not do.`, { label: 'implement', phase: 'Implement' })

phase('Verify')
const V = { type: 'object', properties: { problems: { type: 'array', items: { type: 'object', properties: { where: { type: 'string' }, wrong: { type: 'string' }, right: { type: 'string' }, evidence: { type: 'string' } }, required: ['where', 'wrong', 'right', 'evidence'] } }, summary: { type: 'string' } }, required: ['problems', 'summary'] }
const check = await agent(`${FACTS}\n\nThe implementer reports:\n${impl}\n\nYou are an independent verifier. Check the git diff in /home/user/bellwether: every tx hash and address exists on Arbitrum Sepolia and is the step it is labelled as (read-only cast/viem), every number matches the report file and the facts, no overclaim about refunds, the README table row has no '|' inside it and renders, links resolve (relative links against git ls-files), no secret or private key in the committed data files, docs/planning untouched, nothing escrow-related added to ENS/showcase/dashboard. Edit nothing. Report concrete problems only.`, { label: 'verify', phase: 'Verify', schema: V })
let fix = 'nothing to fix'
if (check && check.problems.length) {
  phase('Fix')
  fix = await agent(`${FACTS}\n\nThe implementer reports:\n${impl}\n\nAn independent verifier found:\n${JSON.stringify(check.problems, null, 1)}\n\nCheck each yourself, fix the real ones, no commit/deploy/transactions. Return what you fixed and rejected.`, { label: 'fix', phase: 'Fix' })
}
return { impl, verify: check, fix }
