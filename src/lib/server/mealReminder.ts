import "server-only";
import { admin } from "@/lib/server/auth";
import { sendToPeople } from "@/lib/server/push";
import { FIRST_HOUR, LAST_HOUR, reminderBody, sydneyNow } from "@/lib/mealReminderText";

// The 3pm "Tonight: ..." reminder. Vercel calls this on a schedule (vercel.json). Anyone could
// call the route, so it guards itself: it only acts in the afternoon (Sydney time), and each
// person gets at most one a day, claimed in meal_reminders_sent before anything is sent.

export async function sendMealReminders(at = new Date()): Promise<{ sent: number; skipped?: string }> {
  const { day, hour } = sydneyNow(at);
  if (hour < FIRST_HOUR || hour > LAST_HOUR) return { sent: 0, skipped: "not the afternoon" };
  const db = admin();

  const { data: people } = await db.from("profiles").select("id, household_id").eq("meal_reminder", true);
  let sent = 0;
  const households = [...new Set((people ?? []).map((p) => p.household_id as string))];
  for (const hh of households) {
    const { data: plan } = await db
      .from("meal_plan_days")
      .select("kind, meal_id, added_item_ids, ingredients_added_at")
      .eq("id", `${hh}:${day}`)
      .maybeSingle();
    if (plan?.kind !== "meal" || !plan.meal_id) continue;
    const { data: meal } = await db.from("meals").select("name").eq("id", plan.meal_id).maybeSingle();
    if (!meal) continue;

    const ids = (plan.added_item_ids ?? []) as string[];
    const { count: stillOnList } = ids.length
      ? await db.from("list_items").select("id", { count: "exact", head: true }).in("id", ids).eq("checked", false).is("deleted_at", null)
      : { count: 0 };
    const { count: needed } = await db
      .from("meal_ingredients")
      .select("id", { count: "exact", head: true })
      .eq("meal_id", plan.meal_id)
      .eq("is_pantry", false)
      .is("deleted_at", null);
    const body = reminderBody(stillOnList ?? 0, Boolean(plan.ingredients_added_at), (needed ?? 0) > 0);

    for (const p of (people ?? []).filter((x) => x.household_id === hh)) {
      // Claim today's reminder for this person first; if it's already claimed, it's gone.
      const { data: claimed } = await db
        .from("meal_reminders_sent")
        .upsert({ profile_id: p.id, day }, { onConflict: "profile_id,day", ignoreDuplicates: true })
        .select("profile_id");
      if (!claimed?.length) continue;
      const r = await sendToPeople([p.id as string], { title: `Tonight: ${meal.name}`, body, tag: `meal-${day}`, url: "/" });
      sent += r.sent;
    }
  }
  return { sent };
}
