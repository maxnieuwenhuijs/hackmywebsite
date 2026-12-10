// Opening a notification marks it as read: the count in the menu drops by one and the reader
// lands on the page it points to. On the notifications page and on the dashboard.

import { expect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";

test.afterAll(async () => {
  await disconnect();
});

const unreadCount = (page) => page.locator("[data-unread-count]");
const readAt = async (id) => (await prisma.notification.findUniqueOrThrow({ where: { id } })).readAt;

test("a click on an unread notification marks that one as read and goes where it points", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  const { user } = await createCustomer({ email: uniqueEmail("note") });
  const note = (title, href) => prisma.notification.create({ data: { userId: user.id, kind: "test", title, href } });
  const first = await note("First notice, opened from the list", "/wallet");
  const second = await note("Second notice, opened from the dashboard", "/domains");
  const third = await note("Third notice, left alone", "/wallet");
  const nowhere = await note("Fourth notice, points nowhere", null);
  await signIn(context, user.email);

  await page.goto("/notifications");
  await expect(unreadCount(page)).toHaveText("4");
  const firstLink = page.getByRole("link", { name: /First notice, opened from the list/ });
  // Still a plain link to its page.
  await expect(firstLink).toHaveAttribute("href", "/wallet");
  await expect(firstLink).toHaveAttribute("data-notification", "unread");
  await firstLink.click();
  await expect(page).toHaveURL(/\/wallet$/);
  await expect(unreadCount(page), "the menu counts one less on the page it lands on").toHaveText("3");
  expect(await readAt(first.id)).not.toBeNull();
  expect(await readAt(second.id), "only the one that was opened").toBeNull();

  // The same from the short list on the dashboard.
  await page.goto("/dashboard");
  await page.getByRole("link", { name: /Second notice, opened from the dashboard/ }).click();
  await expect(page).toHaveURL(/\/domains$/);
  await expect(unreadCount(page)).toHaveText("2");
  expect(await readAt(second.id)).not.toBeNull();

  // One that points nowhere stays on the list and shows as read there.
  await page.goto("/notifications");
  await page.getByRole("link", { name: /Fourth notice, points nowhere/ }).click();
  await expect(page.getByRole("link", { name: /Fourth notice, points nowhere/ })).toHaveAttribute("data-notification", "read");
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(unreadCount(page)).toHaveText("1");
  expect(await readAt(nowhere.id)).not.toBeNull();

  // A read one is an ordinary link, and the last unread one is still unread.
  await expect(page.getByRole("link", { name: /First notice, opened from the list/ })).toHaveAttribute("data-notification", "read");
  expect(await readAt(third.id)).toBeNull();
  expect(errors).toEqual([]);
});

test("nobody marks a notification of another account, also not with a forged id", async ({ page, context }) => {
  const owner = await createCustomer({ email: uniqueEmail("note-owner") });
  const other = await createCustomer({ email: uniqueEmail("note-other") });
  const theirs = await prisma.notification.create({ data: { userId: owner.user.id, kind: "test", title: "Not yours to open", href: "/wallet" } });
  const mine = await prisma.notification.create({ data: { userId: other.user.id, kind: "test", title: "My own notice", href: "/wallet" } });
  await signIn(context, other.user.email);
  await page.goto("/notifications");
  await expect(page.getByText("Not yours to open")).toHaveCount(0);

  // The click sends the id of the notification to the server. Swap it for the id of the other account's.
  let forged = 0;
  await page.route("**/notifications", async (route) => {
    const request = route.request();
    const body = request.method() === "POST" ? request.postData() || "" : "";
    if (body.includes(mine.id)) {
      forged += 1;
      await route.continue({ postData: body.replaceAll(mine.id, theirs.id) });
    } else {
      await route.continue();
    }
  });
  await page.getByRole("link", { name: /My own notice/ }).click();
  await expect.poll(() => forged, "the request was sent with the other id").toBe(1);
  // No row of this account has that id: nothing is marked, and the reader stays on the list.
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(unreadCount(page)).toHaveText("1");
  expect(await readAt(theirs.id), "another account's notification is untouched").toBeNull();
  expect(await readAt(mine.id)).toBeNull();
});
