Merges #167, #168, #170, #172.

- #167: every kind is gated by the earshot, and the stage's outward voice half survives a hear-only pair.
- #168: a guest adopts the root's claim, so the role is enforced on every page.
- #170: a held guest's map event is dropped at the channel, like its variable.
- #172: a position counter belongs to a session, not to a peer id.

One conflict, in devices.ts attach and roomworld.ts step: #167 predates the podium's hear-only direction. Kept both rules: every kind is gated by the earshot now, a hear-only pair attaches nothing back, and the stage's own outward half still carries the microphone.

Gates run once on the merged tree, all green: check, lint, format, readme, full test suite (incl. earshot, dispatch-gate, claim-push, 1euro, bands), fe-check, gofmt, go test.
