import type { OnlinePresenceState, SanitizedFriendGame } from './types';

/**
 * Resolves the actively running game from a sanitized Coral presence state.
 * In Nintendo Coral, `ONLINE` means the user is in an application (e.g. single-player title)
 * and `PLAYING` means they are in an application with an active online multiplayer session;
 * both represent an active game whenever `game` is populated.
 */
export function getActivePresenceGame(
  state: OnlinePresenceState,
  game: SanitizedFriendGame | null,
): SanitizedFriendGame | null {
  return (state === 'PLAYING' || state === 'ONLINE') && game !== null ? game : null;
}
