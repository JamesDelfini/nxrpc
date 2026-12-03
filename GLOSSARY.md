# nxrpc

A local-first desktop companion that observes a Nintendo Switch profile's live gameplay presence via a secondary friend account and mirrors sanitized session activity to Discord Rich Presence.

## Language

**Watcher Account**:
A free secondary Nintendo Account authenticated in the app whose friend list is observed to track gameplay presence.
_Avoid_: Dummy account, alt, bot, service account

**Target Profile**:
The specific Nintendo Switch profile on the Watcher Account's friend list whose active title is mirrored to Discord.
_Avoid_: Main account, friend, user

**Auth Session**:
The authenticated Nintendo credential and token state belonging to the Watcher Account.
_Avoid_: Session, login

**Play Session**:
A single continuous gameplay period for one title on the Target Profile, timed locally from initial detection until ended or replaced by another title.
_Avoid_: Session, game session, timer

**Grace Period**:
A bounded window after the Target Profile stops reporting active gameplay during which the current Play Session stays alive across brief connection drops or short console sleep breaks.
_Avoid_: Cooldown, debounce, pause timeout

**Presence Snapshot**:
A sanitized record of the Target Profile's current online state and active title with lifetime playtime and first-played metadata excluded.
_Avoid_: Status, payload, friend object

**Attestation Provider**:
An external or self-hosted service that signs and encrypts Nintendo online presence requests on behalf of the client without ever receiving the Watcher Account's long-lived credentials.
_Avoid_: f-server, proxy, bypass
