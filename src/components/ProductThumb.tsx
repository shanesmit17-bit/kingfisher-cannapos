import { useState } from "react";
import CategoryIcon from "./CategoryIcon";
import { productPhotoUrl } from "../lib/productPhotos";

// Product photo if there is one, otherwise the category icon. Same size as the icon tile it replaces.
export default function ProductThumb({ path, icon, size = "", iconSize }: { path?: string | null; icon: string; size?: "" | "sm" | "xl" | "lg"; iconSize?: number }) {
  const [broken, setBroken] = useState(false);
  const url = productPhotoUrl(path);
  if (url && !broken) {
    return <span className={`cat-ico photo ${size}`}><img src={url} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} /></span>;
  }
  return <span className={`cat-ico ${size}`}><CategoryIcon icon={icon} size={iconSize ?? (size === "sm" ? 18 : size === "xl" || size === "lg" ? 32 : undefined)} /></span>;
}
