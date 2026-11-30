// Guards the move to preview builds (ASC-84): nothing that only makes sense
// with a dev client or Metro may leak into a build we install on the phone.
import eas from "../../eas.json";
import pkg from "../../package.json";

type Profile = { extends?: string; developmentClient?: boolean; env?: Record<string, string>; channel?: string };
const profiles = eas.build as Record<string, Profile>;

function resolvedEnv(name: string): Record<string, string> {
  const p = profiles[name];
  return { ...(p.extends ? resolvedEnv(p.extends) : {}), ...(p.env ?? {}) };
}

describe("EAS build config", () => {
  it("has no development (dev client) profile", () => {
    expect(profiles.development).toBeUndefined();
    for (const [name, p] of Object.entries(profiles)) {
      expect({ name, developmentClient: p.developmentClient ?? false }).toEqual({ name, developmentClient: false });
    }
  });

  it("does not depend on expo-dev-client", () => {
    expect(pkg.dependencies).not.toHaveProperty("expo-dev-client");
    expect(pkg.scripts.start).not.toContain("--dev-client");
  });

  it.each(["preview", "production"])("%s points at the hosted API without dev login", (name) => {
    const env = resolvedEnv(name);
    expect(env.EXPO_PUBLIC_API_URL).toBe("https://cadence-fitness.exe.xyz");
    expect(env.EXPO_PUBLIC_DEV_LOGIN).toBeUndefined();
    expect(profiles[name].channel).toBe(name);
  });
});
