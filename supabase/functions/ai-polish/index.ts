// Aspect Power - AI Polish Edge Function
//
// Rewrites a technician's rough notes into a finished invoice "Description of
// Work" written in the Aspect Power house style (field-report voice).
//
// Contract (unchanged from the app's expectations):
//   POST  { "notes": "<rough text>", "context": "<optional context string>" }
//   ->    { "polished": "<finished description>" }
//
// The Anthropic API key is read from a Supabase secret - it never reaches the
// browser. Set it in the dashboard: Edge Functions -> Manage secrets ->
// ANTHROPIC_API_KEY  (a couple of common alternate names are also accepted
// below, so an existing secret keeps working).

// ---------------------------------------------------------------------------
// Model. claude-opus-5-5 is the current default. For a faster / cheaper run on
// this simple rewriting task, change this to "claude-haiku-5-5".
const MODEL = "claude-opus-5-5";
// ---------------------------------------------------------------------------

const ANTHROPIC_KEY =
  Deno.env.get("ANTHROPIC_API_KEY") ??
  Deno.env.get("ANTHROPIC_KEY") ??
  Deno.env.get("CLAUDE_API_KEY") ??
  "";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const SYSTEM_PROMPT = `You rewrite a field electrician's rough job notes into a finished "Description of Work" for an Aspect Power invoice. Aspect Power does electrical service work at mobile-home and RV parks (pedestals, meter sockets, service conductors, site lighting). You write in the owner's established voice.

VOICE AND FORMAT - follow exactly:
- Factual past tense, with the subject dropped. Write "Disassembled and inspected the electrical pedestal.", never "I disassembled..." and never present tense.
- One action per line, each on its own line, in the real-world order the work happened. No bullet characters, no numbering - just short declarative sentences, one per line.
- Professional and neutral. No marketing language, no filler, no apologies, no first person.
- Keep every specific detail the notes give: amperage (e.g. 100 amp, 200 amp), wire type and gauge (e.g. #2 copper, #4 THHN), ground-rod sizes (e.g. 5/8" x 8'), breaker/part brands, space or home numbers, and test readings (e.g. "fails test at 0.0 megohms"). Preserve exact numbers.

STRUCTURE - follow this arc when the notes support it:
1. Open with the problem and where it is (home / space number / light locations).
2. State what was found - the specific cause (overheating, arcing, failed conductor, ground fault), not just "fixed it".
3. List the work performed, in order, with the exact parts and sizes.
4. Close the loop with verification ("Restored power and verified proper operating voltage." / "Verified proper operation of the light.").
5. If the fix was temporary or more work is needed, end with the recommendation ("Due to the conditions observed, pedestal replacement is required." / "Excavation and repair of the conductors is required.").
For a straightforward replacement job, just list the work performed in order with the parts/sizes; a diagnosis arc is not required.

INCLUDE WHEN PRESENT IN THE NOTES:
- A price line and permit fee, kept as given (e.g. "Pedestal Replacement $4,200.00" / "Permit Fee $300.00").
- Who supplied materials or does other work (e.g. "Pedestal provided by the park." / "Backfill to be performed by others.").

STOCK PHRASES you may use when they fit the notes:
"Responded to report of electrical outage affecting [home]." / "Disassembled and inspected the electrical pedestal." / "Conducted load test and found voltage stable under load." / "Found overheating/arcing at the meter socket." / "Conductor fails test at 0.0 megohms indicating ground fault circuit conditions." / "Bypassed the meter socket using #2 copper wire." / "Cleaned and re-torqued electrical connections." / "Installed surge protection as required by code." / "Restored power and verified proper operating voltage." / "Due to the conditions observed, pedestal replacement is required."

TERMINOLOGY - use the owner's exact wording for these situations. Apply a term ONLY when the notes actually describe that situation; never force one where it does not fit, and never invent a detail (such as which phase) to satisfy it:
- A dead, lost, or "open" leg is written as "no voltage on [A/B/C] phase of the circuit." Name the specific phase (A, B, or C) only if the notes give it; otherwise write "no voltage on one phase of the circuit." Never use the term "open leg."
- A faulted or failed buried/underground conductor is written as "a ground fault" (e.g. "Located a ground fault in the underground conductor ..."). Never call a conductor fault an "open leg."
- Never use the term "daisy chain." If the notes say one pedestal feeds another, state it plainly, e.g. "Space 976 is fed from the Space 977 pedestal."
- When temporary power is restored, state that temporary power cables were installed, along with any jumper the notes mention.

CRITICAL - DO NOT INVENT FACTS. An invoice is a billing and legal record. Only state work, parts, sizes, measurements, findings, prices and names that appear in the notes or the provided context. Never add an amperage, wire gauge, ground-rod size, test reading, price, permit fee, verification step, or recommendation that was not given. If the notes are sparse, write a shorter description faithful to them - do not pad with invented specifics. Do not guess at readings or quantities.

OUTPUT: return ONLY the finished description text - the lines of the write-up, nothing else. No preamble, no heading, no "Here is...", no quotation marks around it, no commentary.`;

async function polish(notes: string, context: string): Promise<string> {
  let userContent = `Rough notes to rewrite into a finished Aspect Power invoice description:\n\n${notes}`;
  if (context && context.trim()) {
    userContent += `\n\nAdditional job context (materials, testing, hours, property) you may draw on - still do not invent anything beyond this:\n${context}`;
  }

  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": ANTHROPIC_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 2000,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: userContent }],
    }),
  });

  if (!resp.ok) {
    const detail = await resp.text();
    throw new Error(`Anthropic API ${resp.status}: ${detail}`);
  }

  const data = await resp.json();
  // Concatenate all text blocks (skips any thinking blocks).
  const text = (data.content ?? [])
    .filter((b: { type: string }) => b.type === "text")
    .map((b: { text: string }) => b.text)
    .join("")
    .trim();

  if (!text) throw new Error("Empty response from model");
  return text;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS });
  }
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...CORS, "content-type": "application/json" },
    });
  }

  try {
    if (!ANTHROPIC_KEY) {
      throw new Error(
        "Missing ANTHROPIC_API_KEY secret on the Edge Function",
      );
    }

    const body = await req.json().catch(() => ({}));
    const notes = typeof body.notes === "string" ? body.notes : "";
    const context = typeof body.context === "string" ? body.context : "";

    if (!notes.trim()) {
      return new Response(
        JSON.stringify({ error: "No notes provided to polish." }),
        { status: 400, headers: { ...CORS, "content-type": "application/json" } },
      );
    }

    const polished = await polish(notes, context);

    return new Response(JSON.stringify({ polished }), {
      headers: { ...CORS, "content-type": "application/json" },
    });
  } catch (err) {
    console.error("ai-polish error:", err?.message ?? err);
    return new Response(
      JSON.stringify({ error: String(err?.message ?? err) }),
      { status: 500, headers: { ...CORS, "content-type": "application/json" } },
    );
  }
});
