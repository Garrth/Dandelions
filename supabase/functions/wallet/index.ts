// Links a Stellar wallet to a member, after the member proves the wallet is theirs.
// The site asks the wallet app (Freighter) to sign a short message that names the member.
// Only a signature from that wallet's own secret key passes. We never see or keep any secret key.
// The site calls this with {"action": "link", "network": "testnet", "address": "G...", "signature": "<base64>"}.
// One file on purpose, so it can be pasted into the Supabase dashboard editor.

export const NETWORKS = ["testnet"]; // "public" gets added after the lawyer review

export function linkMessage(memberId, network) {
  return "Dandelions wallet link\nMember: " + memberId + "\nNetwork: " + network;
}

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

function fromBase64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// True if `signature` is `address` signing `message`. Accepts the SEP-53 way
// (sha256 of "Stellar Signed Message:\n" + message, what Freighter does now) and the older plain sha256.
export async function signedBy(Keypair, address, message, signature) {
  let kp, sig;
  try { kp = Keypair.fromPublicKey(address); sig = fromBase64(signature); } catch { return false; }
  if (sig.length !== 64) return false;
  const enc = new TextEncoder();
  const sep53 = await sha256(enc.encode("Stellar Signed Message:\n" + message));
  const plain = await sha256(enc.encode(message));
  try { return kp.verify(sep53, sig) || kp.verify(plain, sig); } catch { return false; }
}

// deps: { isVerified(), addressOwner(network, address) -> memberId|null, saveWallet(memberId, network, address) -> bool, Keypair }
export async function link(deps, user, body) {
  const { network, address, signature } = body || {};
  if (!NETWORKS.includes(network) || typeof address !== "string" || !/^G[A-Z2-7]{55}$/.test(address) || typeof signature !== "string" || signature.length > 200)
    return { error: "bad_request" };
  if (!(await deps.isVerified())) return { error: "not_verified" };
  if (!(await signedBy(deps.Keypair, address, linkMessage(user.id, network), signature))) return { error: "bad_signature" };
  const owner = await deps.addressOwner(network, address);
  if (owner && owner !== user.id) return { error: "address_taken" };
  if (!(await deps.saveWallet(user.id, network, address))) return { error: "save_failed" };
  return { status: "linked", address };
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
  const { Keypair } = await import("npm:@stellar/stellar-sdk@17");
  const env = (k) => Deno.env.get(k);
  const asUser = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: req.headers.get("Authorization") || "" } },
  });
  const { data } = await asUser.auth.getUser();
  if (!data || !data.user) return null;
  const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  return {
    user: { id: data.user.id },
    deps: {
      Keypair,
      async isVerified() {
        const { data } = await asUser.rpc("is_verified");
        return data === true;
      },
      async addressOwner(network, address) {
        const { data } = await admin.from("wallets").select("member_id").eq("network", network).eq("address", address).maybeSingle();
        return data ? data.member_id : null;
      },
      async saveWallet(memberId, network, address) {
        const { error } = await admin.from("wallets")
          .upsert({ member_id: memberId, network, address, linked_at: new Date().toISOString() }, { onConflict: "member_id,network" });
        if (error) console.error("wallet save", error.code);
        return !error;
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
      if (body.action === "link") { const out = await link(ctx.deps, ctx.user, body); return reply(out, out.error ? 400 : 200); }
    } catch (e) {
      console.error("wallet", body.action, e && e.message);
      return reply({ error: "server" }, 500);
    }
    return reply({ error: "unknown_action" }, 400);
  });
}
