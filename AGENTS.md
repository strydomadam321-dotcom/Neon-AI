# Rules for AI agents working on NEON AI (read first)

## 1. The owner does the testing. Do NOT write or run automated tests.
- Do not write, run or extend tests, test scripts, Playwright or browser checks, profilers or fake servers to verify a change, and do not spend time or tokens on them.
- Make the change, run a plain syntax check (`node --check <file>`), commit and push. That is all the checking you do yourself.
- Then give the owner a short list of exactly what to try by hand (where to click, what they should see, what to tell you if it looks wrong). Say plainly that it has not been tested.
- Do not claim something "works" or "passed". Say what was changed and what still needs the owner's eyes.
- This overrides any older instruction in `CLAUDE.md` that mentions tests, test databases or `npm run test:*`. Old tests that already exist may stay in the repo, but do not rely on them or add more.

## 2. Everything else
See `CLAUDE.md` for how the project works (UI animation rules, update log, sign-ups, limits, OpenID Connect, performance notes, and so on).
