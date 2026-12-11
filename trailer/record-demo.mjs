// Records a real walkthrough of the running app (demo workspace) to MP4.
// Usage: node record-demo.mjs [baseUrl] [out.mp4]      (app must be running; `npm run db:seed-demo` first)
import puppeteer from "puppeteer-core";

const BASE = process.argv[2] ?? "http://localhost:3000";
const OUT = process.argv[3] ?? "out/callwell-live-demo-raw.mp4";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/chromium";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--window-size=1920,1080", "--hide-scrollbars", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
});
const page = await browser.newPage();

// A visible cursor + caption overlay, re-injected on every document (headless browsers draw no cursor)
await page.evaluateOnNewDocument(() => {
  const install = () => {
    if (document.getElementById("rec-cursor")) return;
    const style = document.createElement("style");
    style.textContent = `
      #rec-cursor{position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;transform:translate(-2px,-2px)}
      #rec-cursor.down svg{transform:scale(.85)}
      #rec-cap{position:fixed;left:50%;bottom:34px;transform:translateX(-50%);z-index:2147483646;pointer-events:none;
        background:rgba(21,21,28,.88);color:#fff;font:600 22px Inter,system-ui,sans-serif;letter-spacing:-.01em;
        padding:14px 26px;border-radius:16px;box-shadow:0 18px 40px rgba(0,0,0,.25);transition:opacity .35s;white-space:nowrap}
      #rec-cap b{color:#a79fff;font-weight:700}
      #rec-tag{position:fixed;left:50%;transform:translateX(-50%);top:14px;z-index:2147483646;pointer-events:none;font:600 13px Inter,system-ui,sans-serif;
        color:#676779;background:rgba(255,255,255,.85);border:1px solid #e5e5ec;border-radius:999px;padding:6px 12px}`;
    document.documentElement.appendChild(style);
    const c = document.createElement("div");
    c.id = "rec-cursor";
    c.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.4L20.5 11z" fill="#15151c" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
    document.documentElement.appendChild(c);
    const cap = document.createElement("div");
    cap.id = "rec-cap";
    cap.style.opacity = "0";
    document.documentElement.appendChild(cap);
    const tag = document.createElement("div");
    tag.id = "rec-tag";
    tag.textContent = "Live app · demo data";
    document.documentElement.appendChild(tag);
    const pos = JSON.parse(sessionStorage.getItem("rec-pos") || "[960,540]");
    c.style.left = pos[0] + "px";
    c.style.top = pos[1] + "px";
    const saved = sessionStorage.getItem("rec-cap");
    if (saved) {
      cap.innerHTML = saved;
      cap.style.opacity = "1";
    }
    addEventListener("mousemove", (e) => {
      c.style.left = e.clientX + "px";
      c.style.top = e.clientY + "px";
      sessionStorage.setItem("rec-pos", JSON.stringify([e.clientX, e.clientY]));
    }, true);
    addEventListener("mousedown", () => c.classList.add("down"), true);
    addEventListener("mouseup", () => c.classList.remove("down"), true);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", install);
  else install();
});

let mouse = [960, 540];
async function moveTo(x, y, steps = 28) {
  await page.mouse.move(x, y, { steps });
  mouse = [x, y];
}
async function center(selectorOrHandle) {
  const el = typeof selectorOrHandle === "string" ? await page.waitForSelector(selectorOrHandle, { visible: true }) : selectorOrHandle;
  const b = await el.boundingBox();
  return [b.x + b.width / 2, b.y + b.height / 2];
}
async function click(target, { pause = 350 } = {}) {
  const [x, y] = await center(target);
  await moveTo(x, y);
  await wait(pause);
  await page.mouse.down();
  await wait(90);
  await page.mouse.up();
}
const byText = (tag, text) => page.waitForSelector(`::-p-xpath(//${tag}[contains(normalize-space(.), "${text}")])`, { visible: true });
async function caption(html, hold = 0) {
  await page.evaluate((h) => {
    const cap = document.getElementById("rec-cap");
    sessionStorage.setItem("rec-cap", h);
    if (!cap) return;
    cap.style.opacity = "0";
    setTimeout(() => {
      cap.innerHTML = h;
      cap.style.opacity = h ? "1" : "0";
    }, 250);
  }, html);
  if (hold) await wait(hold);
}

// Warm up every route first so dev-mode compiles never appear in the recording
await page.goto(`${BASE}/login`, { waitUntil: "networkidle2" });
await page.type('input[name="email"]', "demo@example.com");
await page.type('input[name="password"]', "demo1234");
await Promise.all([page.waitForNavigation({ waitUntil: "networkidle2" }), page.click('button[type="submit"], form button')]);
for (const p of ["/calls", "/contacts", "/settings", "/inbox"]) {
  await page.goto(BASE + p, { waitUntil: "networkidle2" });
  await wait(800);
}
// Sign out again so the recording starts at the real login screen
await page.deleteCookie(...(await page.cookies()));
await page.goto(`${BASE}/login`, { waitUntil: "networkidle2" });
await wait(1200);

const recorder = await page.screencast({ path: OUT, fps: 30, quality: 18 });
const t0 = Date.now();
const mark = (label) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${label}`);

// 1. Sign in
mark("login");
await caption("Callwell: the real app, running on <b>Telnyx</b>", 1200);
await click('input[name="email"]');
await page.keyboard.type("demo@example.com", { delay: 45 });
await click('input[name="password"]');
await page.keyboard.type("demo1234", { delay: 60 });
await wait(300);
await Promise.all([page.waitForNavigation({ waitUntil: "networkidle2" }), click(await byText("button", "Sign in"))]);
await wait(900);

// 2. Shared inbox
mark("inbox");
await caption("Every text and call in <b>one shared inbox</b>", 1400);
for (const name of ["James Whitfield", "Daniel Kim"]) {
  const [x, y] = await center(await byText("button", name));
  await moveTo(x, y, 18);
  await wait(250);
}
await click(await byText("button", "Maria Gonzalez"));
await byText("p", "Summary");
await wait(1000);
await caption("Calls land in the thread with <b>transcript and AI summary</b>", 600);
await page.evaluate(() => {
  const scroller = [...document.querySelectorAll("div")].find((d) => d.scrollHeight > d.clientHeight + 40 && getComputedStyle(d).overflowY === "auto" && d.querySelector("audio, p"));
  const card = [...document.querySelectorAll("p")].find((p) => p.textContent?.trim() === "Summary");
  if (scroller && card) scroller.scrollTo({ top: card.getBoundingClientRect().top + scroller.scrollTop - 260, behavior: "smooth" });
});
await wait(1400);
await click(await byText("button", "Show transcript"));
await byText("span", "Alex Rivera:");
await wait(2200);

// 3. Search
mark("search");
await caption("Search names, numbers and messages", 300);
await click('input[placeholder="Search"]');
await page.keyboard.type("olivia", { delay: 90 });
await wait(1500);
for (let i = 0; i < 6; i++) await page.keyboard.press("Backspace");
await wait(700);

// 4. Calls
mark("calls");
await caption("Every call across your team's numbers", 200);
await click(await byText("a", "Calls"));
await byText("p", "Voicemail");
await wait(900);
for (const f of ["Missed", "Voicemail", "All"]) {
  await click(await byText("button", f), { pause: 200 });
  await wait(900);
}

// 5. Browser softphone
mark("softphone");
await caption("A full softphone in the browser: <b>just start typing</b>", 200);
await click(await byText("button", "Make a call"));
await wait(900);
await moveTo(1500, 700, 20);
for (const d of "4155550142") {
  await page.keyboard.press(d);
  await wait(140);
}
await wait(1200);
const [cx, cy] = await center('button[aria-label="Call"]');
await moveTo(cx, cy, 24);
await wait(1300);
await page.keyboard.press("Escape");
await wait(500);

// 6. Settings: routing + AI receptionist
mark("settings");
await caption("Choose who each number rings, or let an <b>AI receptionist</b> answer", 200);
await click(await byText("a", "Settings"));
await byText("h2", "Phone numbers");
await page.waitForSelector('input[placeholder^="Voicemail"]', { visible: true });
await wait(700);
await page.evaluate(() => {
  const main = document.querySelector("main > div");
  const h = [...document.querySelectorAll("h2")].find((x) => x.textContent === "Phone numbers");
  if (main && h) main.scrollTo({ top: h.offsetTop - 40, behavior: "smooth" });
});
await wait(1400);
const priya = await page.$$("::-p-xpath(//button[contains(normalize-space(.), 'Priya Patel')])");
if (priya[0]) {
  await click(priya[0]);
  await wait(900);
  await click(priya[0]);
  await wait(700);
}
const ai = await page.$('input[placeholder^="Voicemail"]');
if (ai) {
  const [ax, ay] = await center(ai);
  await moveTo(ax, ay, 22);
  await wait(1400);
}

// 7. Dark mode
mark("dark");
await caption("Light and <b>dark mode</b>", 200);
await click(await byText("a", "Inbox"));
await page.waitForSelector('input[placeholder="Search"]', { visible: true });
await byText("button", "Maria Gonzalez");
await wait(700);
await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
await wait(2200);
await caption("", 400);
mark("end");

await recorder.stop();
await browser.close();
console.log(`saved ${OUT}`);
