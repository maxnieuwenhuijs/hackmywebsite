"use server";

import { signOut } from "@/auth";
import { dropPass } from "@/lib/staff-2fa";

export async function logoutAction() {
  // The passed second factor of staff belongs to the session that ends here.
  await dropPass();
  await signOut({ redirectTo: "/" });
}
