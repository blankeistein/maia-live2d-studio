const OPT_DIST_WEBP_RE =
  /^\.\/assets\/opt\/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)\.[0-9a-f]{8}\.webp$/;

/**
 * Restore the original unoptimized `.png` path for a build-time lossless WebP
 * asset emitted by `scripts/deploy/optimize-dist.mjs`, leaving all other URLs
 * (unoptimized `.png`, native `.webp`, remote URLs, query strings, traversal) untouched.
 */
export function resolvePartDownloadHref(src: string): string {
  const match = OPT_DIST_WEBP_RE.exec(src);
  if (!match) return src;
  const rel = match[1];
  if (rel.split('/').some((seg) => seg === '.' || seg === '..')) {
    return src;
  }
  return `./${rel}.png`;
}
