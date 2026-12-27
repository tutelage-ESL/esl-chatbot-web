// What other people see when an internal (stealth) account writes something in a class.
// The text stays readable, but nothing in it leads back to the hidden account.

const HIDDEN_AUTHOR = {
  id: "00000000-0000-0000-0000-000000000000",
  displayName: "Tutelage Team",
  avatarUrl: null,
} as const;

/** Prisma select for a content author. Always pass the result through `publicAuthor`. */
export const AUTHOR_SELECT = { id: true, displayName: true, avatarUrl: true, isInternal: true } as const;

export type RawAuthor = { id: string; displayName: string; avatarUrl: string | null; isInternal: boolean };
export type PublicAuthor = Omit<RawAuthor, "isInternal">;

/** Drops `isInternal` (never serialized) and masks a stealth author for everyone but themselves. */
export function publicAuthor({ isInternal, ...author }: RawAuthor, viewerId: string | null): PublicAuthor {
  return isInternal && author.id !== viewerId ? { ...HIDDEN_AUTHOR } : author;
}
