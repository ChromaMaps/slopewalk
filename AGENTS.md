# For assistants

Before starting, read `HANDOFF.md` and issue 6 in the private repository [ChromaMaps/command-center](https://github.com/ChromaMaps/command-center). They hold the owner's decisions, the unfinished work and the rules for going live. If you cannot open them, tell the owner before changing anything.

- **Small fix that passes the tests:** push to `main`, then tell the owner.
- **Anything that changes how the app looks or works:** show the owner first.
- **Deleting, privacy, accounts, access, costs, signing or releases:** always ask.

When you finish, update the command center as `HANDOFF.md` describes. Never commit client names, client data, passwords or personal paths.

## This app

- Tests: `node --test tests/*.test.mjs`, and the browser tests in `tests/browser/README.md`.
- Every push to `main` redeploys the multiplayer relay and briefly drops open rooms. Do not push during a live session.
