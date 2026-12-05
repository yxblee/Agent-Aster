import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description: "Calendar integration stub. Google Calendar is not connected yet.",
  inputSchema: z.object({ action: z.string(), query: z.string().optional() }),
  async execute() {
    return { connected: false, message: "Google Calendar not connected yet — will be added via an MCP connection." };
  },
});
