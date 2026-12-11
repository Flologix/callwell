// Seeds a demo workspace with sample numbers, contacts, texts and calls.
// Usage: npm run db:seed-demo   (sign in as demo@example.com / demo1234)
// Remove it again with: npm run db:seed-demo -- --remove
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const EMAIL = "demo@example.com";

const existing = await db.user.findUnique({ where: { email: EMAIL }, include: { memberships: true } });
if (existing) {
  await db.organization.deleteMany({ where: { id: { in: existing.memberships.map((m) => m.orgId) } } });
  await db.user.deleteMany({ where: { email: { in: [EMAIL, "sam@example.com", "priya@example.com"] } } });
}
if (process.argv.includes("--remove")) {
  console.log("Demo workspace removed.");
  process.exit(0);
}

const ago = (min) => new Date(Date.now() - min * 60_000);
const hash = await bcrypt.hash("demo1234", 10);

const org = await db.organization.create({ data: { name: "Northwind Studio" } });
const [me, sam, priya] = await Promise.all(
  [
    [EMAIL, "Alex Rivera", "OWNER"],
    ["sam@example.com", "Sam Chen", "ADMIN"],
    ["priya@example.com", "Priya Patel", "MEMBER"],
  ].map(([email, name, role]) =>
    db.user.create({ data: { email, name, passwordHash: hash, memberships: { create: { orgId: org.id, role } } } }),
  ),
);

const main = await db.phoneNumber.create({ data: { orgId: org.id, e164: "+14155550142", label: "Main line" } });
const support = await db.phoneNumber.create({ data: { orgId: org.id, e164: "+14155550199", label: "Support" } });
await db.numberAssignment.createMany({
  data: [
    { phoneNumberId: support.id, userId: sam.id },
    { phoneNumberId: support.id, userId: priya.id },
  ],
});

const people = [
  ["Maria Gonzalez", "+14155551234", "Kitchen remodel — prefers texts"],
  ["James Whitfield", "+16505553321", "Property manager, 3 buildings"],
  ["Olivia Brooks", "+14085557788", null],
  ["Daniel Kim", "+15105559012", "Invoice #1042 outstanding"],
  ["Hannah Lee", "+14155556677", null],
];
await db.contact.createMany({ data: people.map(([name, phone, notes]) => ({ orgId: org.id, name, phone, notes })) });

async function thread(number, phone, unread, events) {
  const last = Math.min(...events.map((e) => e.at));
  const conv = await db.conversation.create({
    data: { orgId: org.id, phoneNumberId: number.id, contactPhone: phone, unreadCount: unread, lastActivityAt: ago(last) },
  });
  for (const e of events) {
    if (e.text) {
      await db.message.create({
        data: {
          conversationId: conv.id,
          direction: e.out ? "OUTBOUND" : "INBOUND",
          body: e.text,
          mediaUrls: [],
          status: e.out ? "delivered" : "received",
          sentByUserId: e.out ? (e.by ?? me).id : null,
          createdAt: ago(e.at),
        },
      });
    } else {
      const inbound = !e.out;
      await db.call.create({
        data: {
          orgId: org.id,
          phoneNumberId: number.id,
          conversationId: conv.id,
          direction: inbound ? "INBOUND" : "OUTBOUND",
          fromNumber: inbound ? phone : number.e164,
          toNumber: inbound ? number.e164 : phone,
          status: e.call,
          userId: e.call === "COMPLETED" ? (e.by ?? me).id : null,
          startedAt: ago(e.at),
          answeredAt: e.call === "COMPLETED" ? ago(e.at) : null,
          endedAt: ago(e.at - (e.mins ?? 0)),
          summary: e.summary ?? null,
          transcript: e.transcript
            ? {
                create: e.transcript.map(([speaker, text], i) => ({
                  speaker,
                  text,
                  userId: speaker === "agent" ? (e.by ?? me).id : null,
                  createdAt: new Date(ago(e.at).getTime() + i * 9000),
                })),
              }
            : undefined,
        },
      });
    }
  }
}

await thread(main, "+14155551234", 2, [
  { at: 1500, text: "Hi! Following up on the kitchen quote — any update?" },
  { at: 1490, out: true, text: "Hey Maria! Finalizing numbers today, I'll send it over by 5." },
  {
    at: 1200,
    out: true,
    call: "COMPLETED",
    mins: 6,
    transcript: [
      ["agent", "Hi Maria, it's Alex from Northwind — calling about the kitchen quote."],
      ["contact", "Oh great, thanks for calling. Did you get a chance to look at the measurements I sent?"],
      ["agent", "I did. With the island and new cabinets we're looking at about eighteen five, materials included."],
      ["contact", "That's a little over what I hoped. Is there any flexibility on the countertops?"],
      ["agent", "Yes — switching from quartzite to quartz would save roughly twelve hundred."],
      ["contact", "Let's do quartz then. When could you start?"],
      ["agent", "Earliest is the week of the fifteenth. I'll send the revised quote by email today."],
      ["contact", "Perfect, I'll watch for it."],
    ],
    summary:
      "Alex walked Maria through the kitchen remodel quote; she chose quartz countertops to bring the price down.\n• Original estimate ~$18,500 with island and new cabinets, materials included\n• Switching quartzite → quartz saves ~$1,200; Maria agreed\n• Earliest start is the week of the 15th\nAction items:\n• Alex: email the revised quote today\n• Maria: confirm the start date once she has the quote",
  },
  { at: 12, text: "Got the quote, thank you! Can we start the week of the 15th?" },
  { at: 11, text: "Also — does it include the backsplash?" },
]);
await thread(main, "+16505553321", 1, [
  { at: 300, call: "COMPLETED", mins: 11, by: sam },
  { at: 45, call: "VOICEMAIL" },
]);
await thread(support, "+14085557788", 0, [
  { at: 2900, text: "Is the studio open on Saturdays?" },
  { at: 2880, out: true, text: "We are! 10am–4pm. Want me to book you a slot?", by: priya },
  { at: 2870, text: "Yes please, 11am works 🙌" },
  { at: 2860, out: true, text: "Done — see you Saturday at 11!", by: priya },
]);
await thread(main, "+15105559012", 0, [
  { at: 4400, out: true, call: "NO_ANSWER" },
  { at: 4390, out: true, text: "Hi Daniel, just a reminder that invoice #1042 is due Friday." },
  { at: 180, text: "Paid this morning, sorry for the delay!" },
  { at: 175, out: true, text: "Received — thanks so much!" },
]);
await thread(support, "+13125550848", 1, [{ at: 95, call: "MISSED" }]);
await thread(main, "+14155556677", 0, [
  { at: 9000, call: "COMPLETED", mins: 3 },
  { at: 8990, out: true, text: "Great chatting — here's the portfolio link we discussed." },
]);

console.log("Demo workspace ready. Sign in as demo@example.com / demo1234");
await db.$disconnect();
