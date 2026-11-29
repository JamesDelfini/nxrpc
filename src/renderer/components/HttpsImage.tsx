import { useEffect, useState, type ReactNode } from 'react';

/** Returns the URI only when it parses cleanly as an https:// URL. */
export function toSafeHttpsUri(imageUri: string | null): string | null {
  if (!imageUri || !imageUri.startsWith('https://')) {
    return null;
  }
  try {
    const parsed = new URL(imageUri);
    return parsed.protocol === 'https:' ? imageUri : null;
  } catch {
    return null;
  }
}

/** Extracts uppercase monogram initials from a label for fallback artwork/avatars. */
export function getInitials(label: string, maxChars: number, fallback = 'NX'): string {
  const initials = label
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, maxChars)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  return initials || fallback;
}

interface HttpsImageProps {
  src: string | null;
  alt: string;
  className?: string;
  fallback: ReactNode;
}

/** Renders an https:// image with automatic fallback when URI is missing, non-HTTPS, or fails to load. */
export function HttpsImage({ src, alt, className, fallback }: HttpsImageProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  const safeHttpsUri = toSafeHttpsUri(src);
  if (safeHttpsUri && !imgFailed) {
    return (
      <img
        src={safeHttpsUri}
        alt={alt}
        className={className}
        onError={() => setImgFailed(true)}
      />
    );
  }
  return <>{fallback}</>;
}
