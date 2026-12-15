"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { safeReturnPath } from "@/app/login/return-path";
import { requireWriter } from "@/lib/authz";
import { prisma } from "@/lib/db";

export async function markNotificationsRead() {
  const user = await requireWriter();
  await prisma.notification.updateMany({ where: { userId: user.id, readAt: null }, data: { readAt: new Date() } });
  revalidatePath("/notifications");
  revalidatePath("/dashboard");
}

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 64;

/**
 * One notification is read. Only a notification of the signed-in account is touched. The bell and
 * the count in the menu belong to the layout of every portal page, so the whole layout is drawn again.
 */
export async function markNotificationRead(id: string) {
  const user = await requireWriter();
  if (!isId(id)) return;
  await prisma.notification.updateMany({ where: { id, userId: user.id, readAt: null }, data: { readAt: new Date() } });
  revalidatePath("/", "layout");
}

/**
 * A notification is opened: it counts as read, and the reader goes where it points. The address
 * comes from our own row, and still has to be a page of this site. A notification that points
 * nowhere leads to the list, where it now shows as read.
 */
export async function openNotification(id: string) {
  const user = await requireWriter();
  const notification = isId(id) ? await prisma.notification.findFirst({ where: { id, userId: user.id }, select: { href: true } }) : null;
  if (notification) await prisma.notification.updateMany({ where: { id, userId: user.id, readAt: null }, data: { readAt: new Date() } });
  revalidatePath("/", "layout");
  redirect(safeReturnPath(notification?.href) ?? "/notifications");
}
