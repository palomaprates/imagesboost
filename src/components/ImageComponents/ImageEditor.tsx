import { useEffect, useState } from "react";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "../../services/supabaseClient";
import { useQueryClient } from "@tanstack/react-query";
import { HISTORY_KEY } from "../utils/fetchHistory";
import toBase64 from "../utils/toBase64";
import prepareReferenceImage from "../utils/prepareReferenceImage";
import { LuImagePlus } from "react-icons/lu";
import FileDetails from "../HistorySidebar/FileDetails";
import { useNavigate } from "@tanstack/react-router";
import LoadingPage from "../Loading";

export type Generation = {
  id: string;
  image_url: string;
  variation_url: string;
  description: string;
  user_id: string;
  created_at: string;
};

export default function ImageEditor() {
  const [loading, setLoading] = useState(false);
  const [image, setImage] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  const handleFile = (file: File) => {
    if (loading) return;
    setUploadError(null);
    if (!file.type || !file.type.startsWith("image/")) {
      setUploadError("Selecione um ficheiro de imagem com uma foto de comida.");
      return;
    }
    setImage(file);
    setPreview(URL.createObjectURL(file));
  };

  const handleRemove = () => {
    setUploadError(null);
    setImage(null);
    setPreview(null);
  };

  const handleUpload = async function uploadImage() {
    if (loading) return;
    if (!image) {
      setUploadError("Selecione uma foto de comida.");
      return;
    }
    setLoading(true);
    setUploadError(null);
    try {
      const { data: userData, error: userError } =
        await supabase.auth.getUser();
      if (userError || !userData.user) {
        throw new Error("Sessão inválida ou expirada. Inicie sessão novamente.");
      }
      const { data: sessionData, error: sessionError } =
        await supabase.auth.getSession();
      if (sessionError || !sessionData.session?.access_token) {
        throw new Error("Sessão ausente. Inicie sessão novamente.");
      }

      const imageb64 = await toBase64(image);
      const referenceFile = await prepareReferenceImage(image);

      const { data, error } = await supabase.functions.invoke<Generation>(
        "image-generator",
        {
          headers: {
            Authorization: `Bearer ${sessionData.session.access_token}`,
          },
          body: {
            file: imageb64,
            referenceFile,
          },
        }
      );
      if (error) {
        if (error instanceof FunctionsHttpError) {
          const responseText = await error.context.text();
          let message = responseText;
          try {
            const body = JSON.parse(responseText);
            message = typeof body.error === "string" ? body.error : body.message;
          } catch {
            // A função também pode responder com texto simples.
          }
          throw new Error(message || `Erro ao gerar imagem (${error.context.status}).`);
        }
        throw error;
      }
      if (!data?.id) throw new Error("Missing ID from generated image");
      await queryClient.refetchQueries({ queryKey: [HISTORY_KEY] });
      navigate({ to: "/app/history/$id", params: { id: data.id } });
    } catch (e) {
      console.error("Erro ao gerar imagem:", e);
      setUploadError(e instanceof Error ? e.message : "Não foi possível gerar a imagem.");
    } finally {
      setLoading(false);
    }
  };

  if (loading) return <LoadingPage />;

  return (
    <div className="w-full flex gap-4 flex-col justify-center items-center">
      <div
        className={`flex w-full h-70 flex-col items-center justify-center border-2 border-dashed rounded-xl p-10 transition 
        ${dragActive ? "border-blue-500 bg-blue-50" : "border-orange-600 "}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          setDragActive(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          if (e.dataTransfer.files && e.dataTransfer.files[0]) {
            handleFile(e.dataTransfer.files[0]);
          }
        }}
      >
        <input
          id="fileInput"
          className="hidden"
          type="file"
          accept="image/*"
          onChange={(e) => {
            if (e.target.files && e.target.files[0]) {
              handleFile(e.target.files[0]);
              e.target.value = "";
            }
          }}
        />
        <label
          htmlFor="fileInput"
          className="flex gap-2 items-center mt-8 px-6 py-3 bg-orange-600 hover:bg-orange-600  text-white font-montserrat rounded-xl shadow-lg transition cursor-pointer"
        >
          <LuImagePlus />
          <span className="flex justify-center text-sm md:text-md hover:md:text-lg hover:text-md">
            Selecione uma foto de comida
          </span>
        </label>
        <p className="text-orange-600 mt-4 font-montserrat select-none text-sm md:text-md">
          Ou arraste aqui
        </p>
      </div>
      {preview && (
        <FileDetails
          preview={preview}
          fileName={image?.name ?? ""}
          fileSize={image?.size ?? 0}
          onRemove={handleRemove}
        />
      )}
      {uploadError && (
        <p role="alert" className="w-full rounded-xl border border-orange-300 bg-orange-50 px-4 py-3 text-sm text-orange-800 font-montserrat">
          {uploadError}
        </p>
      )}
      <button
        onClick={handleUpload}
        className="mb-8 w-full bg-orange-600 hover:bg-orange-700 hover:text-lg text-white
                     font-montserrat rounded-xl px-4 sm:px-6 py-3 shadow-md transition duration-300 cursor-pointer text-md"
        disabled={loading || !image}
      >
        {loading ? "Carregando..." : "Enviar"}
      </button>
    </div>
  );
}
