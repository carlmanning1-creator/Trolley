"use client";

import { updateProfile } from "@/lib/mutations";
import type { ProfileRow } from "@/lib/types";

// The 3pm "Tonight: ..." reminder, for whoever wants it every day. Off unless switched on; only
// sent on days with a meal planned. Tonight's cook gets it regardless.
export function MealReminderSetting({ profile }: { profile: ProfileRow | undefined }) {
  if (!profile) return null;
  return (
    <label className="flex min-h-11 items-center justify-between gap-3">
      <span>
        <span className="font-medium">Dinner reminder at 3pm</span>
        <span className="block text-sm text-muted">
          &ldquo;Tonight: Chicken tacos&rdquo;, and how many of its ingredients are still on the list. Whoever&apos;s cooking
          gets it on their night anyway.
        </span>
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={profile.meal_reminder ?? false}
        onChange={(e) => void updateProfile(profile, { meal_reminder: e.target.checked })}
        className="h-6 w-6 shrink-0 accent-[var(--brand)]"
      />
    </label>
  );
}
