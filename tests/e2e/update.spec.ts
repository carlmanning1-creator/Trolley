import { expect, test } from "@playwright/test";
import {
  createTestHousehold,
  createTestPerson,
  removeTestHousehold,
  removeTestPerson,
  signInThroughUi,
  type TestHousehold,
  type TestPerson,
} from "./helpers";

let house: TestHousehold;
let person: TestPerson;

test.beforeAll(async () => {
  house = await createTestHousehold();
  person = await createTestPerson("Updater", house.id);
});
test.afterAll(async () => {
  await removeTestPerson(person);
  await removeTestHousehold(house);
});

test("an old copy of Trolley left open after an update gets a clear message, not an endless spinner", async ({ context }) => {
  const page = await context.newPage();
  await signInThroughUi(page, person);
  await expect(page.getByLabel("Add an item")).toBeVisible({ timeout: 20_000 });

  // Stand in for a forgotten tab still on an older version: delete the phone's copy, then hold
  // it open at an old version without ever letting go.
  const old = await context.newPage();
  await old.goto("/manifest.webmanifest");
  await page.close();
  await old.evaluate(async (name) => {
    await new Promise<void>((resolve) => {
      const del = indexedDB.deleteDatabase(name);
      del.onsuccess = del.onerror = del.onblocked = () => resolve();
    });
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(name, 50);
      open.onupgradeneeded = () => open.result.createObjectStore("meta", { keyPath: "key" });
      open.onsuccess = () => {
        (window as unknown as { held: IDBDatabase }).held = open.result; // never closes, never answers
        resolve();
      };
      open.onerror = () => reject(open.error);
    });
  }, `trolley-${person.id}`);

  const fresh = await context.newPage();
  await fresh.goto("/");
  await expect(fresh.getByText(/another copy of it is still open on the old version/)).toBeVisible({ timeout: 20_000 });
  await expect(fresh.getByRole("button", { name: "Reload" })).toBeVisible();

  // Closing the old copy lets the update finish, without even needing Reload.
  await old.close();
  await expect(fresh.getByLabel("Add an item")).toBeVisible({ timeout: 30_000 });
});
