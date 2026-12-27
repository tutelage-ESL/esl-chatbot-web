import { prisma } from "../../config/database.ts";
import { cacheKeys, deleteCache } from "../../config/cache.ts";

type SignedInUser = {
  id: string;
  emailVerified: boolean;
  subscription: { plan: string; status: string } | null;
};

/**
 * Keeps "verified email ⇒ FREE tier active" true at every sign-in, not only at the moment
 * of verification. Without it, a verified account whose FREE row is INACTIVE for any
 * historical reason stays locked out of the AI tutor forever.
 *
 * Only FREE + INACTIVE is touched: paid, CANCELLED and PAST_DUE rows are left alone. Bans use
 * `isActive`, which callers check first. Updates `user.subscription` so the response is right.
 */
export async function activateFreeTierIfStuck(user: SignedInUser): Promise<void> {
  if (!user.emailVerified || user.subscription?.plan !== "FREE" || user.subscription.status !== "INACTIVE") return;
  await prisma.subscription.updateMany({
    where: { userId: user.id, plan: "FREE", status: "INACTIVE" },
    data: { status: "ACTIVE" },
  });
  user.subscription.status = "ACTIVE";
  await deleteCache(cacheKeys.authUser(user.id));
}
