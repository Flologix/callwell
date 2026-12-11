import { badRequest, canManageTelephony, forbidden, getContext, json, unauthorized } from "@/lib/auth";
import { searchNumbers } from "@/lib/telnyx";

export async function GET(req: Request) {
  const ctx = await getContext();
  if (!ctx) return unauthorized();
  if (!canManageTelephony(ctx)) return forbidden();
  const areaCode = new URL(req.url).searchParams.get("areaCode") ?? "";
  if (!/^\d{3}$/.test(areaCode)) return badRequest("Enter a 3-digit area code");
  try {
    return json(await searchNumbers(areaCode));
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Search failed" }, { status: 502 });
  }
}
