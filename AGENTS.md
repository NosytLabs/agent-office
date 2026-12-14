# AGENTS.md — Agent Office

Local AI agent dashboard for Hermes/OpenCode/Claude Code/Codex/Gemini CLI: pixel-art office showing which agents work/wait/run subagents, tokens/cost, session activity.

## Run / test
`npm test` (node --test suite), `npm run test:browser:original`, `npm run test:browser:studio`, `npm run check`. Setup: docs/setup.md.

## Rules for agents
- Read README.md first; it is authoritative over this file.
- Do not commit node_modules, build output, Logs/, or Temp/.
- Verify changes by running the repo's own tests/build before committing.
- One logical change per commit; push to main unless a branch workflow is documented.
