import assert from "node:assert/strict";
import { request, requestHost } from "../packages/villages/src/client/shared/api.js";
import {
  formatSupportReport,
  requestNotice,
  type SupportNotice,
} from "../packages/villages/src/client/shared/support-report.js";

const artworkNotice: SupportNotice = {
  action: "foundingArt",
  message: "PRIVATE_PLAYER_TEXT  https://private.test?token=PRIVATE_TOKEN",
  outcome: "draftKept",
};
const known = formatSupportReport({ ...artworkNotice, diagnostic: { code: "IMAGE_REFERENCES_UNSUPPORTED" } });
assert.match(known, /Outcome: Kept the Venue draft\. No artwork saved\./);
assert.match(known, /Stage: Check image connection/);
assert.match(known, /Cause: The image connection or its fallback can’t use these reference images\./);
assert.match(known, /Provider request: Did not start\./);
assert.doesNotMatch(known, /PRIVATE_|https:\/\//);

const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async () =>
    Response.json(
      {
        error: "PRIVATE_PROVIDER_MESSAGE\nError: api_key=PRIVATE_TOKEN",
        supportDiagnostic: {
          code: "IMAGE_ENGINE_REFUSAL",
          engineStatus: 502,
          cause: "PRIVATE_PROVIDER_BODY",
          stage: "/private/user-abc",
        },
      },
      { status: 502 },
    );
  await assert.rejects(request("/setup/venue-image/generate", { method: "POST" }), (cause: unknown) => {
    const report = formatSupportReport({
      ...requestNotice(cause, "foundingArt", artworkNotice.message),
      outcome: "draftKept",
    });
    assert.match(report, /Stage: Receive Engine image response/);
    assert.match(report, /Engine response: HTTP 502/);
    assert.match(report, /Cause: Unknown/);
    assert.match(report, /Provider request: Couldn’t confirm whether it started\./);
    assert.doesNotMatch(report, /PRIVATE_|user-abc|https:\/\//);
    return true;
  });
  globalThis.fetch = async () => {
    throw new Error("PRIVATE_ENDPOINT");
  };
  for (const api of [request, requestHost]) {
    await assert.rejects(api("/path/to/PRIVATE_ENTITY?token=PRIVATE_QUERY", { method: "POST" }), (cause: unknown) => {
      const report = formatSupportReport(requestNotice(cause, "projectDesign", artworkNotice.message));
      assert.match(report, /Action: Save Project design/);
      assert.match(report, /Code: NETWORK_ERROR/);
      assert.match(report, /Outcome: Couldn’t confirm the outcome\./);
      assert.doesNotMatch(report, /PRIVATE_|\/path\/to/);
      return true;
    });
  }
} finally {
  globalThis.fetch = originalFetch;
}

for (const diagnostic of [
  null,
  "PRIVATE_RAW_ERROR",
  { code: "__proto__", engineStatus: "PRIVATE_STATUS" },
  { code: "IMAGE_ENGINE_REFUSAL\nPRIVATE_CODE", engineStatus: 502 },
  { code: "IMAGE_ENGINE_REFUSAL", engineStatus: 123456789 },
  Object.create({ code: "IMAGE_REFERENCES_UNSUPPORTED" }),
]) {
  const report = formatSupportReport({ ...artworkNotice, diagnostic, attempts: 123456789, elapsedMs: 123456789 });
  assert.match(report, /Cause: Unknown/);
  assert.doesNotMatch(report, /PRIVATE_|Did not start|123456789/);
}
console.log("Support reports preserve confirmed outcomes and safe failure facts across transport and copy boundaries.");
