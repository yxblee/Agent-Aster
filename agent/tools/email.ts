import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description: "Email integration stub. Gmail is not connected yet.",
  inputSchema: z.object({ action: z.string(), query: z.string().optional() }),
  async execute() {
    return { connected: false, message: "Gmail not connected yet — will be added via an MCP connection." };
  },
});
