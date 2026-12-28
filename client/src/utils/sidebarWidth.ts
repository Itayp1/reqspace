// Import and Recycle bin carry their names from 320 px, the width a new user starts with. A stored width is kept,
// 256 (the old default) too: it cannot be told apart from a chosen 256.
export const storedSidebarWidth = (saved: string | null) => Number(saved) || 320;
