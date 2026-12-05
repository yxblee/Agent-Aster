import { defineAgent } from "eve";

export default defineAgent({
  model: "openai/gpt-6-luna-fast",
  reasoning: "high",
  modelOptions: {
    providerOptions: {
      gateway: { models: ["nvidia/nemotron-3.5-lightning-free"] },
    },
  },
});
