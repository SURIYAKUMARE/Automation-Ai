import { createAdminClient } from "@/lib/supabase/admin";
import { signMedia } from "@/lib/publishing/media";
import { OpenWaError, type OpenWaMediaAttachment } from "@/lib/whatsapp/openwa";

/**
 * Resolves user-owned workspace media assets (photos and videos) and generates
 * time-limited signed storage URLs for OpenWA to download and deliver.
 */
export async function resolveOwnedOpenWaMedia(
  userId: string,
  assetIds: string[],
  expiresInSeconds = 3600
): Promise<OpenWaMediaAttachment[]> {
  if (!assetIds.length) return [];
  const db = createAdminClient();

  return Promise.all(
    assetIds.map(async (id) => {
      const { data, error } = await db
        .from("media_assets")
        .select("file_path,file_name,mime_type")
        .eq("user_id", userId)
        .eq("id", id)
        .maybeSingle();

      if (error || !data || !/^(image|video)\//.test(data.mime_type ?? "")) {
        throw new OpenWaError("An attachment is unavailable.", 404);
      }

      const url = await signMedia(data.file_path, userId, expiresInSeconds);
      const mediaType = data.mime_type.startsWith("video/") ? ("video" as const) : ("image" as const);
      return {
        url,
        mediaType,
        mimeType: data.mime_type,
        filename: data.file_name || undefined,
      };
    })
  );
}
