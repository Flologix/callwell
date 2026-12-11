import { redirect } from "next/navigation";
import { accessibleNumbers, getContext } from "@/lib/auth";
import { SoftphoneProvider } from "@/components/Softphone";
import { Sidebar } from "@/components/Sidebar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getContext();
  if (!ctx) redirect("/login");
  const numbers = (await accessibleNumbers(ctx)).map((n) => ({ id: n.id, e164: n.e164, label: n.label }));

  return (
    <SoftphoneProvider numbers={numbers}>
      <div className="flex h-screen bg-bg">
        <Sidebar orgName={ctx.org.name} userName={ctx.user.name} userEmail={ctx.user.email} />
        <main className="min-w-0 flex-1 overflow-hidden">{children}</main>
      </div>
    </SoftphoneProvider>
  );
}
