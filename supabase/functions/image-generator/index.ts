import { corsHeaders } from "./corsHeaders.ts";
import { createClient } from "@supabase/supabase-js";
import { base64ToBytes } from "../../utils/base64ToBytes.ts";
import {
  createPartFromUri,
  createUserContent,
  GoogleGenAI,
} from "@google/genai";

import { enhanceImage, ImageProviderError } from "./cloudflare.ts";
import { assertFoodPhoto } from "./foodValidation.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: "Sessão ausente. Inicie sessão novamente." }),
        {
          status: 401,
          headers: { "Content-Type": "application/json", ...corsHeaders },
        },
      );
    }
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? Deno.env.get("PROJECT_URL") ?? "",
      Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("ANON_KEY") ?? "",
      {
        global: {
          headers: { Authorization: authHeader },
        },
      },
    );

    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      return new Response(
        JSON.stringify({
          error: "Sessão inválida ou expirada. Inicie sessão novamente.",
        }),
        {
          status: 401,
          headers: { "Content-Type": "application/json", ...corsHeaders },
        },
      );
    }
    const { error: profileError } = await supabase.from("users").upsert(
      { id: user.id, email: user.email },
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (profileError) {
      console.error("Erro ao criar perfil:", profileError);
      throw new Error("Não foi possível preparar o perfil do utilizador.");
    }

    const { file, referenceFile } = await req.json();
    if (typeof file !== "string" || typeof referenceFile !== "string") {
      console.warn("Image request rejected", {
        code: "MISSING_IMAGE_INPUT",
        hasFile: typeof file === "string",
        hasReferenceFile: typeof referenceFile === "string",
      });
      return new Response(
        JSON.stringify({
          code: "MISSING_IMAGE_INPUT",
          error:
            "Envie a fotografia e a referência preparada. Atualize a página e tente novamente.",
        }),
        {
          status: 400,
          headers: { "Content-Type": "application/json", ...corsHeaders },
        },
      );
    }

    const accountId = Deno.env.get("CLOUDFLARE_ACCOUNT_ID")?.trim();
    const apiToken = Deno.env.get("CLOUDFLARE_API_TOKEN")?.trim();
    if (!accountId || !apiToken) {
      throw new Error(
        "Configure CLOUDFLARE_ACCOUNT_ID e CLOUDFLARE_API_TOKEN nos secrets do Supabase.",
      );
    }
    if (!/^[a-f0-9]{32}$/i.test(accountId)) {
      throw new Error(
        "CLOUDFLARE_ACCOUNT_ID inválido: utilize o Account ID de 32 caracteres da sua conta.",
      );
    }
    if (
      !referenceFile.startsWith("data:image/png;base64,") ||
      referenceFile.length > 2_000_000
    ) {
      throw new ImageProviderError(
        "Referência inválida. Atualize a página e volte a enviar a fotografia.",
        400,
      );
    }
    let referenceBytes: Uint8Array<ArrayBuffer>;
    try {
      referenceBytes = base64ToBytes(referenceFile.split(",")[1]);
    } catch {
      throw new ImageProviderError("A referência contém dados inválidos.", 400);
    }
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    if (
      referenceBytes.length < 24 ||
      !signature.every((value, index) => referenceBytes[index] === value)
    ) {
      throw new ImageProviderError(
        "A referência deve ser uma imagem PNG.",
        400,
      );
    }
    const dimensions = new DataView(referenceBytes.buffer);
    const width = dimensions.getUint32(16);
    const height = dimensions.getUint32(20);
    if (!width || !height || width >= 512 || height >= 512) {
      throw new ImageProviderError(
        "A referência deve ter menos de 512 × 512 pixels. Atualize a página e tente novamente.",
        400,
      );
    }

    const base64Data = file.includes(",") ? file.split(",")[1] : file;
    const cleanBase64 = base64Data.trim().replace(/\s/g, "");
    if (!cleanBase64 || cleanBase64.length < 100) {
      console.error("Base64 data failed pre-check.");
      throw new Error("Invalid base64 image data");
    }

    const fileBytes = base64ToBytes(cleanBase64);
    // Validate the actual original, not a separately supplied reference, before
    // uploading anything or invoking the image generation model.
    await assertFoodPhoto(fileBytes, accountId, apiToken);
    const mimeMatch = file.match(/data:(.*?);base64,/);
    const fileExtension = mimeMatch ? mimeMatch[1].split("/")[1] : "png";
    const mimeType = mimeMatch ? mimeMatch[1] : "image/png";
    const originalPath =
      `${user.id}/image-generator/${Date.now()}.${fileExtension}`;
    const blob = new Blob([fileBytes], { type: mimeType });

    const { error: originalUploadError } = await supabase.storage.from("images")
      .upload(originalPath, fileBytes, {
        contentType: mimeType,
        upsert: true,
      });

    if (originalUploadError) {
      throw new Error("Não foi possível guardar a fotografia original.");
    }

    const { data: originalUrlData } = supabase.storage.from("images")
      .getPublicUrl(originalPath);

    const originalUrl = originalUrlData.publicUrl;

    const apiKey = Deno.env.get("GEMINI_API_KEY");

    let imageDescription = "Fotografia de comida melhorada";
    if (apiKey) {
      try {
        const ai = new GoogleGenAI({ apiKey });
        const image = await ai.files.upload({
          file: blob,
        });
        if (!image.uri || !image.mimeType) {
          throw new Error(
            "Failed to upload image to Google AI: missing uri or mimeType",
          );
        }
        const response = await ai.models.generateContent({
          model: "gemini-2.5-flash",
          contents: [
            createUserContent([
              "Create only one short title description about this food photograph in portuguese",
              createPartFromUri(image.uri, image.mimeType),
            ]),
          ],
        });
        imageDescription = response.text?.trim() || imageDescription;
      } catch {
        console.warn(
          "Não foi possível criar o título com Gemini; foi utilizado o título padrão.",
        );
      }
    }

    const generatedImage = await enhanceImage(
      new Blob([referenceBytes], { type: "image/png" }),
      accountId,
      apiToken,
    );
    const filePath =
      `${user.id}/generated/${Date.now()}.${generatedImage.extension}`;

    const { error: uploadError } = await supabase.storage
      .from("images")
      .upload(filePath, generatedImage.bytes, {
        contentType: generatedImage.contentType,
        upsert: true,
      });

    if (uploadError) {
      console.error("Erro ao enviar imagem:", uploadError);
      throw new Error("Não foi possível guardar a imagem gerada.");
    }

    const { data: fileUrlData } = supabase.storage
      .from("images")
      .getPublicUrl(filePath);

    const generatedUrl = fileUrlData.publicUrl;

    const { data: inserted, error: dbError } = await supabase
      .from("images")
      .insert([
        {
          user_id: user.id,
          image_url: originalUrl,
          variation_url: generatedUrl,
          description: imageDescription,
        },
      ])
      .select()
      .single();

    if (dbError) {
      console.error("Erro ao salvar no banco:", dbError);
      return new Response(
        JSON.stringify({ error: dbError.message }),
        {
          status: 500,
          headers: { "Content-Type": "application/json", ...corsHeaders },
        },
      );
    }

    return new Response(
      JSON.stringify(inserted),
      {
        status: 200,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      },
    );
  } catch (e) {
    console.error("error", e);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : String(e) }),
      {
        status: e instanceof ImageProviderError ? e.status : 500,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      },
    );
  }
});
