import { supabase } from "./supabase";
import { compressPhoto } from "./members";

const BUCKET = "product-images";

// A product's own photo, or ("market:<path>") the supplier's photo from the market until the shop uploads its own.
export function productPhotoUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (path.startsWith("market:")) return supabase.storage.from("market-photos").getPublicUrl(path.slice(7)).data.publicUrl;
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

// Shrinks the photo on the device first (max 1024 px JPEG, usually under 150 KB), so phones don't run out of memory.
export async function shrinkProductPhoto(file: Blob): Promise<Blob> {
  return compressPhoto(file, 1024);
}

// Uploads a new photo for a product and points the product at it. The old photo file is removed afterwards.
export async function saveProductPhoto(orgId: string, productId: string, photo: Blob | null, oldPath: string | null): Promise<string | null> {
  let path: string | null = null;
  if (photo) {
    path = `${orgId}/${productId}-${Date.now()}.jpg`;
    const { error } = await supabase.storage.from(BUCKET).upload(path, photo, { contentType: "image/jpeg", cacheControl: "31536000", upsert: false });
    if (error) throw error;
  }
  const { error } = await supabase.rpc("set_product_image", { p_product_id: productId, p_path: path });
  if (error) {
    if (path) await supabase.storage.from(BUCKET).remove([path]);
    throw error;
  }
  if (oldPath && oldPath !== path) await supabase.storage.from(BUCKET).remove([oldPath]);
  return path;
}
