// Keyboard model of a WAI-ARIA tablist (automatic activation): arrows wrap, Home/End jump.
// Pure module so it can be unit-tested with `node --test`.

/** Index of the tab a key moves to from `index`, or null if the key does nothing. */
export function tabFromKey(key: string, index: number, count: number): number | null {
  if (count < 1) return null
  switch (key) {
    case 'ArrowRight':
      return (index + 1) % count
    case 'ArrowLeft':
      return (index - 1 + count) % count
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}
