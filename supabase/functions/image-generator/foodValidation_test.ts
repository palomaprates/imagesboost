import { ImageProviderError } from "./cloudflare.ts";
import {
  assertFoodPhoto,
  FOOD_REQUIRED_MESSAGE,
  FOOD_VISION_MODEL,
} from "./foodValidation.ts";

function assert(condition: unknown): asserts condition {
  if (!condition) throw new Error("Assertion failed");
}

const image = new Uint8Array([137, 80, 78, 71]);

Deno.test("accepts food and sends original image bytes with server credentials", async () => {
  await assertFoodPhoto(image, "test-account", "test-token", (input, init) => {
    assert(String(input).endsWith(`/ai/run/${FOOD_VISION_MODEL}`));
    assert(
      new Headers(init?.headers).get("Authorization") === "Bearer test-token",
    );
    const body = JSON.parse(String(init?.body));
    assert(JSON.stringify(body.image) === JSON.stringify(Array.from(image)));
    assert(body.temperature === 0 && body.stream !== true);
    return Promise.resolve(
      Response.json({ success: true, result: { response: " FOOD\n" } }),
    );
  });
});

async function expectFailure(
  fetcher: typeof fetch,
  status: number,
  message?: string,
) {
  try {
    await assertFoodPhoto(image, "test-account", "test-token", fetcher);
    throw new Error("Expected validation to block generation");
  } catch (error) {
    assert(error instanceof ImageProviderError);
    assert(error.status === status);
    if (message) assert(error.message === message);
    assert(!error.message.includes("private-provider-text"));
  }
}

Deno.test("rejects non-food with the requested warning and HTTP 422", async () => {
  await expectFailure(
    () =>
      Promise.resolve(
        Response.json({ success: true, result: { response: "NOT_FOOD" } }),
      ),
    422,
    FOOD_REQUIRED_MESSAGE,
  );
});

for (
  const response of ["FOOD.", "food", "**FOOD**", '"FOOD"', "`FOOD`", "FOOD!"]
) {
  Deno.test(`accepts an unambiguous food label with formatting: ${response}`, async () => {
    await assertFoodPhoto(
      image,
      "test-account",
      "test-token",
      () =>
        Promise.resolve(Response.json({ success: true, result: { response } })),
    );
  });
}

for (
  const response of ["NOT_FOOD.", "not_food", "**NOT_FOOD**", '"NOT_FOOD"']
) {
  Deno.test(`rejects a formatted non-food label: ${response}`, async () => {
    await expectFailure(
      () =>
        Promise.resolve(Response.json({ success: true, result: { response } })),
      422,
      FOOD_REQUIRED_MESSAGE,
    );
  });
}

for (
  const result of [
    {},
    { response: "" },
    { response: "Maybe FOOD" },
    {
      response: "NOT_FOOD or FOOD",
    },
    { response: "NOT_FOOD. FOOD" },
    { response: "This is FOOD." },
    { response: null },
  ]
) {
  Deno.test(`blocks ambiguous or missing verdict: ${JSON.stringify(result)}`, async () => {
    await expectFailure(
      () => Promise.resolve(Response.json({ success: true, result })),
      503,
    );
  });
}

for (const status of [401, 403, 429, 500]) {
  Deno.test(`blocks on provider HTTP ${status}`, async () => {
    await expectFailure(() =>
      Promise.resolve(Response.json({
        success: false,
        errors: [{ message: "private-provider-text" }],
      }, { status })), status === 429 ? 429 : 503);
  });
}

Deno.test("blocks provider failure even if its payload contains FOOD", async () => {
  await expectFailure(
    () =>
      Promise.resolve(
        Response.json({ success: false, result: { response: "FOOD" } }),
      ),
    503,
  );
});

Deno.test("blocks invalid JSON", async () => {
  await expectFailure(() => Promise.resolve(new Response("invalid JSON")), 503);
});

Deno.test("blocks network failure or timeout", async () => {
  await expectFailure(
    () => Promise.reject(new TypeError("private-provider-text")),
    503,
  );
});
