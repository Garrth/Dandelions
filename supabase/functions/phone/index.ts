// Phone check for members: a code by text (or voice call) to the member's own phone, through Twilio Verify.
// Only real phone numbers pass: Twilio Lookup says what kind of line it is, and internet numbers
// (Google Voice and similar), prepaid toll-free and the like are turned down. One member per phone.
// The site calls this with {"action": "start", phone, channel} and then {"action": "check", code}.
// One file on purpose, so it can be pasted into the Supabase dashboard editor.

export const MAX_STARTS_PER_DAY = 5; // code requests per member per day
export const MAX_PHONE_PER_DAY = 3; // codes to one phone per day, from anyone
export const MAX_SITE_PER_DAY = 500; // codes for the whole site per day (about $30 of Twilio), so the bill can't run away
export const MAX_TRIES = 5; // wrong codes per request
export const CODE_MINUTES = 10;
export const OK_LINES = ["mobile", "landline", "personal"]; // everything else (nonFixedVoip, fixedVoip, tollFree, ...) is refused

export function e164(phone) {
  const d = String(phone || "").replace(/\D/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d[0] === "1") return "+" + d;
  return "";
}

// deps: { isMember(id), phoneOwner(phone) -> memberId|null, myPhone(id) -> phone|null, startsToday(id), phoneStartsToday(phone),
//   siteStartsToday(), lineType(phone) -> string|null, saveTry(fields) -> id, lastTry(id) -> row|null, updateTry(id, fields),
//   savePhone(id, phone, lineType) -> bool, sendCode(to, channel) -> bool, checkCode(to, code) -> bool }
export async function start(deps, user, body) {
  const phone = e164(body && body.phone);
  const channel = body && body.channel === "call" ? "call" : "sms";
  if (!phone) return { error: "bad_phone" };
  if (!(await deps.isMember(user.id))) return { error: "not_a_member" };
  if (await deps.myPhone(user.id)) return { status: "verified" };
  const owner = await deps.phoneOwner(phone);
  if (owner && owner !== user.id) return { error: "phone_taken" };
  if ((await deps.startsToday(user.id)) >= MAX_STARTS_PER_DAY) return { error: "too_many" };
  if ((await deps.phoneStartsToday(phone)) >= MAX_PHONE_PER_DAY) return { error: "phone_busy" };
  if ((await deps.siteStartsToday()) >= MAX_SITE_PER_DAY) return { error: "site_busy" };
  const line = await deps.lineType(phone);
  if (!line) return { error: "lookup_failed" };
  if (!OK_LINES.includes(line)) {
    await deps.saveTry({ member_id: user.id, phone, line_type: line, status: "refused" });
    return { error: "not_a_real_phone" };
  }
  const ch = line === "landline" ? "call" : channel; // landlines can't get texts
  if (!(await deps.sendCode(phone, ch))) return { error: "send_failed" };
  await deps.saveTry({ member_id: user.id, phone, line_type: line, status: "pending" });
  return { status: "sent", last4: phone.slice(-4), channel: ch };
}

export async function check(deps, user, body) {
  const code = body && body.code;
  if (typeof code !== "string" || !/^[0-9]{4,10}$/.test(code)) return { error: "bad_request" };
  const t = await deps.lastTry(user.id);
  if (!t || t.status !== "pending") return { error: "no_request" };
  if (Date.now() - new Date(t.created_at).getTime() > CODE_MINUTES * 60000) {
    await deps.updateTry(t.id, { status: "expired" });
    return { error: "expired" };
  }
  if (t.tries >= MAX_TRIES) return { error: "too_many_tries" };
  if (!(await deps.checkCode(t.phone, code))) {
    const used = t.tries + 1;
    await deps.updateTry(t.id, { tries: used });
    return { error: "wrong_code", triesLeft: MAX_TRIES - used };
  }
  const owner = await deps.phoneOwner(t.phone);
  if (owner && owner !== user.id) return { error: "phone_taken" };
  // Two accounts racing for one phone: the unique rule in the database lets only one win.
  if (!(await deps.savePhone(user.id, t.phone, t.line_type))) return { error: "phone_taken" };
  await deps.updateTry(t.id, { status: "verified" });
  return { status: "verified", last4: t.phone.slice(-4) };
}

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function setup(req) {
  const { createClient } = await import("jsr:@supabase/supabase-js@2");
  const env = (k) => Deno.env.get(k);
  const asUser = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: req.headers.get("Authorization") || "" } },
  });
  const { data } = await asUser.auth.getUser();
  if (!data || !data.user) return null;
  const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  const auth = "Basic " + btoa(env("TWILIO_ACCOUNT_SID") + ":" + env("TWILIO_AUTH_TOKEN"));
  const verify = "https://verify.twilio.com/v2/Services/" + env("TWILIO_VERIFY_SID");
  const twilio = async (path, form) => {
    const res = await fetch(verify + path, {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form),
    });
    const json = await res.json().catch(() => ({}));
    // Only the status and Twilio's error code are logged, never the phone number or code.
    if (!res.ok) console.error("twilio", path, res.status, json.code);
    return res.ok ? json : null;
  };
  const since = () => new Date(Date.now() - 86400000).toISOString();
  const count = async (q) => { const { count } = await q; return count || 0; };
  const tries = () => admin.from("phone_tries").select("id", { count: "exact", head: true });
  return {
    user: { id: data.user.id },
    deps: {
      async isMember(id) {
        const { data } = await admin.from("members").select("id").eq("id", id).maybeSingle();
        return !!data;
      },
      async phoneOwner(phone) {
        const { data } = await admin.from("member_phones").select("member_id").eq("phone", phone).maybeSingle();
        return data ? data.member_id : null;
      },
      async myPhone(id) {
        const { data } = await admin.from("member_phones").select("phone").eq("member_id", id).maybeSingle();
        return data ? data.phone : null;
      },
      startsToday: (id) => count(tries().eq("member_id", id).gte("created_at", since())),
      phoneStartsToday: (phone) => count(tries().eq("phone", phone).gte("created_at", since())),
      siteStartsToday: () => count(tries().gte("created_at", since())),
      async lineType(phone) {
        const res = await fetch("https://lookups.twilio.com/v2/PhoneNumbers/" + encodeURIComponent(phone) + "?Fields=line_type_intelligence", {
          headers: { Authorization: auth },
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) { console.error("lookup", res.status, json.code); return null; }
        const t = json.line_type_intelligence && json.line_type_intelligence.type;
        return t || "unknown";
      },
      async saveTry(fields) {
        const { data, error } = await admin.from("phone_tries").insert(fields).select("id").single();
        if (error) console.error("try save", error.code);
        return data && data.id;
      },
      async lastTry(id) {
        const { data } = await admin.from("phone_tries").select("*").eq("member_id", id).neq("status", "refused")
          .order("created_at", { ascending: false }).limit(1).maybeSingle();
        return data;
      },
      async updateTry(id, fields) {
        const { error } = await admin.from("phone_tries").update(fields).eq("id", id);
        if (error) console.error("try update", error.code);
      },
      async savePhone(id, phone, lineType) {
        const { error } = await admin.from("member_phones").insert({ member_id: id, phone, line_type: lineType });
        if (error) console.error("phone save", error.code);
        return !error;
      },
      async sendCode(to, channel) {
        return !!(await twilio("/Verifications", { To: to, Channel: channel }));
      },
      async checkCode(to, code) {
        const res = await twilio("/VerificationCheck", { To: to, Code: code });
        return !!res && res.status === "approved";
      },
    },
  };
}

// Runs only on Supabase (Deno). Tests import the functions above without starting a server.
if (typeof Deno !== "undefined") {
  Deno.serve(async (req) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    const ctx = await setup(req);
    if (!ctx) return reply({ error: "not_signed_in" }, 401);
    const body = await req.json().catch(() => ({}));
    try {
      if (body.action === "start") { const out = await start(ctx.deps, ctx.user, body); return reply(out, out.error ? 400 : 200); }
      if (body.action === "check") { const out = await check(ctx.deps, ctx.user, body); return reply(out, out.error ? 400 : 200); }
    } catch (e) {
      console.error("phone", body.action, e && e.message);
      return reply({ error: "server" }, 500);
    }
    return reply({ error: "unknown_action" }, 400);
  });
}
