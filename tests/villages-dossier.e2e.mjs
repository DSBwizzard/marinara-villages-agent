import { clickCharacterTool, openCharacterTools } from "./fixtures/browser-diagnostics.mjs";
import { createBrowserMailbox } from "./fixtures/mailbox-browser.fixture.mjs";
import { mockEngineLookups, fulfill } from "./fixtures/browser-diagnostics.mjs";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect, withBrowser } from "./fixtures/browser-diagnostics.mjs";
import { snapshot as base, mapImage, image, now } from "./fixtures/villages-scene-browser.fixture.mjs";

const browser = await chromium.launch({
  headless: true,
});
const P = "marinara-capability-villages";
const output = resolve(process.env.VILLAGES_VISUAL_OUTPUT || ".build-tmp/dossier");
const avatarUrl = "/api/avatars/file/people-portrait.png?v=1";
const avatarImage = readFileSync("packages/villages/mari-visitor-sprites/Neutral.png");
const avatarCrop = { srcX: 0.35, srcY: 0.08, srcWidth: 0.3, srcHeight: 0.2 };
mkdirSync(output, { recursive: true });
let executedViewports = 0;
await withBrowser(browser, async () => {
  for (const [width, height] of [
    [2560, 1062],
    [1440, 900],
    [1366, 600],
    [977, 932],
    [900, 800],
    [768, 1024],
    [390, 844],
    [390, 600],
    [320, 650],
  ].filter(
    ([width, height]) =>
      (!process.env.VILLAGES_DOSSIER_WIDTH || width === Number(process.env.VILLAGES_DOSSIER_WIDTH)) &&
      (!process.env.VILLAGES_DOSSIER_HEIGHT || height === Number(process.env.VILLAGES_DOSSIER_HEIGHT)),
  )) {
    executedViewports++;
    const exerciseActions = width === 1440 || (width === 390 && height === 844);
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 600 });
    await mockEngineLookups(page);
    const errors = [],
      writes = [],
      reads = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const closePeople = async () => {
      await expect(page.locator("[data-desk=people]")).toHaveAttribute("data-phase", "open");
      await page
        .getByRole("dialog", { name: "People", exact: true })
        .getByRole("navigation", { name: /^(?:Village navigation|Village exploration)$/ })
        .getByRole("button", { name: "People", exact: true })
        .focus();
      await page.keyboard.press("Escape");
    };
    const village = structuredClone(base);
    village.villagers = village.villagers.slice(0, 2);
    if (exerciseActions) {
      village.visitors = [
        {
          ...village.villagers[0],
          characterId: "river-visitor",
          name: "River Visitor",
          met: true,
          firstMetAt: "2026-11-09T12:00:00.000Z",
          visitsEnabled: true,
          visit: {
            arrivedAt: "2026-11-09T12:00:00.000Z",
            leavesAt: "2026-11-11T17:00:00.000Z",
            offerHome: false,
            stayingWithPlayer: false,
          },
        },
      ];
      village.visitorNotice = { venueId: village.settings.venues[0].id, venueName: village.settings.venues[0].name };
    }
    village.villagers[0].letterFontId = "caveat";
    village.villagers[1].letterFontId = "caveat";
    await page.route("**/api/capability-packages/villages/assets/letter-fonts/caveat.json", (route) =>
      fulfill(route, {
        contentType: "application/json",
        body: readFileSync("packages/villages/letter-fonts/caveat.json", "utf8"),
      }),
    );
    village.villagers[0].summary = "A curious explorer who enjoys meeting people and sharing stories.";
    village.villagers[0].summary +=
      " They collect old maps, study unfamiliar machinery and enjoy long walks by the river.";
    if (width === 390) village.villagers[0].summary = village.villagers[0].summary.repeat(12);
    village.villagers[0].identityDescription = { text: village.villagers[0].summary, revision: "description-1" };
    let failDescription = false;
    village.villagers[0].tags = ["explorer", "friendly"];
    const neutralSprite =
      "data:image/svg+xml," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><path fill="#98816e" d="M320 80h384v1370H320Z"/></svg>',
      );
    village.villagers[0].sprite = {
      assetId: "resident-sprites",
      expressions: [],
      framing: { mode: "full" },
      images: [
        { label: "happy", view: "front", isDefault: true, url: mapImage },
        { label: " Neutral ", view: width === 900 ? "side" : "front", url: neutralSprite },
      ],
    };
    const secondName = width <= 390 ? "Eli of the Very Long and Winding Riverside Road" : "Eli";
    village.villagers[1].name = secondName;
    village.villagers[1].summary = "";
    village.villagers[1].missing = true;
    village.villagers[0].signatureFallback = { name: "Mara", hand: "lively", slant: -3, spacing: 0.2, flourish: 3 };
    village.villagers[1].signatureFallback = { name: secondName, hand: "neat", slant: 1, spacing: -0.3, flourish: 0 };
    let signatureAttempt = 0;
    let failSignature = false;
    const signatureUrl = "http://villages.test/saved-signature.png";
    await page.route(signatureUrl, (route) =>
      fulfill(route, {
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="180"><text x="20" y="120" font-size="100" font-style="italic">Mara</text></svg>',
      }),
    );
    village.settings.venues[0].residentIds = ["mara"];
    village.settings.venues[1].workerIds = ["mara"];
    village.settings.venues[2].workerIds = ["mara"];
    village.villagers[0].place = { id: "mill" };
    village.settings.venues.push({
      ...structuredClone(village.settings.venues[1]),
      id: "secret-place",
      name: "Unseen private place",
      workerIds: [],
      zones: [{ id: "secret-zone", name: "Secret", kind: "personal", seen: false, ownerId: "mara" }],
    });
    village.projects = [
      {
        id: "mara-project",
        kind: "renovation",
        title: "Mara's work",
        status: "active",
        requesterCharacterId: "mara",
        participantIds: [],
        venueId: "mill",
        updatedAt: now,
        progress: 0,
        lifecycle: { phase: "builder" },
      },
    ];
    village.venueRequests = [
      {
        id: "mara-request",
        requesterCharacterId: "mara",
        proposedAt: now,
        venueDraft: {
          name: "Mara's workshop",
          category: "destination",
          description: "A workshop",
        },
      },
      {
        id: "eli-request",
        requesterCharacterId: "eli",
        requesterName: "Mara",
        proposedAt: now,
        venueDraft: {
          name: "Other person's request",
          category: "destination",
          description: "A different request",
        },
      },
    ];
    const person = (id) => ({ id, name: id === "mara" ? "Mara" : "Eli" });
    let failMemories = false;
    let heldAgenda = null;
    let denyRelationshipRead = false;
    const corrections = [];
    let staleCorrection = false;
    let holdCorrection = false;
    let releaseCorrection;
    const memory = (id, actor, text) => ({
      id,
      revision: 1,
      kind: "experience",
      text,
      occurredAt: now,
      recordedAt: now,
      subjects: [person(actor)],
      knownBy: [person(actor)],
      forgotten: false,
      playerCorrection: false,
    });
    const library = {
      inspection: true,
      seed: "dossier-world",
      revision: 1,
      residents: [person("mara"), person("eli")],
      entries: [memory("m1", "mara", "PRIVATE MARA MEMORY"), memory("m2", "eli", "PRIVATE ELI MEMORY")],
      total: 2,
      next: null,
    };
    const relationships = {
      profiles: ["mara", "eli"].map((characterId) => ({
        characterId,
        name: person(characterId).name,
        scores:
          characterId === "mara"
            ? [
                {
                  person: { id: "player", name: "Rowan" },
                  score: 3,
                  romanticInterest: 7,
                  answer: "I enjoy when you visit.",
                },
                { person: { id: "eli", name: secondName }, score: -10, romanticInterest: -16 },
                { person: { id: "mina", name: "Mina" }, score: 0, romanticInterest: 0 },
              ]
            : [],
        entries: [
          {
            ...memory(characterId + "-perspective", "player", "Mara has expressed an interest in talking again."),
            kind: "perspective",
            current: true,
          },
          {
            ...memory(characterId + "-routine", "player", "Often reads at the Mill"),
            kind: "information",
            current: false,
          },
          ...(characterId === "mara"
            ? [{ ...memory("friendship", "player", "Mara and Eli are friends"), kind: "perspective", current: true }]
            : []),
        ],
        knownWishes:
          characterId === "mara"
            ? [{ wishId: "swim", text: "Learn to swim", at: now, status: "open", followed: true, facts: [] }]
            : [],
        access: [{ venueId: "harbour", zoneId: "public", active: true, name: "Harbour" }],
      })),
      starting: { pending: false },
    };
    let failMailRead = false;
    let failMailResponse = false;
    let heldPage = null;
    let reopenProfileAfterMail = false;
    let heldSend = null;
    const hold = (matches) => {
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      return { matches, gate, release, started: 0, finished: 0 };
    };
    const mailbox = {
      threads: [
        {
          id: "personal:mara",
          residentId: "mara",
          residentName: "Mara",
          revision: 1,
          messages: [
            {
              id: "first-letter",
              fromId: "mara",
              text: "A first letter from Mara.",
              at: new Date(Date.parse(now) + 1).toISOString(),
              status: "delivered",
              read: false,
              replyPending: false,
              retryAvailable: false,
            },
            {
              id: "second-letter",
              fromId: "mara",
              text: "A second letter from Mara.",
              at: now,
              status: "delivered",
              read: false,
              replyPending: false,
            },
          ],
        },
      ],
      recovery: [],
    };
    const browserMailbox = createBrowserMailbox(village, mailbox);
    village.worldScope = browserMailbox.scope;
    let historyRetried = false;
    const agendas = {
      villagers: ["mara", "eli"].map((characterId) => ({
        characterId,
        name: person(characterId).name,
        missing: false,
        weekUnreadable: false,
        scheduleInfluence: { version: 1, enabled: false, categories: {} },
        nativeSchedule: null,
        wishes: [
          {
            wishId: characterId + "-private",
            text: characterId === "mara" ? "PRIVATE MARA WISH" : "PRIVATE ELI WISH",
            at: now,
            status: "open",
            facts: [],
            details: [{ id: characterId + "-reason", kind: "reason", text: "Grounded social fixture desire" }],
          },
        ],
        agenda: {
          routineSummary: "PRIVATE ROUTINE",
          generatedAt: now,
          activeDay: { blocks: [] },
        },
        effectiveDays: {
          Friday: [
            { startMinute: 480, endMinute: 540, activity: "Research", venueId: "market", reason: "", status: "idle" },
          ],
        },
        days: [{ weekday: "Friday", dateLabel: "Today", isToday: true }],
        wishHistoryCount: 0,
      })),
    };
    relationships.profiles[0].knownWishes.push(
      ...Array.from({ length: 12 }, (_, index) => ({
        wishId: `shared-${index}`,
        text: `Shared wish ${index + 1}`,
        at: now,
        followed: true,
        status: "open",
        facts: [],
      })),
    );
    await page.route("**/api/characters/summaries", (route) =>
      fulfill(route, {
        json: exerciseActions ? ["mara", "river-visitor"].map((id) => ({ id, avatarUrl, avatarCrop })) : [],
      }),
    );
    await page.route("**/api/avatars/file/people-portrait.png?*", (route) =>
      fulfill(route, { contentType: "image/png", body: avatarImage }),
    );
    await page.route("**/api/villages**", async (route) => {
      const request = route.request(),
        requestUrl = new URL(request.url()),
        path = requestUrl.pathname;
      if (request.method() === "GET")
        reads.push(
          path.endsWith("/agendas") && requestUrl.searchParams.has("characterId") ? path + requestUrl.search : path,
        );
      else if (!path.endsWith("/background/presence") && !path.endsWith("/reconcile"))
        writes.push({ path, method: request.method(), body: request.postDataJSON() });
      if (path.endsWith("/background/presence"))
        return fulfill(route, { json: { status: "ready", snapshot: village } });
      let value = village;
      if (path.endsWith("/background/retry")) {
        const body = request.postDataJSON();
        assert.equal(body.id, "history-job");
        assert.equal(body.expectedAttempt, 1);
        assert.equal(body.expectedInstanceId, "30000000-0000-4000-8000-000000000000");
        assert.ok(body.actionId);
        historyRetried = true;
      } else if (path.includes("/mailbox")) {
        const url = new URL(request.url());
        const body = request.method() === "POST" ? request.postDataJSON() : null;
        assert.equal(body?.scope ?? url.searchParams.get("scope"), browserMailbox.scope);
        const target = /\/mailbox\/threads\/([^/]+)\/(?:messages\/([^/]+)(?:\/retry)?|read)$/.exec(path);
        if (path.endsWith("/mailbox/threads") && request.method() === "POST") {
          let thread = mailbox.threads.find((row) => row.residentId === body.residentId);
          if (!thread) {
            thread = {
              id: "personal:" + body.residentId,
              residentId: body.residentId,
              residentName: person(body.residentId).name,
              revision: 1,
              messages: [],
            };
            mailbox.threads.push(thread);
          }
          if (!thread.messages.some((message) => message.id === body.requestId))
            thread.messages.push({
              id: body.requestId,
              fromId: "player",
              text: body.text,
              at: now,
              status: "pending",
              read: false,
              replyPending: false,
            });
          if (failMailResponse) {
            failMailResponse = false;
            return fulfill(route, { status: 503, json: { error: "Reply lost" } });
          }
          value = browserMailbox.ack(thread.id, body.requestId);
          if (heldSend?.matches(body)) {
            const barrier = heldSend;
            barrier.started++;
            await barrier.gate;
            await fulfill(route, { json: value });
            barrier.finished++;
            return;
          }
        } else if (target) {
          const threadId = decodeURIComponent(target[1]),
            messageId = body?.messageId ?? decodeURIComponent(target[2]);
          const detail = browserMailbox.detail(threadId, messageId);
          if ((body?.token ?? url.searchParams.get("token")) !== detail.message.token)
            return fulfill(route, { status: 409, json: { error: "The letter changed. Choose it again." } });
          if (path.endsWith("/retry")) {
            const source = mailbox.threads
              .find((thread) => thread.id === threadId)
              .messages.find((message) => message.id === messageId);
            source.retryAvailable = false;
            delete source.error;
          }
          if (path.endsWith("/read")) {
            if (failMailRead) {
              failMailRead = false;
              return fulfill(route, { status: 503, json: { error: "Read failed" } });
            }
            mailbox.threads
              .find((thread) => thread.id === threadId)
              .messages.find((message) => message.id === messageId).read = true;
          }
          value = request.method() === "GET" ? detail : browserMailbox.ack(threadId, messageId);
        } else {
          const query = Object.fromEntries(url.searchParams);
          value = browserMailbox.page(query);
          if (heldPage?.matches(query)) {
            const barrier = heldPage;
            barrier.started++;
            await barrier.gate;
            await fulfill(route, { json: value });
            barrier.finished++;
            return;
          }
        }
      } else if (path.endsWith("/villagers/mara/description")) {
        if (failDescription)
          return fulfill(route, {
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({ error: "Description changed. Reopen the editor to try again." }),
          });
        const body = request.postDataJSON();
        assert.equal(body.revision, village.villagers[0].identityDescription.revision);
        village.villagers[0].identityDescription = { text: body.text, revision: "description-" + writes.length };
        village.villagers[0].summary = body.text;
      } else if (path.endsWith("/town-map")) value = { image: mapImage };
      else if (/\/villagers\/(mara|eli)\/signature$/.test(path)) {
        const resident = village.villagers.find((person) => path.includes(`/${person.characterId}/`));
        if (request.method() === "POST") {
          signatureAttempt++;
          if (!failSignature)
            resident.signature = {
              name: resident.name,
              generatedAt: now,
              image: { ref: "global-gallery:signature", id: "signature", url: signatureUrl },
              original: { ref: "global-gallery:original-signature", id: "original-signature", url: signatureUrl },
            };
        }
        value = {
          fallback: resident.signatureFallback,
          saved: resident.signature ?? null,
          available: resident.characterId === "mara",
          recoverable: false,
          unavailableReason: "No image connection is available.",
          attempt: signatureAttempt,
          status: failSignature ? "failed" : resident.signature ? "saved" : "local",
          error: failSignature ? "Signature provider unavailable" : "",
        };
      } else if (path.endsWith("/rooms/active")) value = { session: null };
      else if (path.endsWith("/catalog")) value = { characters: [] };
      else if (path.endsWith("/agendas") && requestUrl.searchParams.has("characterId"))
        value = {
          visibility: requestUrl.searchParams.get("inspect") === "true" ? "inspect" : "known",
          days: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map(
            (weekday, index) => ({
              date: "2026-11-" + (16 + index),
              weekday,
              blocks:
                index === 0
                  ? [
                      {
                        startMinute: 720,
                        endMinute: 780,
                        activity: "Review maps",
                        place: "The Mill",
                        source: "agreed",
                      },
                      ...(requestUrl.searchParams.get("inspect") === "true"
                        ? [
                            { startMinute: 0, endMinute: 360, activity: "Sleeping", resting: true },
                            { startMinute: 480, endMinute: 600, activity: "PRIVATE scheduled task" },
                          ]
                        : []),
                    ]
                  : index === 1
                    ? [{ startMinute: 960, endMinute: 1020, activity: "Sort maps", place: "The Mill", source: "told" }]
                    : [],
            }),
          ),
        };
      else if (path.endsWith("/relationships/inspect"))
        value = {
          processing: [
            {
              id: "history-job",
              kind: "starting-ties",
              instanceId: "30000000-0000-4000-8000-000000000000",
              attempt: historyRetried ? 2 : 1,
              label: "Interpret starting relationships",
              status: historyRetried ? "completed" : "failed",
              message: historyRetried ? "" : "Starting history returned an invalid connection.",
              requests: 1,
              tokens: 100,
            },
          ],
          conflicts: [],
          residents: [
            {
              characterId: "mara",
              name: "Mara",
              initialized: true,
              entries: [
                {
                  ...memory("private-stance", "mara", "PRIVATE MARA STANCE"),
                  kind: "perspective",
                  current: true,
                  support: [{ id: "source", speaker: person("mara"), text: "I enjoyed talking." }],
                },
              ],
            },
          ],
        };
      else if (path.endsWith("/relationships")) {
        if (denyRelationshipRead) {
          denyRelationshipRead = false;
          return fulfill(route, { status: 403, json: { error: "Inspection access denied" } });
        }
        value = relationships;
      } else if (path.endsWith("/memories/inspect")) {
        if (failMemories)
          return fulfill(route, {
            status: 503,
            contentType: "application/json",
            body: '{"error":"Memory service unavailable"}',
          });
        const query = new URL(request.url()).searchParams,
          characterId = query.get("characterId") || "player",
          search = query.get("query") || "";
        const entries = library.entries.filter(
          (entry) =>
            entry.knownBy.some((person) => person.id === characterId) &&
            entry.text.toLowerCase().includes(search.toLowerCase()),
        );
        value = { ...library, characterId, query: search, entries, total: entries.length };
      } else if (path.endsWith("/memories/m1/forget")) {
        const body = request.postDataJSON();
        assert.deepEqual(body.knowers, ["mara"]);
        assert.equal(body.target.id, "m1");
        assert.equal(body.seed, library.seed);
        library.entries[0].forgotten = true;
        library.revision++;
        value = { forgotten: true };
      } else if (path.endsWith("/memories/m1/correct")) {
        const body = request.postDataJSON();
        corrections.push(body);
        if (holdCorrection) {
          await new Promise((resolve) => {
            releaseCorrection = resolve;
          });
          return fulfill(route, { json: { corrected: true } });
        }
        if (staleCorrection)
          return fulfill(route, { status: 409, json: { error: "Memories changed. Refresh the list." } });
        assert.deepEqual(body.knowers, ["mara"]);
        assert.equal(body.seed, library.seed);
        assert.equal(body.target.id, "m1");
        if (corrections.length === 1) {
          library.entries[0].text = body.text;
          library.entries[0].playerCorrection = true;
          library.entries[0].revision++;
          library.revision++;
          return fulfill(route, { status: 503, json: { error: "Saved response unavailable. Try again." } });
        }
        assert.deepEqual(body, corrections[0], "An uncertain result retries the identical operation.");
        value = { corrected: true };
      } else if (path.endsWith("/memories/inspect/m1"))
        value = {
          seed: library.seed,
          revision: library.revision,
          entry: library.entries[0],
          target: {
            id: "m1",
            recordRevision: library.entries[0].revision,
            heads: { '["actor","mara","one"]': library.entries[0].revision },
          },
          knowers: [
            {
              person: person("mara"),
              forgotten: library.entries[0].forgotten,
              playerCorrection: library.entries[0].playerCorrection,
              text: library.entries[0].text,
              support: [{ sourceId: "deleted-source-scene", lineId: "line", excerpt: "SOURCE EVIDENCE" }],
            },
          ],
        };
      else if (path.endsWith("/wishes/inspect"))
        value = { wishes: agendas.villagers.find((v) => path.includes("/" + v.characterId + "/"))?.wishes ?? [] };
      else if (path.endsWith("/wishes"))
        value = {
          wishes:
            relationships.profiles.find((person) => path.includes("/" + person.characterId + "/"))?.knownWishes ?? [],
        };
      else if (/\/wishes\/[^/]+\/follow$/.test(path)) {
        const profile = relationships.profiles.find((person) => path.includes("/" + person.characterId + "/"));
        profile.knownWishes.find((wish) => path.includes("/" + wish.wishId + "/")).followed =
          request.postDataJSON().followed;
        value = { wishes: profile.knownWishes };
      } else if (path.endsWith("/agendas/mara/regenerate")) {
        if (heldAgenda) {
          const pending = heldAgenda;
          pending.started++;
          await pending.gate;
        }
        value = agendas;
      } else if (path.endsWith("/agendas")) value = agendas;
      else if (path.endsWith("/usage/preview")) value = { requests: { min: 1, max: 1 }, warnings: [] };
      else if (path.endsWith("/villagers/mara/refresh"))
        value =
          request.method() === "GET"
            ? {
                characterId: "mara",
                current: { revision: 1 },
                proposed: { name: "Mara", revision: 2 },
                changed: true,
                sourceAvailable: true,
              }
            : village;
      else if (path.endsWith("/villagers/mara") && request.method() === "DELETE") {
        village.villagers = village.villagers.filter((entry) => entry.characterId !== "mara");
        value = village;
      } else if (/\/greet|\/turn|\/interpret/.test(path)) throw Error("Unexpected generation request " + path);
      await fulfill(route, { contentType: "application/json", body: JSON.stringify(value) });
    });
    await page.route("http://villages.test/", (route) =>
      fulfill(route, {
        contentType: "text/html",
        body: `<style>:root{--background:#29251f;--foreground:#f4f0e8;--border:#78859a;--primary:#a7c7ff;--muted-foreground:#c4cbd7}html,body{margin:0;font:16px Arial}${P}{display:block;height:100vh}</style><${P}></${P}>`,
      }),
    );
    await page.goto("http://villages.test/");
    await page.addScriptTag({ path: resolve("packages/villages/client.js") });
    const retainedMap = await page.locator(`.${P}-home-full`).elementHandle();
    const people = page
      .getByRole("navigation", { name: "Village exploration" })
      .getByRole("button", { name: "People", exact: true });
    await people.click();
    const selector = page.getByRole("main", { name: "Villagers directory" });
    await expect(page.locator(`.${P}-desk-workspace`)).toHaveAttribute("data-phase", "open");
    const bookBox = await page.locator(`.${P}-people-layout`).boundingBox();
    if (exerciseActions) {
      const villagerTile = selector.getByRole("button", { name: "Open Mara profile" });
      const villagerPortrait = villagerTile.locator(`.${P}-avatar img`);
      await expect(villagerPortrait).toHaveAttribute("src", avatarUrl);
      await expect(villagerPortrait).toHaveJSProperty("naturalWidth", 1024);
      await expect(villagerPortrait).toHaveCSS("object-fit", "fill");
      const villagerBox = await villagerTile.boundingBox();
      await selector.getByRole("button", { name: "Visitors", exact: true }).click();
      const visitors = page.getByRole("main", { name: "Visitors directory" });
      const visitorTile = visitors.getByRole("button", { name: "Open River Visitor profile" });
      await expect(visitorTile).toBeVisible();
      await expect(visitorTile.locator(`.${P}-avatar img`)).toHaveAttribute("src", avatarUrl);
      const visitorBox = await visitorTile.boundingBox();
      for (const dimension of ["x", "y", "width", "height"])
        assert(
          Math.abs(visitorBox[dimension] - villagerBox[dimension]) < 1,
          "Visitor and Villager tile geometry matches within pixel rounding.",
        );
      await visitors.getByRole("searchbox", { name: "Find a person" }).fill("missing");
      await expect(visitorTile).toHaveCount(0);
      await visitors.getByRole("searchbox", { name: "Find a person" }).fill("");
      await visitors.getByRole("button", { name: "Add Visitor", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Add Visitor", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await visitorTile.click();
      await expect(page.getByRole("heading", { name: "River Visitor", exact: true })).toBeVisible();
      const visitorProfile = page.locator(`.${P}-dossier-root`);
      const visitorBack = visitorProfile.getByRole("button", { name: "Back to Visitors", exact: true });
      if (width <= 700) {
        await expect(visitorBack).toBeVisible();
        await visitorBack.click();
      } else {
        await expect(visitorBack).toBeHidden();
        await page
          .getByRole("navigation", { name: "Village navigation" })
          .getByRole("button", { name: "People", exact: true })
          .click();
      }
      await expect(visitors).toBeVisible();
      await expect(visitors.getByRole("button", { name: "Visitors", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(visitorTile).toBeFocused();
      await visitorTile.click();
      await expect(visitorProfile.getByText(/^First met /)).toBeVisible();
      await expect(visitorProfile.getByRole("button", { name: "Find River Visitor", exact: true })).toBeVisible();
      await expect(visitorProfile.getByRole("button", { name: "Write a letter", exact: true })).toBeVisible();
      await page.screenshot({ path: resolve(output, `visitor-profile-${width}-${height}.png`) });
      await visitorProfile.getByRole("button", { name: "Write a letter", exact: true }).click();
      const visitorMail = page.getByRole("dialog", { name: "Mailbox", exact: true });
      await expect(visitorMail.getByRole("combobox", { name: "Recipient", exact: true })).toHaveValue("river-visitor");
      const backToLetters = visitorMail.getByRole("button", { name: /Back to letters|← Inbox|← Sent/ });
      if (await backToLetters.isVisible()) await backToLetters.click();
      else await visitorMail.getByRole("button", { name: "Inbox", exact: true }).click();
      await visitorMail.getByRole("button", { name: "Close Mailbox", exact: true }).click();
      await openCharacterTools(page);
      await expect(visitorProfile.getByText(/^Visiting until /)).toBeVisible();
      await expect(page.getByRole("button", { name: "Offer to host", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Appearance", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Turn visits off", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Inspect Agenda", exact: true })).toHaveCount(0);
      if (width <= 700) await visitorBack.click();
      else
        await page
          .getByRole("navigation", { name: "Village navigation" })
          .getByRole("button", { name: "People", exact: true })
          .click();
      await expect(visitorTile).toBeFocused();
      await visitors.getByRole("button", { name: "Villagers", exact: true }).click();
      await expect(selector).toBeVisible();
      await expect(villagerPortrait).toHaveJSProperty("naturalWidth", 1024);
      await expect(villagerPortrait).toHaveJSProperty("complete", true);
    }
    await page.screenshot({ path: resolve(output, `directory-${width}-${height}.png`) });
    const search = selector.getByRole("searchbox", { name: "Find a person" });
    await search.fill("Mara");
    await expect(selector.getByRole("button", { name: /^Open .* profile$/ })).toHaveCount(1);
    await search.fill("");
    await selector.getByRole("button", { name: "Open Mara profile" }).click();
    const profileBox = await page.locator(`.${P}-people-layout`).boundingBox();
    if (width > 704) {
      assert.deepEqual(profileBox, bookBox, "Opening a profile keeps the desktop People workspace in place");
    } else {
      assert.equal(profileBox.x, bookBox.x);
      assert.equal(profileBox.width, bookBox.width);
      assert.ok(profileBox.y + profileBox.height <= height, "The phone profile fits below its navigation");
    }
    await page
      .getByRole("navigation", { name: "Village navigation", exact: true })
      .getByRole("button", { name: "People", exact: true })
      .click();
    await selector.getByRole("button", { name: `Open ${secondName} profile` }).click();
    if (width === 390 && height === 844) await page.setViewportSize({ width: 1440, height: 900 });
    await closePeople();
    await expect(people).toBeFocused();
    if (width === 390 && height === 844) await page.setViewportSize({ width, height });
    assert.equal(
      await retainedMap.evaluate((node) => node.isConnected),
      true,
      "Map stays mounted throughout notebook browsing",
    );
    const originalRoster = village.villagers;
    village.villagers = [
      ...originalRoster,
      ...Array.from({ length: 2 }, (_, index) => ({
        ...originalRoster[1],
        characterId: `four-${index}`,
        name: index === 0 ? "Feddy Fastbayer" : "Ella",
      })),
    ];
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await people.click();
    const tiles = selector.getByRole("button", { name: /^Open .* profile$/ });
    await expect(tiles).toHaveCount(4);
    await expect(selector.getByRole("navigation", { name: "People pages" })).toHaveCount(0);
    const checkFourTiles = async () => {
      for (const tile of await tiles.all()) await expect(tile).toBeInViewport({ ratio: 0.99 });
      assert.ok(
        await selector.locator(`.${P}-directory-reading`).evaluate((node) => {
          const bounds = node.getBoundingClientRect();
          return (
            node.scrollHeight <= node.clientHeight + 1 &&
            [...node.querySelectorAll("button")].every((tile) => {
              const rect = tile.getBoundingClientRect();
              const portrait = tile.querySelector(".marinara-capability-villages-avatar").getBoundingClientRect();
              return (
                rect.top >= bounds.top &&
                rect.bottom <= bounds.bottom + 1 &&
                Math.abs(portrait.width - portrait.height) < 1 &&
                portrait.width >= 32
              );
            })
          );
        }),
        "Four complete tiles and square portraits fit without scrolling",
      );
    };
    await checkFourTiles();
    await page.screenshot({ path: resolve(output, `four-tiles-${width}-${height}.png`) });
    const tileSizes = await tiles.evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.querySelector(".marinara-capability-villages-avatar").getBoundingClientRect();
        return [rect.width, rect.height];
      }),
    );
    await selector.getByRole("button", { name: "Open Mara profile" }).click();
    if (width > 700)
      assert.deepEqual(
        await tiles.evaluateAll((nodes) =>
          nodes.map((node) => {
            const rect = node.querySelector(".marinara-capability-villages-avatar").getBoundingClientRect();
            return [rect.width, rect.height];
          }),
        ),
        tileSizes,
        "Four-tile portraits retain their size beside a profile",
      );
    await page
      .getByRole("navigation", { name: "Village navigation", exact: true })
      .getByRole("button", { name: "People", exact: true })
      .click();
    await checkFourTiles();
    village.villagers.push({ ...originalRoster[1], characterId: "fifth", name: "Fifth neighbor" });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const fivePages = selector.getByRole("navigation", { name: "People pages" });
    await expect(fivePages.getByRole("status")).toHaveText("1 / 2");
    await expect(tiles).toHaveCount(4);
    for (const tile of await tiles.all()) await expect(tile).toBeInViewport({ ratio: 0.99 });
    await fivePages.getByRole("button", { name: "Next people page" }).click();
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toHaveAccessibleName("Open Fifth neighbor profile");
    await expect(fivePages.getByRole("button", { name: "Next people page" })).toBeDisabled();
    await fivePages.getByRole("button", { name: "Previous people page" }).click();
    await expect(tiles).toHaveCount(4);
    await search.fill("No resident has this name");
    await expect(selector.getByText("No matching villagers.", { exact: true })).toBeVisible();
    await expect(fivePages).toHaveCount(0);
    await search.fill("");
    await expect(fivePages.getByRole("status")).toHaveText("1 / 2");
    await closePeople();
    village.villagers = originalRoster;
    if (width === 1440 || (width === 390 && height === 844)) {
      const savedVillagers = village.villagers;
      village.villagers = [
        ...Array.from({ length: 40 }, (_, index) => ({
          ...savedVillagers[1],
          characterId: `extra-${index}`,
          name: `Neighbor ${index}`,
          summary: "",
          tags: [],
        })),
        ...savedVillagers,
      ];
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await people.click();
      await expect(selector.getByRole("button", { name: /^Open .* profile$/ })).toHaveCount(4);
      const list = selector.locator(`.${P}-directory-reading`);
      const pages = selector.getByRole("navigation", { name: "People pages" });
      await expect(pages.getByRole("status")).toHaveText("1 / 11");
      await expect(pages.getByRole("button", { name: "Previous people page" })).toBeDisabled();
      for (let index = 0; index < 10; index++) await pages.getByRole("button", { name: "Next people page" }).click();
      await expect(pages.getByRole("status")).toHaveText("11 / 11");
      await expect(pages.getByRole("button", { name: "Next people page" })).toBeDisabled();
      await expect(selector.getByRole("button", { name: /^Open .* profile$/ })).toHaveCount(2);
      assert.ok(
        await list.evaluate((node) => node.scrollHeight <= node.clientHeight + 1),
        "Pagination replaces roster scrolling",
      );
      await selector.getByRole("button", { name: `Open ${secondName} profile` }).click();
      await page
        .getByRole("navigation", { name: "Village navigation", exact: true })
        .getByRole("button", { name: "People", exact: true })
        .click();
      await expect(pages.getByRole("status")).toHaveText("11 / 11");
      await search.fill("Mara");
      await expect(selector.getByRole("button", { name: "Open Mara profile" })).toBeVisible();
      await expect(pages).toHaveCount(0);
      await search.fill("");
      await expect(pages.getByRole("status")).toHaveText("1 / 11");
      await pages.getByRole("button", { name: "Next people page" }).click();
      await closePeople();
      await expect(people).toBeFocused();
      await people.click();
      await expect(pages.getByRole("status")).toHaveText("2 / 11");
      village.villagers = savedVillagers;
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(pages).toHaveCount(0);
      await expect(selector.getByRole("button", { name: /^Open .* profile$/ })).toHaveCount(2);
      await closePeople();
    } else {
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    }
    await page.getByRole("button", { name: "More", exact: true }).click();
    const menu = page.getByRole("navigation", { name: "Settings sections" });
    for (const name of ["Relationships", "Memories", "Villager Agendas", "DEBUG: Villager Wishes"])
      await expect(menu.getByRole("button", { name, exact: true })).toHaveCount(0);
    await page.getByRole("navigation", { name: "Village navigation" }).getByRole("button", { name: "People" }).click();
    const directory = page.getByRole("main", { name: "Villagers directory" });
    await expect(page.locator(`.${P}-desk-workspace`)).toHaveAttribute("data-phase", "open");
    await expect(menu).toHaveCount(0);
    await expect(directory.getByRole("searchbox", { name: "Search villagers" })).toHaveCount(0);
    await expect(directory.getByRole("button", { name: "Add a villager" })).toHaveCount(0);
    await expect(directory.getByText("explorer", { exact: true })).toHaveCount(0);
    await expect(directory.getByRole("button", { name: /^Open .* profile$/ })).toHaveCount(2);
    const galleryPortraits = directory.locator(`.${P}-avatar`);
    const portraitSizes = await galleryPortraits.evaluateAll((nodes) =>
      nodes.map((node) => {
        const { width, height } = node.getBoundingClientRect();
        return { width, height };
      }),
    );
    await directory.getByRole("button", { name: "Open Mara profile" }).click();
    const profile = page.getByRole("region", { name: "Mara profile", exact: true });
    await expect(profile.getByRole("button", { name: "Message", exact: true })).toHaveCount(0);
    const tabs = page.getByRole("navigation", { name: "Villager profile sections" });
    const chooseSection = async (label) => {
      if (["Agenda", "Venues"].includes(label))
        return clickCharacterTool(page, label === "Agenda" ? "Inspect Agenda" : "Venue connections");
      return width <= 700
        ? page.getByRole("combobox", { name: "Section" }).selectOption({ label })
        : tabs.getByRole("button", { name: label, exact: true }).click();
    };
    await expect(profile).toBeVisible();
    const neutralArtwork = page.getByRole("img", { name: "Mara — neutral sprite", exact: true });
    await expect(neutralArtwork.locator("image")).toHaveAttribute("href", neutralSprite);
    const [inkX, inkY, inkWidth, inkHeight] = (await neutralArtwork.getAttribute("viewBox")).split(" ").map(Number);
    assert(
      inkX <= 320 && inkY <= 80 && inkX + inkWidth >= 704 && inkY + inkHeight >= 1450,
      "Visible-art framing keeps the complete source character",
    );
    assert(inkWidth < 410 && inkHeight < 1400, "Transparent canvas padding does not shrink the sprite");
    if (width > 700)
      assert.deepEqual(
        await galleryPortraits.evaluateAll((nodes) =>
          nodes.map((node) => {
            const { width, height } = node.getBoundingClientRect();
            return { width, height };
          }),
        ),
        portraitSizes,
        "Selecting a resident preserves portrait dimensions",
      );
    assert(
      await profile.locator(`.${P}-dossier-biography`).evaluate((node) => node.scrollHeight <= node.clientHeight + 1),
      "Biography has no clipped or separately scrolling text",
    );
    await expect(tabs.getByRole("button", { name: "Agenda", exact: true })).toHaveCount(0);
    await expect(tabs.getByRole("button", { name: "Venues", exact: true })).toHaveCount(0);
    await expect(profile.getByRole("button", { name: "Inspect", exact: true })).toHaveCount(0);
    await expect(profile.getByRole("heading", { name: "Mara", exact: true })).toHaveCount(1);
    await expect(profile.getByRole("heading", { name: "Mara", exact: true })).toBeInViewport({ ratio: 1 });
    const overview = profile.getByRole("region", { name: "Overview content" });
    const villagerBack = profile.getByRole("button", { name: "Back to Villagers", exact: true });
    if (width <= 700) {
      await expect(villagerBack).toBeVisible();
      const backBounds = await villagerBack.boundingBox();
      const nameTop = await profile.getByRole("heading", { name: "Mara", exact: true }).evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect().top;
      });
      assert(
        backBounds.y + backBounds.height <= nameTop + 1,
        "Back button is above the person's name: " + JSON.stringify({ width, height, backBounds, nameTop }),
      );
      await villagerBack.click();
      await expect(selector).toBeVisible();
      await expect(selector.getByRole("button", { name: "Villagers", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await selector.getByRole("button", { name: "Open Mara profile" }).click();
    } else await expect(villagerBack).toBeHidden();
    await expect(profile.getByRole("button", { name: "Close ×", exact: true })).toHaveCount(0);
    await expect(selector.getByText(/^[0-9]+ villagers$/)).toHaveCount(0);
    await expect(overview.getByRole("heading", { name: "Relationships", exact: true })).toHaveCount(0);
    await expect(overview.getByRole("heading", { name: "Wishes", exact: true })).toHaveCount(0);
    await expect(overview.getByText("Mara has expressed an interest in talking again.")).toHaveCount(0);
    await expect(overview.getByText("Mara and Eli are friends")).toHaveCount(0);
    await expect(overview.getByText("Learn to swim")).toHaveCount(0);
    await expect(overview.getByText("Often reads at the Mill")).toHaveCount(0);
    if (exerciseActions) {
      const planner = overview.getByRole("group", { name: "Day planner", exact: true });
      await planner.getByRole("button", { name: "Tuesday, Nov 17" }).click();
      const pm = planner.getByRole("group", { name: "PM", exact: true });
      await expect(pm.getByRole("button")).toHaveCount(1);
      const disclosed = pm.getByRole("button", { name: "4:00–5:00 PM, Sort maps, The Mill", exact: true });
      await expect(disclosed).toBeVisible();
      await planner.screenshot({ path: resolve(output, `agenda-discoveries-${width}-${height}.png`) });
      await disclosed.click();
      await expect(overview.getByRole("status")).toHaveText("4:00–5:00 PM, Sort maps, The Mill");
      await planner.getByRole("button", { name: "Monday, Nov 16" }).click();
    }
    if (width === 1440) {
      const planner = overview.getByRole("group", { name: "Day planner", exact: true });
      const maps = planner.getByRole("button", { name: /Review maps/ });
      const monday = planner.getByRole("button", { name: "Monday, Nov 16" });
      const tuesday = planner.getByRole("button", { name: "Tuesday, Nov 17" });
      await expect(monday).toHaveAttribute("aria-pressed", "true");
      await maps.click();
      await expect(overview.getByRole("status")).toContainText("Review maps");
      await expect(overview.getByRole("button", { name: /PRIVATE scheduled task/ })).toHaveCount(0);
      await tuesday.click();
      await expect(maps).toHaveCount(0);
      await expect(overview.getByRole("status")).toHaveCount(0);
      await clickCharacterTool(page, "Inspect");
      await expect(tuesday).toHaveAttribute("aria-pressed", "true");
      await monday.click();
      await expect(overview.getByRole("button", { name: /PRIVATE scheduled task/ })).toBeVisible();
      const am = planner.getByRole("group", { name: "AM", exact: true });
      const pm = planner.getByRole("group", { name: "PM", exact: true });
      await expect(am.getByRole("button", { name: /Sleeping/ })).toBeVisible();
      await expect(pm.getByRole("button", { name: /Review maps/ })).toBeVisible();
      const rowStyle = (row) =>
        row.evaluate((button) => {
          const style = getComputedStyle(button);
          return { fill: style.backgroundColor, marker: parseFloat(style.borderInlineStartWidth) };
        });
      const ordinary = await rowStyle(am.getByRole("button", { name: /PRIVATE scheduled task/ }));
      const agreed = await rowStyle(maps);
      assert.equal(ordinary.fill, "rgba(0, 0, 0, 0)");
      assert.notEqual(agreed.fill, ordinary.fill, "An unselected agreed plan is highlighted across the row");
      assert.ok(ordinary.marker >= 6 && agreed.marker >= 6, "Color markers are visible on both kinds of row");
      const [left, right] = await Promise.all([am.boundingBox(), pm.boundingBox()]);
      assert.ok(Math.abs(left.y - right.y) < 1 && left.x + left.width <= right.x, "AM and PM sit side by side");
      const tints = await Promise.all(
        [/Sleeping/, /PRIVATE scheduled task/, /Review maps/].map((name) =>
          planner.getByRole("button", { name }).evaluate((button) => getComputedStyle(button).borderInlineStartColor),
        ),
      );
      assert.equal(new Set(tints).size, 3, "Sleep, routine, and agreed plans are distinct");
      await clickCharacterTool(page, "Leave Inspect");
      await expect(overview.getByRole("button", { name: /PRIVATE scheduled task/ })).toHaveCount(0);
      await expect(overview.getByRole("button", { name: /Review maps/ })).toBeVisible();
    }
    await expect(overview.getByText("Home · The Mill", { exact: true })).toBeVisible();
    await expect(overview.getByText("Work · The Harbour", { exact: true })).toBeVisible();
    await expect(overview.getByText("Work · The Market", { exact: true })).toBeVisible();
    await expect(overview.getByText(/PRIVATE/)).toHaveCount(0);
    if (width === 1440) {
      village.settings.venues[0].residentIds = [];
      village.settings.venues[1].residentIds = ["mara"];
      village.settings.venues[1].name = "New Harbour";
      village.settings.venues[2].workerIds = [];
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(overview.getByText("Home · New Harbour", { exact: true })).toBeVisible();
      await expect(overview.getByText("Work · New Harbour", { exact: true })).toBeVisible();
      await expect(overview.getByText("Home · The Mill", { exact: true })).toHaveCount(0);
      await expect(overview.getByText("Work · The Market", { exact: true })).toHaveCount(0);
      village.settings.venues[0].residentIds = ["mara"];
      village.settings.venues[1].residentIds = [];
      village.settings.venues[1].name = "The Harbour";
      village.settings.venues[2].workerIds = ["mara"];
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(overview.getByText("Home · The Mill", { exact: true })).toBeVisible();
    }
    const savedProfiles = structuredClone(relationships.profiles);
    relationships.profiles = [];
    relationships.starting.pending = true;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(overview.getByText("Profile information is still being prepared.")).toBeVisible();
    await expect(overview.getByText("Home · The Mill", { exact: true })).toBeVisible();
    await expect(overview.getByText("No relationship shared yet.")).toHaveCount(0);
    relationships.profiles = savedProfiles;
    relationships.starting.pending = false;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(overview.getByText("Mara and Eli are friends")).toHaveCount(0);
    assert.equal(reads.filter((path) => path.endsWith("/memories/inspect")).length, 0);
    if (width !== 1440) assert.equal(reads.filter((path) => path.endsWith("/agendas")).length, 0);
    await chooseSection("Venues");
    await expect(profile.getByRole("heading", { name: "The Mill", exact: true })).toBeVisible();
    await expect(profile.getByRole("heading", { name: "The Harbour", exact: true })).toBeVisible();
    await expect(profile.getByText("Mara's workshop", { exact: true })).toHaveCount(0);
    await expect(profile.getByText("Unseen private place", { exact: true })).toHaveCount(0);
    await expect(profile.getByRole("button", { name: /Projects Open Projects/ })).toHaveCount(0);
    await expect(profile.getByRole("button", { name: /Housing Requests Open Housing Requests/ })).toBeVisible();
    await clickCharacterTool(page, "Inspect");
    await expect(profile.getByText("Mara's workshop", { exact: true })).toHaveCount(0);
    await expect(profile.getByRole("heading", { name: "Unseen private place", exact: true })).toBeVisible();
    await expect(profile.getByText("Other person's request", { exact: true })).toHaveCount(0);
    await profile.getByRole("button", { name: /Housing Requests Open Housing Requests/ }).click();
    await expect(page.getByRole("heading", { name: "Housing Requests", exact: true })).toBeVisible();
    await page.getByRole("navigation", { name: "Village navigation" }).getByRole("button", { name: "People" }).click();
    await directory.getByRole("button", { name: "Open Mara profile" }).click();
    assert.deepEqual(
      writes.map((row) => row.path),
      [],
    );
    await chooseSection("Overview");
    const signature = profile.getByRole("img", { name: "Mara's signature", exact: true, includeHidden: true });
    await expect(signature).toBeVisible();
    await expect(signature.locator('[data-hand="lively"]')).toHaveText("Mara");
    const tools = await openCharacterTools(page);
    await expect(tools.getByRole("heading", { name: "Character Tools", exact: true })).toBeVisible();
    await expect(overview).toHaveCount(0);
    await expect(tabs.getByRole("button", { name: "Character Tools", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await profile.getByRole("button", { name: "Generate signature", exact: true }).click();
    await expect(profile.getByRole("button", { name: "Regenerate signature", exact: true })).toBeVisible();
    await expect(signature.locator("img")).toHaveAttribute("src", signatureUrl);
    await chooseSection("Overview");
    assert.equal(writes.at(-1).path.endsWith("/villagers/mara/signature"), true);
    // Old saved derivatives may contain both enclosed white fills and matte edges.
    // Verify the actual notebook pixels, rather than only checking the CSS rule.
    const oldArt = signature.locator("img");
    await oldArt.evaluate(async (element) => {
      element.src =
        "data:image/svg+xml," +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="120"><rect width="180" height="120" fill="white"/><rect x="20" y="30" width="140" height="70" fill="black"/><rect x="40" y="45" width="100" height="40" fill="white"/><rect x="70" y="10" width="40" height="8" fill="rgb(230,230,230)"/></svg>',
        );
      await element.decode();
    });
    await oldArt.scrollIntoViewIfNeeded();
    // Chromium can round a clipped edge by a fraction of one pixel after scrolling.
    await expect(oldArt).toBeInViewport({ ratio: 0.99 });
    // Element screenshots use the same scroll-aware clip for both captures.
    // boundingBox is viewport-relative; a page screenshot clip is not.
    const oldVisible = PNG.sync.read(await oldArt.screenshot({ animations: "disabled" }));
    await oldArt.evaluate((element) => {
      element.style.opacity = "0";
    });
    const notebookOnly = PNG.sync.read(await oldArt.screenshot({ animations: "disabled" }));
    await oldArt.evaluate((element) => {
      element.style.opacity = "";
    });
    const sample = (png, x, y) => {
      const offset = (Math.floor((y / 120) * png.height) * png.width + Math.floor((x / 180) * png.width)) * 4;
      return Array.from(png.data.slice(offset, offset + 3));
    };
    // Separate browser composites can differ by a few 8-bit levels at subpixel
    // positions. Opaque white paper differs by dozens of levels on this notebook.
    const pixelTolerance = 4;
    for (const [x, y] of [
      [5, 5],
      [90, 65],
    ]) {
      const visible = sample(oldVisible, x, y),
        paper = sample(notebookOnly, x, y);
      assert.ok(
        visible.every((value, channel) => Math.abs(value - paper[channel]) <= pixelTolerance),
        `Existing saved white fills reveal the notebook unchanged at ${width}x${height} (${x},${y}): ${JSON.stringify({ visible, paper })}`,
      );
    }
    const faintVisible = sample(oldVisible, 90, 14),
      faintPaper = sample(notebookOnly, 90, 14);
    assert.ok(
      faintVisible.every((value, channel) => value <= faintPaper[channel] + pixelTolerance),
      "Old matte edges cannot brighten the notebook",
    );
    await page.screenshot({ path: resolve(output, `signature-white-matte-${width}-${height}.png`) });

    for (const [markWidth, markHeight] of [
      [200, 900],
      [1200, 120],
      [400, 400],
    ]) {
      const art = signature.locator("img");
      await art.evaluate(
        async (element, [w, h]) => {
          element.src =
            "data:image/svg+xml," +
            encodeURIComponent(
              `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#c34b82"/></svg>`,
            );
          await element.decode();
        },
        [markWidth, markHeight],
      );
      const bounds = await art.boundingBox();
      assert.ok(bounds.width <= 280.5 && bounds.height <= 240.5, "Mark fits the responsive signature area");
      assert.ok(
        Math.abs(bounds.width / bounds.height - markWidth / markHeight) < 0.02,
        "Artwork keeps its proportions",
      );
      await art.scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(output, `signature-${markWidth}x${markHeight}-${width}-${height}.png`) });
    }
    await signature.locator("img").evaluate((element, url) => {
      element.src = url;
    }, signatureUrl);

    if (exerciseActions) {
      assert.equal(writes.at(-1).body.expectedAttempt, 0);
      failSignature = true;
      await openCharacterTools(page);
      await profile.getByRole("button", { name: "Regenerate signature", exact: true }).click();
      await expect(profile.getByRole("alert")).toContainText("Signature provider unavailable");
      await expect(signature.locator("img")).toHaveAttribute("src", signatureUrl);
      failSignature = false;
      await profile.getByRole("button", { name: "Retry signature", exact: true }).click();
      await expect(profile.getByRole("alert")).toHaveCount(0);
      await chooseSection("Overview");
    }
    await page.screenshot({ path: resolve(output, `overview-${width}-${height}.png`) });
    await expect.poll(() => page.evaluate(() => document.fonts.check('17px "Villages Notebook"'))).toBe(true);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      false,
      "Profile fits viewport",
    );
    if (width <= 700) {
      const paper = profile.locator(`xpath=ancestor::*[contains(@class,'${P}-dossier-root')]`);
      await tabs.getByRole("button", { name: "Character Tools", exact: true }).scrollIntoViewIfNeeded();
      const position = await paper.evaluate((node) => {
        node.scrollTop += 60;
        return node.scrollTop;
      });
      assert(position > 0, "Long mobile profiles scroll as one paper sheet");
      await expect(tabs.getByRole("button", { name: "Character Tools", exact: true })).toBeInViewport({ ratio: 0.99 });
      await chooseSection("Relationships");
      assert.equal(await paper.evaluate((node) => node.scrollTop), 0, "A new section starts at the top");
      await chooseSection("Overview");
      assert.equal(
        await paper.evaluate((node) => node.scrollTop),
        position,
        "Returning restores the section reading position",
      );
      await paper.evaluate((node) => {
        node.scrollTop = 0;
      });
    }
    if (width > 700) {
      await tabs.getByRole("button", { name: "Overview", exact: true }).focus();
      await page.keyboard.press("Tab");
      const relationshipTab = tabs.getByRole("button", { name: "Relationships", exact: true });
      await expect(relationshipTab).toBeFocused();
      assert.ok(
        await relationshipTab.evaluate((node) => parseFloat(getComputedStyle(node).outlineWidth) >= 3),
        "Keyboard focus is visible",
      );
    } else {
      await profile.getByRole("combobox", { name: "Section" }).focus();
      await expect(profile.getByRole("combobox", { name: "Section" })).toBeFocused();
    }
    for (const label of ["Relationships", "Wishes", "Memories", "Overview", "Venues"]) {
      await chooseSection(label);
      await expect(profile.getByRole("heading", { name: "Mara", exact: true, level: 1 })).toBeVisible();
      await expect(profile.getByText(/PRIVATE/)).toHaveCount(0);
      await expect(profile.getByRole("checkbox")).toHaveCount(0);
    }
    await expect(profile.getByText(/Harbour · Standing access/)).toBeVisible();
    await expect(profile.getByText("Agenda destination", { exact: true })).toHaveCount(0);
    await chooseSection("Wishes");
    await expect(profile.getByText("Learn to swim", { exact: true }).filter({ visible: true }).first()).toBeVisible();
    let wishPages = 0;
    while (
      !(await profile.getByText("Shared wish 12", { exact: true }).filter({ visible: true }).first().isVisible())
    ) {
      await profile.getByRole("button", { name: "Next Wishes page", exact: true }).click();
      assert(++wishPages < 20);
    }
    await expect(profile.getByText("Shared wish 12", { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expect(profile.locator(`.${P}-dossier-turn`)).toHaveCount(0);
    await page.screenshot({ path: resolve(output, `wishes-${width}-${height}.png`) });
    await clickCharacterTool(page, "Inspect");
    await expect(profile.getByText("PRIVATE MARA WISH", { exact: true })).toBeVisible();
    await expect(profile.getByText("PRIVATE ELI WISH", { exact: true })).toHaveCount(0);
    await chooseSection("Agenda");
    await expect(profile.getByRole("checkbox", { name: "Schedule influence" })).toHaveCount(0);
    await profile.getByRole("button", { name: "Regenerate Agenda", exact: true }).click();
    try {
      await expect.poll(() => writes.at(-1).path.endsWith("/agendas/mara/regenerate")).toBe(true);
    } catch (cause) {
      await page.screenshot({ path: resolve(output, `agenda-failure-${width}.png`) });
      console.error(
        JSON.stringify({
          width,
          writes: writes.slice(-6),
          errors,
          alerts: await profile.getByRole("alert").allTextContents(),
        }),
      );
      throw cause;
    }
    await chooseSection("Venues");
    await expect(profile.getByText(/Agenda destination/)).toHaveCount(0);
    await chooseSection("Relationships");
    await expect(profile.getByText("Often reads at the Mill")).toHaveCount(0);
    const relationshipCards = profile.locator(".villages-relationship-scores > article");
    await expect(relationshipCards).toHaveCount(2);
    await expect(relationshipCards.nth(0).getByText("Rowan", { exact: true })).toHaveCount(0);
    await expect(relationshipCards.nth(0).getByText("I enjoy when you visit.", { exact: true })).toBeVisible();
    await expect(relationshipCards.nth(0).getByText("Warmth", { exact: true })).toBeVisible();
    await expect(relationshipCards.nth(0).getByText("Romantic interest", { exact: true })).toBeVisible();
    await expect(relationshipCards.nth(1).getByRole("heading", { name: secondName, exact: true })).toBeVisible();
    await expect(relationshipCards.nth(1).getByRole("heading", { name: "Mina", exact: true })).toBeVisible();
    await expect(relationshipCards.nth(1).getByText("Warmth", { exact: true })).toHaveCount(0);
    await expect(relationshipCards.nth(1).getByText("Romantic interest", { exact: true })).toHaveCount(0);
    assert(
      await relationshipCards
        .nth(0)
        .locator(".villages-relationship-meters")
        .evaluate((node) => {
          const panel = node.getBoundingClientRect();
          const [warmthLabel, warmth, romanceLabel, romance] = Array.from(node.children, (child) =>
            child.getBoundingClientRect(),
          );
          return [
            [warmthLabel, warmth],
            [romanceLabel, romance],
          ].every(
            ([label, meter]) =>
              panel.left < label.left &&
              label.right <= meter.left &&
              meter.right < panel.right &&
              label.top < meter.bottom &&
              meter.top < label.bottom,
          );
        }),
      "Both player labels and meters fit side by side in the inset panel",
    );
    await expect(profile.getByRole("meter", { name: "Warmth toward you", exact: true })).toHaveAttribute(
      "aria-valuenow",
      "3",
    );
    await expect(profile.getByRole("meter", { name: "Warmth toward " + secondName, exact: true })).toHaveAttribute(
      "aria-valuenow",
      "-10",
    );
    const romance = profile.getByRole("meter", { name: "Romantic interest toward you", exact: true });
    await expect(romance).toHaveAttribute("aria-valuemin", "-20");
    await expect(romance).toHaveAttribute("aria-valuemax", "20");
    await expect(romance).toHaveAttribute("aria-valuenow", "7");
    await expect(romance.locator("[data-fill=full]")).toHaveCount(3);
    await expect(romance.locator("[data-fill=half]")).toHaveCount(1);
    const negativeRomance = profile.getByRole("meter", { name: "Romantic interest toward " + secondName, exact: true });
    await expect(negativeRomance).toHaveAttribute("aria-valuenow", "-16");
    await expect(negativeRomance).toHaveAttribute("data-negative", "true");
    await expect(negativeRomance.locator("[data-fill=full]")).toHaveCount(8);
    const neutralRomance = relationshipCards
      .nth(1)
      .getByRole("meter", { name: "Romantic interest toward Mina", exact: true });
    await expect(neutralRomance).toHaveAttribute("aria-valuetext", "Neutral");
    await expect(neutralRomance.locator("[data-fill=empty]")).toHaveCount(10);
    for (const hearts of [romance, negativeRomance, neutralRomance]) await expect(hearts).toHaveText(/^[♥\s]+$/u);
    assert(
      await negativeRomance.evaluate(
        (node) =>
          node.lastElementChild.getBoundingClientRect().right <= node.parentElement.getBoundingClientRect().right + 1,
      ),
    );
    await expect(profile.getByText("I enjoy when you visit.", { exact: true })).toBeVisible();
    await profile
      .locator(".villages-relationship-scores")
      .screenshot({ path: resolve(output, "relationship-meters-" + width + "-" + height + ".png") });
    await expect(profile.getByText("PRIVATE MARA STANCE", { exact: true })).toBeVisible();
    await expect(profile.getByText("Starting history returned an invalid connection.", { exact: false })).toBeVisible();
    await profile.getByRole("button", { name: "Retry unfinished work", exact: true }).click();
    await expect(profile.getByRole("button", { name: "Retry unfinished work", exact: true })).toHaveCount(0);
    assert.equal(writes.findLast((row) => row.path.endsWith("/background/retry")).body.expectedAttempt, 1);
    await profile.getByText("Show sources", { exact: true }).click();
    await expect(profile.locator("blockquote")).toContainText("I enjoyed talking.");
    await expect(profile.getByRole("spinbutton")).toHaveCount(0);
    await page.screenshot({ path: resolve(output, `relationships-${width}-${height}.png`) });
    if (exerciseActions) {
      await chooseSection("Agenda");
      const pendingAgenda = hold(() => true);
      heldAgenda = pendingAgenda;
      await profile.getByRole("button", { name: "Regenerate Agenda", exact: true }).click();
      await expect.poll(() => pendingAgenda.started).toBe(1);
      await chooseSection("Overview");
      await openCharacterTools(page);
      const compare = profile.getByRole("button", { name: "Compare card", exact: true });
      await expect(compare).toBeDisabled();
      denyRelationshipRead = true;
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(
        page
          .getByRole("group", { name: "Profile actions", exact: true, includeHidden: true })
          .getByRole("button", { name: "Inspect", exact: true, includeHidden: true }),
      ).toBeVisible();
      await expect(compare).toBeEnabled();
      const finishedAgenda = page.waitForResponse((response) => response.url().endsWith("/agendas/mara/regenerate"));
      pendingAgenda.release();
      heldAgenda = null;
      await (await finishedAgenda).finished();
      await expect(compare).toBeEnabled();
      await chooseSection("Overview");
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(profile.getByRole("alert")).toHaveCount(0);
      await clickCharacterTool(page, "Inspect");
    }
    await chooseSection("Overview");
    await page.evaluate((tag) => {
      const game = document.querySelector(tag);
      game.style.height = "calc(100vh - 80px)";
      game.style.marginTop = "80px";
      const control = document.createElement("button");
      control.id = "engine-control";
      control.textContent = "Engine control";
      control.style.cssText = "position:fixed;top:0;left:0;height:60px;z-index:10";
      control.addEventListener("click", () => {
        control.dataset.clicked = "true";
      });
      document.body.append(control);
    }, P);
    const mailboxTab = page
      .getByRole("navigation", { name: "Village navigation" })
      .getByRole("button", { name: "Mailbox", exact: true });
    await mailboxTab.click();
    const mail = page.getByRole("dialog", { name: "Mailbox", exact: true });
    await expect(mail).toBeVisible();
    await expect(page.locator(`.${P}-desk-workspace`)).toHaveAttribute("data-phase", "open");
    const reopenLetter = async (folder) => {
      const folderBack = mail.getByRole("button", { name: /← Inbox|← Sent/ });
      if (await folderBack.isVisible()) await folderBack.click();
      await mail.getByRole("button", { name: "Close Mailbox", exact: true }).click();
      await mailboxTab.click();
      await expect(mail).toBeVisible();
      const back = mail.getByRole("button", { name: /Back to letters|← Inbox|← Sent/ });
      if (await back.isVisible()) await back.click();
      await mail.getByRole("button", { name: folder, exact: true }).click();
      await mail.getByRole("navigation", { name: "Letters" }).getByRole("button", { name: /Mara/ }).first().click();
    };
    const bounds = await page.evaluate((tag) => {
      const game = document.querySelector(tag).getBoundingClientRect();
      const overlay = document.querySelector(".villages-mailbox-overlay").getBoundingClientRect();
      return {
        game: { top: game.top, bottom: game.bottom, left: game.left, right: game.right },
        overlay: { top: overlay.top, bottom: overlay.bottom, left: overlay.left, right: overlay.right },
      };
    }, P);
    assert(
      bounds.overlay.top >= bounds.game.top &&
        bounds.overlay.bottom <= bounds.game.bottom &&
        bounds.overlay.left >= bounds.game.left &&
        bounds.overlay.right <= bounds.game.right,
      "Mailbox stays within the game window",
    );
    const dialogBounds = await mail.evaluate((node) => {
      const dialog = node.getBoundingClientRect();
      const overlay = node.closest(".villages-mailbox-overlay").getBoundingClientRect();
      return {
        top: dialog.top,
        bottom: dialog.bottom,
        overlayTop: overlay.top,
        overlayBottom: overlay.bottom,
        css: {
          height: getComputedStyle(node).height,
          maxHeight: getComputedStyle(node).maxHeight,
          minHeight: getComputedStyle(node).minHeight,
          overlayGrid: getComputedStyle(node.closest(".villages-mailbox-overlay")).gridTemplateRows,
        },
      };
    });
    assert(
      dialogBounds.top >= dialogBounds.overlayTop - 1 && dialogBounds.bottom <= dialogBounds.overlayBottom + 1,
      `Mailbox dialog fits inside its overlay: ${JSON.stringify({ width, height, dialogBounds })}`,
    );
    await page.locator("#engine-control").click();
    await expect(page.locator("#engine-control")).toHaveAttribute("data-clicked", "true");
    await mail.getByRole("button", { name: "Write a letter", exact: true }).click();
    await mail.getByLabel("Recipient").selectOption("mara");
    if (exerciseActions) {
      await mail.getByLabel("Recipient").selectOption("river-visitor");
      const preference = mail.getByLabel("Visit preference");
      await expect(preference).toHaveValue("");
      await preference.selectOption("space");
      await mail.getByLabel("Recipient").selectOption("mara");
      await expect(preference).toHaveCount(0);
    }
    const draft = mail.getByRole("textbox", { name: "Personal message" });
    const exactMessage = "Let's talk later.\n  Exact text";
    await draft.fill(exactMessage);
    await mail.getByRole("button", { name: "Close Mailbox" }).click();
    await expect(page.locator(`.${P}-desk-workspace :focus`)).toBeVisible();
    await mailboxTab.click();
    await expect(draft).toHaveValue(exactMessage);
    await mail.getByRole("button", { name: "Send letter", exact: true }).click();
    await expect(mail.getByLabel("Personal mail").getByText(exactMessage, { exact: true })).toBeVisible();
    await expect
      .poll(() => writes.findLast((row) => row.path.endsWith("/mailbox/threads"))?.body.text)
      .toBe(exactMessage);
    assert.equal(
      await mail.evaluate((node) => node.scrollWidth > node.clientWidth + 1),
      false,
      "Mailbox fits desktop and phone",
    );
    if (width <= 704) {
      await expect(mail.getByRole("navigation", { name: "Letters" })).toBeHidden();
      await expect(mail.getByRole("button", { name: /Back to letters|← Inbox|← Sent/ })).toBeVisible();
    }
    await page.screenshot({ path: resolve(output, `mailbox-${width}-${height}.png`) });
    await expect(mail.getByRole("button", { name: /Cancel letter|Retry/ })).toHaveCount(0);
    await expect(mail.getByText("pending", { exact: true })).toHaveCount(0);
    if (width === 390) {
      const outgoing = mailbox.threads[0].messages.findLast((message) => message.fromId === "player");
      outgoing.retryAvailable = true;
      outgoing.error = "Letter processing needs attention.";
      await reopenLetter("Sent");
      await expect(mail.getByRole("button", { name: "Retry", exact: true })).toBeVisible({ timeout: 10000 });
      await mail.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(mail.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
      assert.equal(outgoing.text, exactMessage, "Recovery retains the sent letter");
    }
    const firstMailId = writes.findLast((row) => row.path.endsWith("/mailbox/threads")).body.requestId;
    if (width <= 704) await mail.getByRole("button", { name: /Back to letters|← Inbox|← Sent/ }).click();
    await mail.getByRole("button", { name: "Write a letter", exact: true }).click();
    await mail.getByLabel("Recipient").selectOption("mara");
    await draft.fill(exactMessage);
    const mailWrites = writes.filter((row) => row.path.endsWith("/mailbox/threads")).length;
    await mail.getByRole("button", { name: "Send letter", exact: true }).click();
    await expect.poll(() => writes.filter((row) => row.path.endsWith("/mailbox/threads")).length).toBe(mailWrites + 1);
    assert.notEqual(
      writes.findLast((row) => row.path.endsWith("/mailbox/threads")).body.requestId,
      firstMailId,
      "A distinct acknowledged send can repeat the same words",
    );
    await expect(mail.getByLabel("Personal mail").getByText(exactMessage, { exact: true })).toBeVisible();
    if (width <= 704) await mail.getByRole("button", { name: "← Sent", exact: true }).click();
    await mail.getByRole("button", { name: "Inbox", exact: true }).click();
    const letterRows = mail.getByRole("navigation", { name: "Letters" }).getByRole("button", { name: /Mara/ });
    await expect(letterRows).toHaveCount(2);
    await page.screenshot({ path: resolve(output, `mailbox-inbox-${width}-${height}.png`) });
    if (width === 390) failMailRead = true;
    await letterRows.first().click();
    if (width === 390) {
      await expect(mail.getByRole("button", { name: "Retry reading" })).toBeVisible();
      await expect(mail.getByLabel("Personal mail").getByText("A first letter from Mara.")).toHaveCount(0);
      assert.equal(mailbox.threads[0].messages.find((message) => message.id === "first-letter").read, false);
      await mail.getByRole("button", { name: "Retry reading" }).click();
    }
    await expect(mail.getByLabel("Personal mail").getByText("A first letter from Mara.")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() =>
          Array.from(document.fonts).some(
            (face) => face.family === "village-letter-caveat" && face.status === "loaded",
          ),
        ),
      )
      .toBe(true);
    const readingMode = mail.getByRole("button", { name: "Simple text" });
    const paperView = mail.getByLabel("Personal mail");
    await expect(paperView.locator(".villages-letter-heading")).toHaveCount(0);
    assert(await readingMode.evaluate((node) => !!node.closest("header")), "Reading mode sits beside Mailbox");
    const portrait = paperView.locator(".villages-letter-portrait");
    await expect(portrait).toBeVisible();
    assert(
      await portrait.evaluate((node) => {
        const face = node.getBoundingClientRect();
        const paper = node.closest(".villages-letter-paper").getBoundingClientRect();
        const text = node.closest(".villages-letter-pages").querySelector(".villages-letter-text");
        const range = document.createRange();
        range.selectNodeContents(text);
        const overlaps = Array.from(range.getClientRects()).some(
          (line) =>
            line.width > 1 &&
            line.height > 1 &&
            line.left < face.right - 1 &&
            line.right > face.left + 1 &&
            line.top < face.bottom - 1 &&
            line.bottom > face.top + 1,
        );
        return paper.right - face.right < 45 && !overlaps;
      }),
      "The sender portrait sits at the upper right without covering the letter",
    );
    await expect(readingMode).toHaveAttribute("aria-pressed", "false");
    await readingMode.click();
    await expect(readingMode).toHaveAttribute("aria-pressed", "true");
    assert.equal(await page.evaluate(() => localStorage.getItem("villages-letter-simple")), "true");
    assert.match(
      await mail
        .locator(".villages-letter-text")
        .first()
        .evaluate((node) => getComputedStyle(node).fontFamily),
      /system-ui/,
    );
    const letterSignature = mail.getByRole("img", { name: "Mara's signature" });
    await expect(letterSignature).toBeVisible();
    const placement = await letterSignature.evaluate((node) => {
      const signature = node.getBoundingClientRect();
      const paper = node.closest(".villages-letter-paper").getBoundingClientRect();
      return {
        signatureRight: signature.right,
        paperRight: paper.right,
        signatureTop: signature.top,
        paperTop: paper.top,
      };
    });
    assert(
      placement.paperRight - placement.signatureRight < 45 && placement.signatureTop > placement.paperTop,
      "Signature is aligned to the right of the letter",
    );
    await expect(mail.getByLabel("Personal mail").getByText("A second letter from Mara.")).toHaveCount(0);
    await page.screenshot({ path: resolve(output, `mailbox-letter-${width}-${height}.png`) });
    await expect
      .poll(() => mailbox.threads[0].messages.find((message) => message.id === "first-letter").read)
      .toBe(true);
    await expect.poll(() => writes.findLast((row) => row.path.endsWith("/read"))?.body.messageId).toBe("first-letter");
    assert.equal(mailbox.threads[0].messages.find((message) => message.id === "second-letter").read, false);
    if ([1366, 977, 390, 320].includes(width)) {
      const paper = mail.locator(".villages-letter-paper");
      const pageBody = mail.locator(".villages-letter-pages");
      const pageCounter = mail.getByLabel("Letter pages");
      const pageCount = () =>
        pageCounter
          .locator("span")
          .textContent()
          .then((text) => Number(text.split("/")[1]));
      const lastCharacterVisible = () =>
        pageBody.evaluate((node) => {
          const textNode = Array.from(node.querySelectorAll(".villages-letter-text")).at(-1).firstChild;
          const end = textNode.textContent.trimEnd().length;
          const range = document.createRange();
          range.setStart(textNode, end - 1);
          range.setEnd(textNode, end);
          const character = range.getBoundingClientRect();
          const viewport = node.getBoundingClientRect();
          return (
            character.left >= viewport.left - 1 &&
            character.right <= viewport.right + 1 &&
            character.top >= viewport.top - 1 &&
            character.bottom <= viewport.bottom + 1
          );
        });
      const shortLetter =
        "Dear friend,\n\nThe rain finally stopped this morning, so I took the long path past the mill. The garden is coming back to life, one little green shoot at a time.\n\nWould you like to walk there with me tomorrow? I will bring the tea.\n\nUntil then,\nMara";
      mailbox.threads[0].messages.find((message) => message.id === "first-letter").text = shortLetter;
      await reopenLetter("Inbox");
      await expect
        .poll(
          () =>
            mail
              .locator(".villages-letter-text")
              .allTextContents()
              .then((parts) => parts.join("")),
          { timeout: 10000 },
        )
        .toBe(shortLetter);
      await readingMode.click();
      if (width === 977) assert.equal(await pageCount(), 1, "A letter that fits uses one sheet");
      const nextPage = mail.locator('button[aria-label="Next page"]');
      const previousPage = mail.locator('button[aria-label="Previous page"]');
      while (await nextPage.isEnabled()) await nextPage.click();
      assert(await lastCharacterVisible(), "The final paper includes the end of the letter with the signature");
      assert(
        await letterSignature.evaluate((node) => {
          const signature = node.getBoundingClientRect();
          const viewport = node.closest(".villages-letter-pages").getBoundingClientRect();
          return (
            signature.right > viewport.left &&
            signature.left < viewport.right &&
            signature.bottom > viewport.top &&
            signature.top < viewport.bottom
          );
        }),
        "The signature is visible on that same paper",
      );
      if (width === 977) {
        for (const { size, singlePage } of [
          { size: { width: 720, height: 600 }, singlePage: false },
          { size: { width: 1200, height: 900 }, singlePage: null },
          { size: { width, height }, singlePage: true },
        ]) {
          await page.setViewportSize(size);
          await page.evaluate(
            () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          );
          if (singlePage !== null)
            await expect
              .poll(async () => (await pageCount()) === 1, {
                message: `Page count after resizing to ${size.width}×${size.height}`,
              })
              .toBe(singlePage);
          const paginationStates = await mail.evaluate(async (node) => {
            const states = [];
            for (let frame = 0; frame < 12; frame++) {
              await new Promise(requestAnimationFrame);
              const paper = node.querySelector(".villages-letter-pages");
              const navigation = node.querySelector(".villages-letter-pagination");
              if (frame >= 6)
                states.push(`${paper.clientHeight}:${navigation.style.display}:${navigation.textContent}`);
            }
            return states;
          });
          assert.equal(new Set(paginationStates).size, 1, "Pagination stays stable after resizing");
          while (await nextPage.isEnabled()) await nextPage.click();
          assert(await lastCharacterVisible(), "Resizing retains text on the signature's page");
        }
      }
      while (await previousPage.isEnabled()) await previousPage.click();
      await readingMode.click();

      const longLetter = "A page of words from Mara, written carefully for a friend. ".repeat(45) + "The final word.";
      mailbox.threads[0].messages.find((message) => message.id === "first-letter").text = longLetter;
      await reopenLetter("Inbox");
      await expect
        .poll(
          () =>
            mail
              .locator(".villages-letter-text")
              .allTextContents()
              .then((parts) => parts.join("")),
          { timeout: 10000 },
        )
        .toBe(longLetter);
      for (const simple of [true, false]) {
        if (!simple) await readingMode.click();
        await expect.poll(pageCount).toBeGreaterThan(1);
        await expect(readingMode).toHaveAttribute("aria-pressed", String(simple));
        assert.equal(
          await mail
            .locator(".villages-letter-text")
            .first()
            .evaluate((node) => node.style.fontStyle),
          simple ? "" : "oblique 3deg",
          "Personality-inspired styling is only applied in expressive mode",
        );
        assert.equal(
          await paper.evaluate((node) => node.scrollHeight > node.clientHeight + 1),
          false,
          "Letter paper does not scroll",
        );
        assert.equal(await paper.evaluate((node) => getComputedStyle(node).overflow), "hidden");
        const count = await pageCount();
        for (let index = 0; index < count; index++) {
          await expect(pageCounter).toContainText(`${index + 1} / ${count}`);
          if (!simple && (index === 0 || index === count - 1))
            await page.screenshot({
              path: resolve(output, `mailbox-pages-${width}-${height}-${index === 0 ? "first" : "last"}.png`),
            });
          const signaturePosition = await letterSignature.evaluate((node) => {
            const signature = node.getBoundingClientRect();
            const viewport = node.closest(".villages-letter-pages").getBoundingClientRect();
            return {
              left: signature.left - viewport.left,
              right: signature.right - viewport.left,
              width: viewport.width,
              scrollWidth: node.closest(".villages-letter-pages").scrollWidth,
              visible:
                signature.right > viewport.left + 1 &&
                signature.left < viewport.right - 1 &&
                signature.bottom > viewport.top + 1 &&
                signature.top < viewport.bottom - 1,
            };
          });
          assert.equal(
            signaturePosition.visible,
            index === count - 1,
            `Signature appears only on the final paper: ${JSON.stringify({ index, count, simple, signaturePosition })}`,
          );
          if (index === count - 1)
            assert(await lastCharacterVisible(), "The final paper includes the end of the letter with the signature");
          if (index < count - 1) await mail.getByRole("button", { name: "Next page" }).click();
        }
        if (simple) {
          while (await mail.getByRole("button", { name: "Previous page" }).isEnabled())
            await mail.getByRole("button", { name: "Previous page" }).click();
        }
      }
    }
    if (width === 390) {
      await mail.getByRole("button", { name: /Back to letters|← Inbox|← Sent/ }).click();
      await mail.getByRole("button", { name: "Write a letter", exact: true }).click();
      await mail.getByLabel("Recipient").selectOption("mara");
      await draft.fill("A letter with a lost response.");
      failMailResponse = true;
      await mail.getByRole("button", { name: "Send letter" }).click();
      await expect(mail.getByRole("alert")).toBeVisible();
      const firstAttempt = writes.findLast((row) => row.path.endsWith("/mailbox/threads")).body.requestId;
      await mail.getByLabel("Recipient").selectOption("eli");
      await draft.fill("A note for Eli.");
      await mail.getByRole("button", { name: "Send letter" }).click();
      await expect(
        mail.locator(".villages-letter-paper[data-reading=true]").getByText("A note for Eli."),
      ).toBeVisible();
      await mail.getByRole("button", { name: "← Sent", exact: true }).click();
      await mail.getByRole("button", { name: "Write a letter", exact: true }).click();
      await mail.getByLabel("Recipient").selectOption("mara");
      await expect(draft).toHaveValue("A letter with a lost response.");
      await mail.getByRole("button", { name: "Send letter" }).click();
      await expect
        .poll(() => writes.filter((row) => row.path.endsWith("/mailbox/threads")).at(-1).body.requestId)
        .toBe(firstAttempt);
      assert.equal(mailbox.threads[0].messages.filter((message) => message.id === firstAttempt).length, 1);
    }
    if (width === 977) {
      const thread = mailbox.threads[0];
      for (let i = 0; i < 120; i++)
        thread.messages.push({
          id: "older:" + String(i).padStart(3, "0"),
          fromId: "mara",
          text: "Retained older letter " + i,
          at: new Date(Date.parse(now) - (i + 1) * 60_000).toISOString(),
          status: "delivered",
          read: true,
        });
      await mail.getByRole("button", { name: "Sent", exact: true }).click();
      await expect(mail.locator(".villages-letter-row")).toHaveCount(2);
      await mail.getByRole("button", { name: "Inbox", exact: true }).click();
      await expect(mail.locator(".villages-letter-row")).toHaveCount(50);
      heldPage = hold((query) => query.folder === "sent");
      await mail.getByRole("button", { name: "Sent", exact: true }).click();
      await expect.poll(() => heldPage.started).toBeGreaterThan(0);
      await expect(mail.locator(".villages-letter-row")).toHaveCount(0);
      await expect(mail.getByText("Loading…", { exact: true })).toBeVisible();
      await mail.getByRole("button", { name: "Inbox", exact: true }).click();
      await expect(mail.locator(".villages-letter-row")).toHaveCount(50);
      const sentBarrier = heldPage;
      heldPage = null;
      sentBarrier.release();
      await expect.poll(() => sentBarrier.finished).toBe(sentBarrier.started);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(mail.getByRole("button", { name: "Inbox", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(mail.locator(".villages-letter-row")).toHaveCount(50);

      await mail.locator(".villages-letter-row").first().click();
      const paperPages = mail.getByLabel("Letter pages");
      await expect(paperPages).toBeVisible();
      await mail.getByRole("button", { name: "Next page", exact: true }).click();
      const position = await paperPages.locator("span").innerText();
      heldPage = hold((query) => !!query.cursor);
      await mail.getByRole("button", { name: "Older letters", exact: true }).click();
      await expect.poll(() => heldPage.started).toBeGreaterThan(0);
      await expect(mail.getByRole("button", { name: "Older letters", exact: true })).toBeDisabled();
      await expect(mail.locator(".villages-letter-row")).toHaveCount(0);
      await expect(paperPages.locator("span")).toHaveText(position);
      const olderBarrier = heldPage;
      heldPage = null;
      olderBarrier.release();
      await expect.poll(() => olderBarrier.finished).toBe(olderBarrier.started);
      await expect(mail.locator(".villages-letter-row")).toHaveCount(50);
      await expect(paperPages.locator("span")).toHaveText(position);
      await expect(mail.locator(".villages-letter-text").first()).toContainText("A page of words from Mara");

      await mail.getByRole("button", { name: "Close Mailbox", exact: true }).click();
      await closePeople();
      await expect(profile).not.toBeVisible();
      await expect(page.locator(`[data-desk]`)).toHaveAttribute("data-phase", "open");
      const mapButton = page.getByRole("button", { name: /Return to village|← Village/, exact: true });
      if (await mapButton.isVisible()) await mapButton.click();
      await expect(page.locator(`[data-desk]`)).toHaveAttribute("data-desk", "none");
      await page.getByRole("button", { name: /^Mailbox(?:, unread mail)?$/, exact: true }).click();
      await expect(paperPages.locator("span")).toHaveText(position);
      reopenProfileAfterMail = true;

      await mail.getByRole("button", { name: "Write a letter", exact: true }).click();
      await mail.getByLabel("Recipient").selectOption("mara");
      await draft.fill("A send whose acknowledgement arrives after page navigation.");
      heldSend = hold((body) => body.text === "A send whose acknowledgement arrives after page navigation.");
      await mail.getByRole("button", { name: "Send letter", exact: true }).click();
      await expect.poll(() => heldSend.started).toBe(1);
      await mail.getByRole("button", { name: "Older letters", exact: true }).click();
      await expect(mail.locator(".villages-letter-row")).toHaveCount(22);
      const sendBarrier = heldSend;
      heldSend = null;
      sendBarrier.release();
      await expect.poll(() => sendBarrier.finished).toBe(1);
      await expect(draft).toHaveValue("");
      await expect(mail.getByRole("button", { name: "Inbox", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(mail.locator(".villages-letter-row")).toHaveCount(22);
      await expect(draft).toBeVisible();
      assert.equal(
        mailbox.threads[0].messages.filter(
          (row) => row.text === "A send whose acknowledgement arrives after page navigation.",
        ).length,
        1,
      );
    }

    if (width === 390) {
      await mail.getByRole("button", { name: "← Sent", exact: true }).click();
    } else if (width <= 704) {
      const folderBack = mail.getByRole("button", { name: /← Inbox|← Sent/ });
      if (await folderBack.isVisible()) await folderBack.click();
    }
    await mail.getByRole("button", { name: "Close Mailbox" }).click();
    if (reopenProfileAfterMail) {
      await people.click();
      await directory.getByRole("button", { name: "Open Mara profile", exact: true }).click();
      await clickCharacterTool(page, "Inspect");
    }
    if (
      (await page
        .getByRole("group", { name: "Profile actions", exact: true, includeHidden: true })
        .getByRole("button", { name: /^(?:Leave )?Inspect$/, exact: true, includeHidden: true })
        .getAttribute("aria-pressed")) === "false"
    )
      await clickCharacterTool(page, "Inspect");
    await chooseSection("Memories");
    await expect(profile.getByText("PRIVATE MARA MEMORY", { exact: true })).toBeVisible();
    await expect(profile.getByText("PRIVATE ELI MEMORY", { exact: true })).toHaveCount(0);
    if (width === 390) {
      const query = profile.getByRole("searchbox", { name: "Search memories" });
      await query.fill("PRIVATE");
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(query).toHaveValue("PRIVATE");
      await expect(tabs.getByRole("button", { name: "Memories", exact: true })).toHaveAttribute("aria-pressed", "true");
      await page.setViewportSize({ width, height });
      await expect(query).toHaveValue("PRIVATE");
      await query.fill("");
    }
    await profile.getByRole("button", { name: "Inspect", exact: true }).last().click();
    await expect(profile.getByText("SOURCE EVIDENCE", { exact: false })).toBeVisible();
    await page.screenshot({ path: resolve(output, `inspect-${width}-${height}.png`) });
    if (exerciseActions) {
      await profile.getByRole("button", { name: "Correct", exact: true }).click();
      const correction = profile.getByRole("form", { name: "Correct memory" });
      await expect(correction.getByRole("textbox", { name: "Corrected memory" })).toHaveValue("PRIVATE MARA MEMORY");
      await expect(correction.getByRole("checkbox", { name: "Mara", exact: true })).toBeChecked();
      await expect(correction.getByRole("checkbox", { name: "Eli", exact: true })).toHaveCount(0);
      await correction.getByRole("checkbox", { name: "Mara", exact: true }).uncheck();
      await expect(correction.getByRole("button", { name: "Save correction" })).toBeDisabled();
      await correction.getByRole("checkbox", { name: "Mara", exact: true }).check();
      await correction.getByRole("textbox").fill("é".repeat(1201));
      await expect(correction.getByRole("alert")).toContainText("too long");
      await expect(correction.getByRole("button", { name: "Save correction" })).toBeDisabled();
      await correction.getByRole("textbox").fill("PRIVATE corrected wording");
      await correction.getByRole("button", { name: "Cancel", exact: true }).click();
      assert.equal(corrections.length, 0, "Cancel makes no write.");
      await profile.getByRole("button", { name: "Correct", exact: true }).click();
      await correction.getByRole("textbox").fill("PRIVATE corrected wording");
      await page.screenshot({ path: resolve(output, `correct-${width}-${height}.png`) });
      await correction.getByRole("button", { name: "Save correction" }).click();
      await expect(correction.getByRole("alert")).toContainText("Saved response unavailable");
      await expect(correction.getByRole("textbox")).toHaveValue("PRIVATE corrected wording");
      await correction.getByRole("button", { name: "Save correction" }).click();
      await expect(correction).toHaveCount(0);
      await expect(profile.getByText("Player correction", { exact: true })).toBeVisible();
      await profile.getByRole("button", { name: "Inspect", exact: true }).last().click();
      await expect(profile.getByText("SOURCE EVIDENCE", { exact: false })).toBeVisible();
      staleCorrection = true;
      await profile.getByRole("button", { name: "Correct", exact: true }).click();
      await correction.getByRole("textbox").fill("Uncommitted correction");
      await correction.getByRole("button", { name: "Save correction" }).click();
      await expect(correction.getByRole("alert")).toContainText("Memories changed");
      await expect(correction.getByRole("textbox")).toHaveValue("Uncommitted correction");
      await correction.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(profile.getByText("PRIVATE corrected wording", { exact: true })).toBeVisible();
      staleCorrection = false;
      holdCorrection = true;
      await profile.getByRole("button", { name: "Correct", exact: true }).click();
      await correction.getByRole("textbox").fill("Deferred correction");
      await correction.getByRole("button", { name: "Save correction" }).click();
      await expect.poll(() => !!releaseCorrection).toBe(true);
      await expect(correction.getByRole("textbox")).toBeDisabled();
      await chooseSection("Overview");
      await chooseSection("Memories");
      await expect(profile.getByText("PRIVATE corrected wording", { exact: true })).toBeVisible();
      await expect(correction.getByRole("textbox")).toHaveValue("Deferred correction");
      await expect(correction.getByRole("textbox")).toBeDisabled();
      await clickCharacterTool(page, "Leave Inspect");
      await clickCharacterTool(page, "Inspect");
      await profile.getByRole("combobox", { name: "Memory knower" }).selectOption("eli");
      await expect(profile.getByText("PRIVATE ELI MEMORY", { exact: true })).toBeVisible();
      const readsBeforeRelease = reads.filter((path) => path.endsWith("/memories/inspect")).length;
      const finishedCorrection = page.waitForResponse((response) => response.url().endsWith("/memories/m1/correct"));
      releaseCorrection();
      await (await finishedCorrection).finished();
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(
        reads.filter((path) => path.endsWith("/memories/inspect")).length,
        readsBeforeRelease,
        "An unmounted editor cannot refresh or abort the new view.",
      );
      await expect(profile.getByText("PRIVATE ELI MEMORY", { exact: true })).toBeVisible();
      await profile.getByRole("combobox", { name: "Memory knower" }).selectOption("mara");
      await expect(profile.getByText("PRIVATE corrected wording", { exact: true })).toBeVisible();
      await profile.getByRole("button", { name: "Forget", exact: true }).click();
      await expect(profile.getByRole("button", { name: "Forget", exact: true })).toBeDisabled();
      await expect(profile.getByText("Forgotten", { exact: true }).first()).toBeVisible();
      await chooseSection("Overview");
      await expect(profile.getByText("Home · The Mill", { exact: true })).toBeVisible();
      await chooseSection("Memories");
      failMemories = true;
      await profile.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(profile.getByRole("alert")).toContainText("Memory service unavailable");
      failMemories = false;
      await profile.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(profile.getByRole("alert")).toHaveCount(0);
    }
    await page
      .getByRole("navigation", { name: "Village navigation", exact: true })
      .getByRole("button", { name: "People", exact: true })
      .click();
    await expect(directory.getByRole("searchbox", { name: "Search villagers" })).toHaveCount(0);
    await expect(directory.getByRole("button", { name: "Open Mara profile" })).toBeFocused();
    await expect(page.locator(`.${P}-desk-workspace`)).toHaveAttribute("data-phase", "open");
    await directory.getByRole("button", { name: `Open ${secondName} profile` }).click();
    await expect(page.getByText("No home or workplace assigned.", { exact: true })).toBeVisible();
    await expect(
      page
        .getByRole("group", { name: "Profile actions", exact: true, includeHidden: true })
        .getByRole("button", { name: "Inspect", exact: true, includeHidden: true }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByText(/PRIVATE/)).toHaveCount(0);
    await expect(page.getByText("No character summary recorded.", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/Card missing · saved character remains available/)).toBeVisible();
    const otherSignature = page.getByRole("img", { name: `${secondName}'s signature`, exact: true });
    await expect(otherSignature).toBeVisible();
    await expect(otherSignature.locator('[data-hand="neat"]')).toHaveText(secondName);
    await expect(page.getByRole("button", { name: "Generate signature", exact: true })).toHaveCount(0);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      false,
      "Long-name profile fits viewport",
    );
    if (width <= 390) await page.screenshot({ path: resolve(output, `long-name-${width}.png`) });
    await page
      .getByRole("navigation", { name: "Village navigation", exact: true })
      .getByRole("button", { name: "People", exact: true })
      .click();
    await directory.getByRole("button", { name: "Open Mara profile" }).click();
    await expect(profile.getByRole("img", { name: "Mara's signature", exact: true }).locator("img")).toHaveAttribute(
      "src",
      signatureUrl,
    );
    await openCharacterTools(page);

    await profile.getByRole("button", { name: "Edit description", exact: true }).click();
    const description = profile.getByRole("textbox", { name: "Description", exact: true });
    const initialDescription = village.villagers[0].summary;
    await description.fill("A reserved explorer with an interest in old machinery.");
    await profile.getByRole("button", { name: "Appearance", exact: true }).click();
    const spriteDiscard = page.getByRole("dialog", { name: "Confirm", exact: true });
    await expect(spriteDiscard).toContainText("Discard unsaved description?");
    await spriteDiscard.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(description).toHaveValue("A reserved explorer with an interest in old machinery.");

    if (width > 700) {
      await directory.getByRole("button", { name: `Open ${secondName} profile`, exact: true }).click();
      const discard = page.getByRole("dialog", { name: "Confirm", exact: true });
      await expect(discard).toContainText("Discard unsaved description?");
      await discard.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(description).toHaveValue("A reserved explorer with an interest in old machinery.");
    }

    await chooseSection("Agenda");
    await openCharacterTools(page);
    await expect(description).toHaveValue("A reserved explorer with an interest in old machinery.");
    await chooseSection("Overview");
    await openCharacterTools(page);
    await profile.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(village.villagers[0].summary, initialDescription);
    await profile.getByRole("button", { name: "Edit description", exact: true }).click();
    await description.fill("A patient explorer who studies <b>old machinery</b>.");
    failDescription = true;
    await profile.getByRole("button", { name: "Save", exact: true }).click();
    await expect(profile.getByRole("alert")).toContainText("Description changed");
    await expect(description).toHaveValue("A patient explorer who studies <b>old machinery</b>.");
    failDescription = false;
    await profile.getByRole("button", { name: "Save", exact: true }).click();
    await expect(profile.locator("." + P + "-dossier-biography")).toHaveText(
      "A patient explorer who studies <b>old machinery</b>.",
    );
    await expect(profile.locator("." + P + "-dossier-biography b")).toHaveCount(0);
    await profile.getByRole("button", { name: "Edit description", exact: true }).click();
    await page.screenshot({ path: resolve(output, "description-editor-" + width + "-" + height + ".png") });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      false,
      "Description editor fits viewport",
    );
    await description.fill("");
    await profile.getByRole("button", { name: "Save", exact: true }).click();
    await expect(profile.locator("." + P + "-dossier-biography p")).toHaveCount(0);
    await profile.getByRole("button", { name: "Compare card", exact: true }).click();
    await expect(profile.getByRole("button", { name: "Apply refresh", exact: true })).toBeVisible();
    await profile.getByRole("button", { name: "Apply refresh", exact: true }).click();
    await expect(profile.getByRole("button", { name: "Move out", exact: true })).toHaveCount(0);
    await page
      .getByRole("navigation", { name: "Village navigation", exact: true })
      .getByRole("button", { name: "People", exact: true })
      .click();
    await expect(directory.getByRole("button", { name: "Open Mara profile" })).toBeVisible();
    await closePeople();
    await expect(page.locator(`[data-desk]`)).not.toHaveAttribute("data-desk", "people");
    await expect(page.locator(`[data-desk]`)).toHaveAttribute("data-phase", "open");
    await page.getByRole("button", { name: "People", exact: true }).click();
    await expect(page.locator(`.${P}-desk-workspace`)).toHaveAttribute("data-phase", "open");
    await page.emulateMedia({ reducedMotion: "reduce" });

    await directory.getByRole("button", { name: `Open ${secondName} profile` }).click();
    await chooseSection("Wishes");
    await expect(page.locator(`.${P}-dossier-turn`)).toHaveCount(0);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      false,
      "Directory fits viewport",
    );
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Dossier ${width}×${height}: privacy, filtering, navigation, actions and layout passed`);
  }
  assert(executedViewports > 0, "No Dossier viewport matched the selected dimensions");
});
