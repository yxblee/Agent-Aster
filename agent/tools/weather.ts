import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { tenantFromCtx } from "../lib/tenant";
import { weatherForCity } from "../lib/weather";
import { clean, parseJsonValue } from "../lib/tooling";

export default defineTool({
  description: "Get current weather and a short forecast for a city, defaulting to the profile home city.",
  inputSchema: z.object({ city: z.string().optional() }),
  async execute(input, ctx) {
    let city = input.city;
    if (!city) {
      const tenant = tenantFromCtx(ctx);
      const sql = await db();
      const rows = await sql.unsafe("select data from profile where tenant=$1", [tenant]);
      city = parseJsonValue(rows[0]?.data)?.home_city;
    }
    if (!city) throw new Error("No city supplied and profile.home_city is not set");
    return clean(await weatherForCity(city));
  },
});
