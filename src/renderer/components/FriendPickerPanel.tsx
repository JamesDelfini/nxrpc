import type { FriendPickerState, TargetProfileState } from '../../shared/types';
import { formatSanitizedFriendStatus } from '../utils/format';
import { FriendAvatar } from './FriendAvatar';

interface FriendPickerPanelProps {
  friends: FriendPickerState;
  target: TargetProfileState;
  hideErrorBanner?: boolean;
  onRefreshFriends: () => void;
  onSelectTargetProfile: (nsaId: string) => void;
}

/** Displays the Watcher Account's sanitized friend list, active Target Profile binding, and empty-list guidance. */
export function FriendPickerPanel({
  friends,
  target,
  hideErrorBanner = false,
  onRefreshFriends,
  onSelectTargetProfile,
}: FriendPickerPanelProps) {
  const isLoading = friends.status === 'loading';

  return (
    <section className="fw-panel" aria-label="Target Profile Friend Picker">
      <div className="fw-panel-head">
        <h2>Target Profile</h2>
        <div className="fw-picker-actions">
          {target.profile ? (
            <span className="state-badge live" data-testid="active-target-badge">
              Active: {target.profile.name}
            </span>
          ) : (
            <span className="state-badge">No Target Selected</span>
          )}
          <button
            type="button"
            className="footer-btn"
            disabled={isLoading}
            onClick={onRefreshFriends}
          >
            {isLoading ? 'Refreshing…' : '↻ Refresh'}
          </button>
        </div>
      </div>

      {target.notFoundOnFriendList ? (
        <div className="fw-alert warning" role="alert">
          Target Profile not found on friend list. Select another friend or refresh after re-adding.
        </div>
      ) : null}

      {!hideErrorBanner && friends.errorMessage ? (
        <div className="fw-alert error" role="alert">
          {friends.errorMessage}
        </div>
      ) : null}

      {friends.items.length === 0 ? (
        <div className="fw-empty-friends" data-testid="empty-friend-list">
          <div className="fw-empty-title">No friends found on this Watcher Account</div>
          <ol className="fw-checklist">
            <li>Confirm your Watcher Account is linked to a Nintendo Switch profile once.</li>
            <li>Add your main Switch (Target Profile) as a friend and accept the request.</li>
            <li>Click Refresh below once your Switch profile appears on the friend list.</li>
          </ol>
          <button
            type="button"
            className="fw-primary-btn"
            disabled={isLoading}
            onClick={onRefreshFriends}
          >
            {isLoading ? 'Refreshing…' : 'Refresh Friend List'}
          </button>
        </div>
      ) : (
        <div className="fw-friend-list" data-testid="friend-picker-list" role="list">
          {friends.items.map((friend) => {
            const isSelected = friend.nsaId === target.selectedNsaId;
            return (
              <div key={friend.nsaId} role="listitem">
                <button
                  type="button"
                  aria-pressed={isSelected}
                  className={`fw-friend-item ${isSelected ? 'selected' : ''}`}
                  onClick={() => onSelectTargetProfile(friend.nsaId)}
                >
                  <FriendAvatar name={friend.name} imageUri={friend.imageUri} />
                  <div className="fw-friend-meta">
                    <div className="fw-friend-name">{friend.name}</div>
                    <div className="fw-friend-status">{formatSanitizedFriendStatus(friend)}</div>
                  </div>
                  <span className={`state-badge ${isSelected ? 'live' : ''}`}>
                    {isSelected ? 'Selected' : 'Select'}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
