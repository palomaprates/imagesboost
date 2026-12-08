import {
  CLOUDFLARE_MODEL,
  enhanceImage,
  ImageProviderError,
} from "./cloudflare.ts";

function assert(
  condition: unknown,
  message = "Assertion failed",
): asserts condition {
  if (!condition) throw new Error(message);
}

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);

Deno.test("sends binary reference with correct multipart field and decodes the result", async () => {
  const image = new Blob([png], { type: "image/png" });
  const mockFetch: typeof fetch = async (input, init) => {
    assert(String(input).endsWith(`/ai/run/${CLOUDFLARE_MODEL}`));
    assert(
      new Headers(init?.headers).get("Authorization") === "Bearer test-token",
    );
    const request = new Request(input, init);
    assert(
      request.headers.get("content-type")?.includes(
        "multipart/form-data; boundary=",
      ),
    );
    const form = await request.formData();
    assert(form.get("input_image_0") instanceof File);
    const reference = form.get("input_image_0") as File;
    assert(reference.type === "image/png" && reference.size === png.length);
    assert(form.get("width") === "1024" && form.get("height") === "1024");
    assert(typeof form.get("prompt") === "string");
    return Response.json({
      success: true,
      result: { image: btoa(String.fromCharCode(...png)) },
    });
  };
  const result = await enhanceImage(
    image,
    "test-account",
    "test-token",
    mockFetch,
  );
  assert(
    result.bytes.length === png.length &&
      result.bytes.every((value, index) => value === png[index]),
  );
  assert(result.contentType === "image/png" && result.extension === "png");
});

const formats = [
  { bytes: png, contentType: "image/png", extension: "png" },
  {
    bytes: new Uint8Array([255, 216, 255, 224, 0, 0]),
    contentType: "image/jpeg",
    extension: "jpg",
  },
  {
    bytes: new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]),
    contentType: "image/webp",
    extension: "webp",
  },
  {
    bytes: new Uint8Array([71, 73, 70, 56, 57, 97]),
    contentType: "image/gif",
    extension: "gif",
  },
];
for (const format of formats) {
  for (const dataUrl of [false, true]) {
    Deno.test(`recognizes ${format.extension} from ${dataUrl ? "data URL" : "raw base64"}`, async () => {
      const base64 = btoa(String.fromCharCode(...format.bytes));
      const encoded = dataUrl
        ? `data:${format.contentType};base64,${base64}`
        : base64;
      const result = await enhanceImage(
        new Blob([png]),
        "test-account",
        "test-token",
        () =>
          Promise.resolve(
            Response.json({ success: true, result: { image: encoded } }),
          ),
      );
      assert(result.contentType === format.contentType);
      assert(result.extension === format.extension);
      assert(result.bytes.length === format.bytes.length);
    });
  }
}

Deno.test("uses actual image bytes when the data URL declares a different MIME type", async () => {
  const encoded = `data:image/png;base64,${
    btoa(String.fromCharCode(255, 216, 255, 224))
  }`;
  const result = await enhanceImage(
    new Blob([png]),
    "test-account",
    "test-token",
    () =>
      Promise.resolve(
        Response.json({ success: true, result: { image: encoded } }),
      ),
  );
  assert(result.contentType === "image/jpeg" && result.extension === "jpg");
});

for (const status of [401, 403, 429, 500]) {
  Deno.test(`HTTP ${status} produces a useful error without exposing provider text`, async () => {
    const mockFetch: typeof fetch = () =>
      Promise.resolve(
        Response.json({
          success: false,
          errors: [{ code: 123, message: "private-provider-text" }],
        }, { status }),
      );
    try {
      await enhanceImage(
        new Blob([png]),
        "test-account",
        "test-token",
        mockFetch,
      );
      throw new Error("Expected failure");
    } catch (error) {
      assert(error instanceof ImageProviderError);
      assert(error.status === (status === 429 ? 429 : 502));
      assert(!error.message.includes("private-provider-text"));
    }
  });
}

for (
  const payload of [
    { success: true },
    { success: true, result: { image: "invalid!" } },
    { success: true, result: { image: btoa("not an image") } },
    { success: false },
  ]
) {
  Deno.test(`rejects invalid response ${JSON.stringify(payload)}`, async () => {
    try {
      await enhanceImage(
        new Blob([png]),
        "test-account",
        "test-token",
        () => Promise.resolve(Response.json(payload)),
      );
      throw new Error("Expected failure");
    } catch (error) {
      assert(error instanceof ImageProviderError);
    }
  });
}

Deno.test("network failure becomes a readable error", async () => {
  try {
    await enhanceImage(
      new Blob([png]),
      "test-account",
      "test-token",
      () => Promise.reject(new TypeError("network")),
    );
    throw new Error("Expected failure");
  } catch (error) {
    assert(error instanceof ImageProviderError);
    assert(error.message.includes("tempo limite"));
  }
});
