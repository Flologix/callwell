import "server-only";
import { db } from "./db";

export const EXTENSION_RE = /^\d{2,4}$/;

/** Give every member of the workspace without an extension the next free one, starting at 101. */
export async function ensureExtensions(orgId: string) {
  const members = await db.membership.findMany({ where: { orgId }, orderBy: { createdAt: "asc" } });
  const taken = new Set(members.map((m) => m.extension).filter(Boolean));
  let next = 101;
  for (const m of members) {
    if (m.extension) continue;
    while (taken.has(String(next))) next++;
    await db.membership.update({ where: { id: m.id }, data: { extension: String(next) } });
    taken.add(String(next));
  }
}

export type MenuOption = { digit: string; label: string; userIds: string[] };

/** Parse and validate menu options coming from the API / database. Returns null if invalid. */
export function parseMenuOptions(value: unknown): MenuOption[] | null {
  if (!Array.isArray(value) || value.length > 9) return null;
  const seen = new Set<string>();
  const out: MenuOption[] = [];
  for (const o of value) {
    if (!o || typeof o !== "object") return null;
    const { digit, label, userIds } = o as Record<string, unknown>;
    if (typeof digit !== "string" || !/^[1-9]$/.test(digit) || seen.has(digit)) return null;
    if (typeof label !== "string" || !label.trim() || label.length > 40) return null;
    if (!Array.isArray(userIds) || userIds.length > 100 || !userIds.every((u) => typeof u === "string")) return null;
    seen.add(digit);
    out.push({ digit, label: label.trim(), userIds: userIds as string[] });
  }
  return out;
}
