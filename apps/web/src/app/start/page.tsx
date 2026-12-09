import { redirect } from "next/navigation";

export default async function StartPage({ searchParams }: { searchParams: Promise<{ premium?: string }> }) {
  const params = await searchParams;
  redirect(params.premium === "1" ? "/assessments/new?premium=1" : "/assessments/new");
}
