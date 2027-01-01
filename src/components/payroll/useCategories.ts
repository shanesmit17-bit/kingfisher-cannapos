import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
export function useCategories() {
  const [c, setC] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { void supabase.from("categories").select("id,name").is("archived_at", null).order("sort").then(({ data }) => setC((data ?? []) as { id: string; name: string }[])); }, []);
  return c;
}
