import { base64ToBytes } from "../../utils/base64ToBytes.ts";

export const CLOUDFLARE_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";

export type GeneratedImage = {
  bytes: Uint8Array<ArrayBuffer>;
  contentType: string;
  extension: string;
};

function identifyImage(bytes: Uint8Array<ArrayBuffer>): GeneratedImage {
  const startsWith = (signature: number[], offset = 0) =>
    signature.every((value, index) => bytes[offset + index] === value);
  if (startsWith([137, 80, 78, 71, 13, 10, 26, 10])) {
    return { bytes, contentType: "image/png", extension: "png" };
  }
  if (startsWith([255, 216, 255])) {
    return { bytes, contentType: "image/jpeg", extension: "jpg" };
  }
  if (startsWith([82, 73, 70, 70]) && startsWith([87, 69, 66, 80], 8)) {
    return { bytes, contentType: "image/webp", extension: "webp" };
  }
  if (
    startsWith([71, 73, 70, 56, 55, 97]) || startsWith([71, 73, 70, 56, 57, 97])
  ) {
    return { bytes, contentType: "image/gif", extension: "gif" };
  }
  throw new ImageProviderError(
    "A Cloudflare devolveu um formato de imagem não reconhecido. Formatos aceites: PNG, JPEG, WebP e GIF.",
  );
}

export class ImageProviderError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

export async function enhanceImage(
  image: Blob,
  accountId: string,
  apiToken: string,
  fetcher: typeof fetch = fetch,
): Promise<GeneratedImage> {
  const form = new FormData();
  form.append(
    "prompt",
    "Enhance the food photograph in image 0. Preserve the same ingredients, quantities, shapes, arrangement, plate and camera angle. Improve lighting, natural colors and clarity for a realistic professional food photograph. Do not add, replace or remove food or objects.",
  );
  form.append("width", "1024");
  form.append("height", "1024");
  form.append("input_image_0", image, "reference.png");

  let response: Response;
  try {
    response = await fetcher(
      `https://api.cloudflare.com/client/v4/accounts/${
        encodeURIComponent(accountId)
      }/ai/run/${CLOUDFLARE_MODEL}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}` },
        body: form,
        signal: AbortSignal.timeout(90_000),
      },
    );
  } catch {
    throw new ImageProviderError(
      "Não foi possível contactar a Cloudflare ou o pedido excedeu o tempo limite. Tente novamente.",
    );
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success === false) {
    // Log only error codes, never credentials, image payloads or provider messages.
    console.error(
      "Cloudflare Workers AI",
      response.status,
      payload?.errors?.map((error: { code?: number }) => error.code),
    );
    if (response.status === 401 || response.status === 403) {
      throw new ImageProviderError(
        "A Cloudflare recusou o acesso. Verifique o Account ID e as permissões do API Token nos secrets do Supabase.",
      );
    }
    if (response.status === 429) {
      throw new ImageProviderError(
        "O limite de utilização da Cloudflare foi atingido. Aguarde e tente novamente; se a quota diária terminou, aguarde a renovação.",
        429,
      );
    }
    throw new ImageProviderError(
      `Não foi possível gerar a imagem na Cloudflare (HTTP ${response.status}). Consulte os logs da função.`,
    );
  }

  const encoded = payload?.result?.image;
  if (typeof encoded !== "string" || !encoded) {
    throw new ImageProviderError(
      "A Cloudflare respondeu sem uma imagem válida.",
    );
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    // Infer the actual format from the bytes, rather than trusting a data URL's MIME type.
    bytes = base64ToBytes(
      encoded.trim().replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "").replace(
        /\s/g,
        "",
      ),
    );
  } catch {
    throw new ImageProviderError(
      "A Cloudflare devolveu uma imagem com codificação inválida.",
    );
  }
  return identifyImage(bytes);
}
