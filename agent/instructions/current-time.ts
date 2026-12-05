import { defineDynamic, defineInstructions } from "eve/instructions";

export default defineDynamic(async (ctx) => {
  const timezone = process.env.OWNER_TIMEZONE || "UTC";
  const timestamp = await ctx.memo(ctx.turn?.id ?? null, () => new Date().toISOString());
  return defineInstructions({
    content: `Current date and time: ${timestamp}; default owner timezone: ${timezone}.`,
    role: "user",
  });
});
