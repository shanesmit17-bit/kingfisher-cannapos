import { supabase } from "./supabase";

// Calls the staff-admin edge function with the signed-in user's token.
export async function staffAdmin(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke("staff-admin", { body });
  if (error) {
    let msg = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx) msg = ((await ctx.json()) as { error?: string }).error ?? msg;
    } catch { /* keep the generic message */ }
    throw new Error(msg);
  }
  return data as Record<string, unknown>;
}
