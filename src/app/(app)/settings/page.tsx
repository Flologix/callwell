import { redirect } from "next/navigation";
import { getContext, isAdmin } from "@/lib/auth";
import { Settings } from "./Settings";

export default async function SettingsPage() {
  const ctx = await getContext();
  if (!ctx) redirect("/login");
  return <Settings admin={isAdmin(ctx.role)} />;
}
