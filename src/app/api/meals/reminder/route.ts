import { sendMealReminders } from "@/lib/server/mealReminder";

// Called by the 3pm schedule in vercel.json. Safe to call any time: see sendMealReminders.
export async function GET() {
  return Response.json(await sendMealReminders());
}
