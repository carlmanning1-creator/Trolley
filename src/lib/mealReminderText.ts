// When the 3pm dinner reminder goes and what it says. Kept apart from the server code so it
// can be tested on its own.

const ZONE = "Australia/Sydney";
export const FIRST_HOUR = 15;
export const LAST_HOUR = 17; // still sends if the scheduler runs late, until 6pm

export function sydneyNow(at = new Date()): { day: string; hour: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-AU", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

export function reminderBody(stillOnList: number, ingredientsAdded: boolean, hasIngredients: boolean): string {
  if (stillOnList > 0) return `${stillOnList} ${stillOnList === 1 ? "ingredient is" : "ingredients are"} still on the list`;
  if (hasIngredients && !ingredientsAdded) return "Its ingredients haven't been added to the list";
  return "Everything for it is bought";
}
