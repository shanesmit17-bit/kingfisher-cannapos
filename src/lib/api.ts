import { supabase } from "./supabase";

// Calls an edge function and turns its { error } reply into a readable Error.
export async function callFunction(name: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke(name, { body });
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

// Calls the staff-admin edge function with the signed-in user's token.
export const staffAdmin = (body: Record<string, unknown>) => callFunction("staff-admin", body);
