import { useEffect, useState } from 'react';

interface FriendAvatarProps {
  name: string;
  imageUri: string | null;
  size?: 'sm' | 'md';
}

/** Renders a sanitized Switch friend avatar with automatic monogram fallback. */
export function FriendAvatar({ name, imageUri, size = 'md' }: FriendAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [imageUri]);

  const initials = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('') || 'NX';

  const safeHttpsUri = imageUri && imageUri.startsWith('https://') ? imageUri : null;
  const className = size === 'sm' ? 'friend-avatar friend-avatar-sm' : 'friend-avatar';

  if (safeHttpsUri && !imgFailed) {
    return (
      <img
        src={safeHttpsUri}
        alt={name}
        className={className}
        onError={() => setImgFailed(true)}
      />
    );
  }

  return (
    <span className={`${className} friend-avatar-fallback`} aria-hidden="true">
      {initials}
    </span>
  );
}
