// Member ID evidence: ID photo, selfie and signature.
// The storage bucket is private and has no app-user policies: only this function (service key) reads or writes it.
// Every request is checked with the caller's own session through database functions, which also log ID views.
//   POST multipart { action: "upload", member_id, kind: id_photo|selfie|signature, file }
//   POST json      { action: "view", member_id } → 60-second signed links
import { createClient } from "npm:@supabase/supabase-js@2.87.0";
import { json, preflight, PUBLISHABLE_KEY, SECRET_KEY } from "../_shared/http.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(url, SECRET_KEY(), { auth: { persistSession: false, autoRefreshToken: false } });
const BUCKET = "member-ids";
const MAX_BYTES = 5 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ["id_photo", "selfie", "signature"];

async function ensureBucket() {
  const { data } = await admin.storage.getBucket(BUCKET);
  if (data) return;
  await admin.storage.createBucket(BUCKET, {
    public: false,
    fileSizeLimit: MAX_BYTES,
    allowedMimeTypes: ["image/jpeg", "image/png"],
  });
}

async function removeFiles(paths: string[], why: string, bucket = BUCKET) {
  if (paths.length === 0) return true;
  const { error } = await admin.storage.from(bucket).remove(paths);
  if (error) console.error(`member-files: could not delete (${why})`, paths, error.message);
  return !error;
}

// Privacy clean-up: deletes files the nightly retention job queued (5 years after a membership ended).
// Runs a small batch on each call, so it keeps up without its own schedule or secrets.
async function processRetentionQueue() {
  const { data } = await admin.from("retention_queue").select("path").order("queued_at").limit(25);
  for (const row of data ?? []) {
    if (await removeFiles([row.path], "retention")) await admin.rpc("admin_retention_done", { p_path: row.path });
  }
}

// Files a data reset left behind, in any bucket. Only the nightly sweep handles these.
async function processFileCleanup() {
  const { data } = await admin.from("file_cleanup").select("bucket,path").order("queued_at").limit(100);
  for (const row of data ?? []) {
    if (await removeFiles([row.path], "reset", row.bucket)) await admin.from("file_cleanup").delete().eq("bucket", row.bucket).eq("path", row.path);
  }
}

// Check the first bytes really are a JPEG or PNG, whatever the browser claimed.
function sniff(bytes: Uint8Array): "image/jpeg" | "image/png" | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  return null;
}

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);

  // Nightly privacy sweep from the GitHub schedule: a one-time token it sets just before calling.
  const sweepToken = Deno.env.get("RETENTION_SWEEP_TOKEN") ?? "";
  const given = req.headers.get("x-sweep-token") ?? "";
  if (given) {
    if (sweepToken.length < 32 || given !== sweepToken) return json(req, { error: "Not allowed" }, 403);
    let rounds = 0, left = 1;
    while (left > 0 && rounds < 40) {
      await processRetentionQueue();
      await processFileCleanup();
      const { count } = await admin.from("retention_queue").select("path", { count: "exact", head: true });
      const { count: files } = await admin.from("file_cleanup").select("path", { count: "exact", head: true });
      left = (count ?? 0) + (files ?? 0); rounds++;
    }
    return json(req, { ok: true, rounds, left });
  }

  const caller = createClient(url, PUBLISHABLE_KEY(), {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: me } = await caller.rpc("current_staff").single<{ id: string | null }>();
  const { data: sessionOk } = await caller.rpc("session_ok");
  if (!me?.id || !sessionOk) return json(req, { error: "Please sign in again" }, 401);

  const type = req.headers.get("content-type") ?? "";

  // ── Upload ──
  if (type.startsWith("multipart/form-data")) {
    // A suspended licence means view only: no new ID photos.
    const { data: licenceOk } = await caller.rpc("my_licence_ok");
    if (licenceOk !== true) return json(req, { error: "This business's CannaPOS licence is suspended. Please contact KingFisher." }, 403);
    const form = await req.formData().catch(() => null);
    const memberId = String(form?.get("member_id") ?? "");
    const kind = String(form?.get("kind") ?? "");
    const file = form?.get("file");
    if (!UUID.test(memberId) || !KINDS.includes(kind) || !(file instanceof File)) {
      return json(req, { error: "Bad upload" }, 400);
    }
    if (file.size === 0 || file.size > MAX_BYTES) return json(req, { error: "Photos must be under 5 MB" }, 400);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = sniff(bytes);
    const wanted = kind === "signature" ? "image/png" : "image/jpeg";
    if (mime !== wanted) return json(req, { error: "That file is not a usable photo" }, 400);

    const { data: path, error: targetErr } = await caller.rpc("member_file_target", { p_member_id: memberId, p_kind: kind });
    if (targetErr || typeof path !== "string") return json(req, { error: targetErr?.message ?? "Not allowed" }, 403);

    await ensureBucket();
    const up = await admin.storage.from(BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
    if (up.error) return json(req, { error: "Could not save the photo. Try again." }, 500);

    const { data: replaced, error: attachErr } = await admin.rpc("admin_attach_member_file", {
      p_actor_staff_id: me.id, p_member_id: memberId, p_kind: kind, p_path: path,
    });
    if (attachErr) {
      await removeFiles([path], "rollback");
      console.error("member-files: attach failed", attachErr.message);
      return json(req, { error: /pending/i.test(attachErr.message) ? "This member is no longer waiting for approval" : "Could not save the photo. Try again." }, 400);
    }
    if (typeof replaced === "string" && replaced) await removeFiles([replaced], "replaced");
    await processRetentionQueue().catch((e) => console.error("member-files: retention", e));
    return json(req, { ok: true });
  }

  // ── View ──
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json(req, { error: "Bad request" }, 400);
  if (body.action === "view" && UUID.test(String(body.member_id ?? ""))) {
    const { data: paths, error } = await caller.rpc("member_files_for_view", { p_member_id: body.member_id });
    if (error || !paths) return json(req, { error: "Only someone who can approve members may view ID documents" }, 403);
    const out: Record<string, string | null> = {};
    for (const kind of KINDS) {
      const p = (paths as Record<string, string | null>)[kind];
      if (!p) { out[kind] = null; continue; }
      const { data } = await admin.storage.from(BUCKET).createSignedUrl(p, 60);
      out[kind] = data?.signedUrl ?? null;
    }
    await processRetentionQueue().catch((e) => console.error("member-files: retention", e));
    return json(req, { files: out, expires_in: 60 });
  }

  return json(req, { error: "Bad request" }, 400);
});
