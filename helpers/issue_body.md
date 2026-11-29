Security: a guest page never adopts a role, so every admin-gated frame is unenforced there

A guest page never adopts a role at all, so `isAdmin(peer.id)` is false for every peer on every non-root page, and every admin-gated frame is unenforced there.

Source: red-team audit of `origin/main`, threat model (a).

**Severity: medium.** Security-relevant correctness: it *disables* a control rather than granting one.

## What happens

`client/src/gate.ts:298-317` — `sealedOnClaim` refuses every step on a page that is not the room's root:

- step 0 (`:299`) needs `isRootOwner(root)` — the page's own fingerprint must equal the room id's;
- step 1 (`:307`) needs `isRootOwner(root)` **and** `state.auth.by === state.self`;
- step ≥2 (`:313`) needs `state.auth.n >= 0`, i.e. a previous step already adopted — which a non-root page can never reach because 0 and 1 both failed first.

So a guest that joins a rooted room sits at `state.auth.n === -1` for the whole call.

The tree already knows this and pinned it: `client/tools/claim-push-test.mjs:219-256` asserts exactly this outcome and says so in a comment —

> a guest page in a rooted room still adopts no claim: the gate, not the delivery.

and `tools/gate-e2e.js:132-171` works around it by asserting only that the list *arrives*, never that a non-root page acts on it.

## What it breaks

`isAdmin(peer.id)` (`util.ts:43`) is false for every peer on every guest page. So every check built on it is dead there, and the ones the audit could reach are:

- `gate.ts:356` — the `lower` (lower a guest's hand) check;
- `gate.ts:514` — the admit path;
- `handshake.ts:1014` — the waiting-switch frame.

The concrete consequence that is not theoretical: **two pages of one room can disagree about the waiting switch**, because the page that set it is the root and acted, while every guest silently ignored the same frame. Whether that is exploitable depends on the room, but a control whose enforcement depends on which page you are is not a control.

## Not the same as the passphrase budget finding

This is not "the claim is forgeable". The claim path is signature-checked and the root rule is right. It is that the *adoption* rule requires a property only one page in the room has, so the room never reaches agreement.

## The fix needs a decision, not a patch

Two shapes, and the choice belongs to the design, not to a worker:

1. **Adopt, then verify.** A non-root page adopts a step whose signature verifies against the admin list it already holds, and refuses one that does not. That makes every page agree and keeps the root as the only page that can *originate* step 0.
2. **Keep the gate and remove the dead checks**, documenting honestly that the admin controls are enforced only by the root's page and that a guest page cannot enforce them.

Option 1 is what the room wants; option 2 is what the code currently pretends. Filing this as the decision, with the audit's evidence, rather than picking one.

## Acceptance

- A guest joining a rooted room reaches the same `state.auth.n` as the root within one step.
- `isAdmin(peer.id)` is true on a guest page for a guest the root made an admin.
- Two pages of one room cannot disagree about the waiting switch.
- `claim-push-test.mjs:219-256` is rewritten to assert adoption, or deleted with a note explaining why the old assertion was correct.
