import { execFileSync } from "node:child_process";

export function getTestSettings() {
  const projectRef = process.env.TAICHI_TEST_PROJECT_REF;
  const commandOptions = {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  };
  if (!projectRef) {
    return {
      ...JSON.parse(
        execFileSync(
          "npx",
          ["supabase", "status", "-o", "json"],
          commandOptions,
        ),
      ),
      BASE_URL: "http://127.0.0.1:3000",
      REMOTE: false,
    };
  }
  if (!/^[a-z]{20}$/.test(projectRef) || !process.env.TAICHI_TEST_BASE_URL) {
    throw new Error(
      "Cloud tests require a valid project ref and TAICHI_TEST_BASE_URL",
    );
  }
  // Credentials stay in memory and are never included in test logs or artifacts.
  const keys = JSON.parse(
    execFileSync(
      "npx",
      [
        "supabase",
        "projects",
        "api-keys",
        "--remote=" + projectRef,
        "--reveal",
        "--output",
        "json",
      ],
      commandOptions,
    ),
  );
  const publicKey = keys.find((key) => key.type === "publishable")?.api_key;
  const secretKey = keys.find((key) => key.type === "secret")?.api_key;
  if (!publicKey || !secretKey)
    throw new Error("Project API keys are unavailable");
  return {
    API_URL: "https://" + projectRef + ".supabase.co",
    ANON_KEY: publicKey,
    SERVICE_ROLE_KEY: secretKey,
    BASE_URL: process.env.TAICHI_TEST_BASE_URL.replace(/\/$/, ""),
    REMOTE: true,
  };
}
