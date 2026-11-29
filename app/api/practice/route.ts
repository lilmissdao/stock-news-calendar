import snapshot from "@/data/practice-market.json";

/** The practice days (full sessions from Alpaca). Rebuild them with `npm run practice`. */
export async function GET() {
  return Response.json(snapshot, {
    headers: { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" },
  });
}
