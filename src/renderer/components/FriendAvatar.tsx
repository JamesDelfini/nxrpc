import { getInitials, HttpsImage } from './HttpsImage';

interface FriendAvatarProps {
  name: string;
  imageUri: string | null;
  size?: 'sm' | 'md';
}

/** Renders a sanitized profile avatar with automatic monogram fallback. */
export function FriendAvatar({ name, imageUri, size = 'md' }: FriendAvatarProps) {
  const initials = getInitials(name, 2);
  const className = size === 'sm' ? 'friend-avatar friend-avatar-sm' : 'friend-avatar';

  return (
    <HttpsImage
      src={imageUri}
      alt={name}
      className={className}
      fallback={
        <span className={`${className} friend-avatar-fallback`} aria-hidden="true">
          {initials}
        </span>
      }
    />
  );
}
