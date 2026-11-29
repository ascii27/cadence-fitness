import { api, NetworkError, UnauthorizedError } from "@/lib/api";
import { _resetSession, getToken, onTokenChange, setToken } from "@/lib/session";

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;

const json = (status: number, body: unknown) =>
  Promise.resolve({ status, ok: status >= 200 && status < 300, json: async () => body } as Response);

beforeEach(() => {
  fetchMock.mockReset();
  _resetSession();
});

describe("api client", () => {
  it("sends the bearer token", async () => {
    await setToken("cad_abc");
    fetchMock.mockReturnValueOnce(json(200, { ok: true }));
    await api.get("/api/auth/me");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://cadence-fitness.exe.xyz/api/auth/me");
    expect(init.headers.Authorization).toBe("Bearer cad_abc");
  });

  it("a 401 clears the stored token and notifies listeners", async () => {
    await setToken("cad_expired");
    const seen: (string | null)[] = [];
    onTokenChange((t) => seen.push(t));
    fetchMock.mockReturnValueOnce(json(401, { detail: "Not authenticated" }));
    await expect(api.get("/api/sessions/today")).rejects.toBeInstanceOf(UnauthorizedError);
    expect(getToken()).toBeNull();
    expect(seen).toEqual([null]);
  });

  it("transport failures become NetworkError (queueable)", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Network request failed"));
    await expect(api.post("/api/sessions/log", {})).rejects.toBeInstanceOf(NetworkError);
  });

  it("surfaces the server's detail on other errors", async () => {
    fetchMock.mockReturnValueOnce(json(409, { detail: "Revert window has passed" }));
    await expect(api.post("/api/routine/revert")).rejects.toThrow("Revert window has passed");
  });
});
