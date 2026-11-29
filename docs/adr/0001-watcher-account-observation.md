---
status: accepted
---

# Observe Gameplay via a Watcher Account

To avoid tying the user's main Nintendo Account credentials to unofficial client attestation and to ensure lifetime playtime is never exposed, the app authenticates a free secondary `Watcher Account` and polls its friend list for the selected `Target Profile`. On ingestion in the Main process, `totalPlayTime` and `firstPlayedAt` are stripped immediately before constructing a `Presence Snapshot`.

## Consequences

- Onboarding requires linking the `Watcher Account` to a Switch profile once to establish friend-list visibility and adding the `Target Profile` as a friend.
- Because friend-list telemetry does not distinguish Switch sleep from brief network drops, temporary non-playing transitions are absorbed by a local `Grace Period`.
