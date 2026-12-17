import { redirect } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { TimezoneDetector } from "@/components/timezone-detector";
import { auth } from "@/lib/auth";
import { getCurrentUser } from "@/lib/data/user";
import { hasAnyCategories } from "@/lib/data/onboarding";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // The session (a JWT, no database) gives the user id, so the user row and
  // the onboarding check load in parallel instead of one after the other.
  const sessionUserId = (await auth())?.user?.id;
  const [user, hasCategories] = await Promise.all([
    getCurrentUser(),
    sessionUserId ? hasAnyCategories(sessionUserId) : false,
  ]);

  if (user && (!user.name || !hasCategories)) {
    redirect("/onboarding");
  }

  return (
    <AppShell user={user ? { name: user.name ?? "", email: user.email } : null}>
      {user && <TimezoneDetector currentTimezone={user.timezone ?? null} />}
      {children}
    </AppShell>
  );
}
