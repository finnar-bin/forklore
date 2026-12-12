import { test, expect } from "../fixtures";

test.describe("Logging", () => {
  // The mock caps unpaged reads at 1000 rows like PostgREST's max_rows; an
  // unpaged pull used to truncate the id list and delete the new entry locally.
  test("keeps a new entry after a pull when the group has over 1000 log entries", async ({
    page,
    loginAsSeededUser,
    backend,
    seededUser,
  }) => {
    for (let i = 0; i < 1026; i++) {
      backend.seedRow("log_entries", {
        group_id: seededUser.groupId,
        logged_for: seededUser.id,
        created_by: seededUser.id,
        source_ingredient_id: null,
        source_recipe_id: null,
        name: `Old Entry ${i}`,
        kcal: 10,
        quantity: 1,
        unit: "g",
        meal_type: null,
        logged_at: "2020-01-01",
      });
    }
    backend.seedRow("ingredients", {
      group_id: seededUser.groupId,
      created_by: seededUser.id,
      updated_by: null,
      name: "Big Group Oats",
      brand: null,
      quantity: 100,
      unit: "g",
      kcal: 389,
      photo_url: null,
      is_community: false,
    });
    await loginAsSeededUser();

    await page.getByRole("button", { name: "Log" }).click();
    await page.getByRole("button", { name: "Log an entry" }).click();
    await page
      .getByRole("combobox", {
        name: "Search ingredients & recipes",
        exact: true,
      })
      .click();
    await page.getByRole("option", { name: /Big Group Oats/ }).click();
    await page.getByLabel("Quantity eaten").fill("50");
    await page.getByRole("button", { name: "Log this ingredient" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect
      .poll(() =>
        backend.rows("log_entries").some((e) => e.name === "Big Group Oats"),
      )
      .toBe(true);

    // Reload forces a fresh pull + reconcileDeletes against the full table.
    const reconciled = page.waitForResponse(
      (r) =>
        r.url().includes("/log_entries") &&
        r.url().includes("select=id") &&
        r.request().method() === "GET",
    );
    await page.reload();
    await reconciled;
    // Let the reconcile's local delete (if any) land before asserting.
    await page.waitForTimeout(500);
    await expect(
      page.getByText("Big Group Oats", { exact: true }),
    ).toBeVisible();
  });

  // A device that already lost an entry to the old reconcile bug has a cursor
  // ahead of that row's updated_at, so only a one-time cursor reset recovers it.
  test("recovers an entry deleted locally by the old bug after a cursor reset", async ({
    page,
    loginAsSeededUser,
    backend,
    seededUser,
  }) => {
    const today = new Date();
    const logged_at = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    backend.seedRow("log_entries", {
      group_id: seededUser.groupId,
      logged_for: seededUser.id,
      created_by: seededUser.id,
      source_ingredient_id: null,
      source_recipe_id: null,
      name: "Lost Entry",
      kcal: 100,
      quantity: 1,
      unit: "g",
      meal_type: null,
      logged_at,
      updated_at: "2020-01-01T00:00:00.000Z",
    });
    await loginAsSeededUser();
    await page.getByRole("button", { name: "Log" }).click();
    await expect(page.getByText("Lost Entry", { exact: true })).toBeVisible();

    // Simulate a pre-fix device: row gone locally, cursor kept, no reset flag.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("calorie-app");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const idb = open.result;
            const tx = idb.transaction(
              ["log_entries", "sync_meta"],
              "readwrite",
            );
            tx.objectStore("log_entries").clear();
            tx.objectStore("sync_meta").delete("cursor_reset:paginated-pull");
            tx.oncomplete = () => {
              idb.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
        }),
    );
    await page.reload();
    await expect(page.getByText("Lost Entry", { exact: true })).toBeVisible();
  });

  test("logs an ingredient eaten and shows it on the daily log", async ({
    page,
    loginAsSeededUser,
    backend,
    seededUser,
  }) => {
    backend.seedRow("ingredients", {
      group_id: seededUser.groupId,
      created_by: seededUser.id,
      updated_by: null,
      name: "Greek Yogurt",
      brand: null,
      quantity: 100,
      unit: "g",
      kcal: 59,
      photo_url: null,
      is_community: false,
    });
    await loginAsSeededUser();

    await page.getByRole("button", { name: "Log" }).click();
    await page.getByRole("button", { name: "Log an entry" }).click();
    // getByLabel("Ingredient") is ambiguous here — it substring-matches the
    // outgoing screen's own "Add ingredient" FAB, which can still be
    // mounted mid-transition (AnimatedAppShell.tsx's outgoing/current
    // overlap window) — see recipes.spec.ts's own comment on the same
    // ambiguity. Target the combobox role directly with an exact name.
    await page
      .getByRole("combobox", {
        name: "Search ingredients & recipes",
        exact: true,
      })
      .click();
    await page.getByRole("option", { name: /Greek Yogurt/ }).click();
    await page.getByLabel("Quantity eaten").fill("150");
    await page.getByRole("button", { name: "Log this ingredient" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await expect(page.getByText("Greek Yogurt", { exact: true })).toBeVisible();
    // kcalPerUnit(59, 100) * 150 = 88.50
    await expect(page.getByText("88.5 kcal")).toBeVisible();
    // No photo_url on the source ingredient -> LogEntryCard's PhotoThumbnail
    // falls back to its placeholder (no <img>), not an empty/broken one.
    await expect(page.getByRole("img", { name: "Greek Yogurt" })).toHaveCount(
      0,
    );
  });

  // useLogEntryPhotos.ts looks the photo up live off the source ingredient
  // row rather than the (photo-less) log entry itself — see
  // docs/pending-deviations.md ("LogEntryCard now renders a photo on /log
  // and /logs").
  test("shows the source ingredient's photo on a logged entry", async ({
    page,
    loginAsSeededUser,
    backend,
    seededUser,
  }) => {
    backend.seedRow("ingredients", {
      group_id: seededUser.groupId,
      created_by: seededUser.id,
      updated_by: null,
      name: "Almonds",
      brand: null,
      quantity: 100,
      unit: "g",
      kcal: 579,
      photo_url: "https://example.com/almonds.webp",
      is_community: false,
    });
    await loginAsSeededUser();

    await page.getByRole("button", { name: "Log" }).click();
    await page.getByRole("button", { name: "Log an entry" }).click();
    await page
      .getByRole("combobox", {
        name: "Search ingredients & recipes",
        exact: true,
      })
      .click();
    await page.getByRole("option", { name: /Almonds/ }).click();
    await page.getByLabel("Quantity eaten").fill("30");
    await page.getByRole("button", { name: "Log this ingredient" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    const photo = page.getByRole("img", { name: "Almonds" });
    await expect(photo).toBeVisible();
    await expect(photo).toHaveAttribute(
      "src",
      "https://example.com/almonds.webp",
    );
  });
});

test.describe("Logging quick-log", () => {
  test("prefills the last quantity, and undoes a log", async ({
    page,
    loginAsSeededUser,
    backend,
    seededUser,
  }) => {
    backend.seedRow("ingredients", {
      group_id: seededUser.groupId,
      created_by: seededUser.id,
      updated_by: null,
      name: "Quick Oats",
      brand: null,
      quantity: 100,
      unit: "g",
      kcal: 380,
      photo_url: null,
      is_community: false,
    });
    await loginAsSeededUser();
    await page.getByRole("button", { name: "Log" }).click();

    await page.getByRole("button", { name: "Log an entry" }).click();
    await page
      .getByRole("combobox", { name: "Search ingredients & recipes" })
      .click();
    await page.getByRole("option", { name: /Quick Oats/ }).click();
    await page.getByLabel("Quantity eaten").fill("75");
    await page.getByRole("button", { name: "Log this ingredient" }).click();
    await expect(page.getByText("Logged Quick Oats")).toBeVisible();

    // Second time round: 75 is prefilled.
    await page.getByRole("button", { name: "Log an entry" }).click();
    await page
      .getByRole("combobox", { name: "Search ingredients & recipes" })
      .click();
    await page.getByRole("option", { name: /Quick Oats/ }).click();
    await expect(page.getByLabel("Quantity eaten")).toHaveValue("75");
    await page.getByRole("button", { name: "Log this ingredient" }).click();

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Quick Oats", { exact: true })).toHaveCount(1);
  });
});

test.describe("Logging search", () => {
  test("finds an ingredient by its brand", async ({
    page,
    loginAsSeededUser,
    backend,
    seededUser,
  }) => {
    backend.seedRow("ingredients", {
      group_id: seededUser.groupId,
      created_by: seededUser.id,
      updated_by: null,
      name: "Rolled Oats",
      brand: "Quaker",
      quantity: 100,
      unit: "g",
      kcal: 380,
      photo_url: null,
      is_community: false,
    });
    await loginAsSeededUser();
    await page.getByRole("button", { name: "Log" }).click();
    await page.getByRole("button", { name: "Log an entry" }).click();
    await page
      .getByRole("combobox", { name: "Search ingredients & recipes" })
      .fill("quaker");
    await expect(
      page.getByRole("option", { name: /Rolled Oats/ }),
    ).toBeVisible();
  });
});
