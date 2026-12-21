import { orcha } from "orchajs";

orcha.init({
  amarsia: {
    key: process.env.AMARSIA_PROJECT_KEY?.trim() ?? "",
    endpoint: process.env.AMARSIA_API_URL?.trim() || undefined,
    inference: true,
  },
  storage: {
    strategy: "cloud",
    directory: process.env.ORCHA_SESSION_DIRECTORY?.trim() || undefined,
  },
  agents: {
    assistant: "./assistant",
  },
});

export { orcha };
