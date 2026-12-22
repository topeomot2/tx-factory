import { describe, expect, it } from "vitest";
import { createBroker, Refused } from "./broker.ts";
import { Transient } from "./errors.ts";

/** A broker client whose server answers `status` and `reply`. */
function answering(status: number, reply: unknown) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const broker = createBroker({
    url: "https://broker.test",
    token: "secret-token",
    event: "poll",
    fetch: (url, init) => {
      calls.push({
        url: url instanceof Request ? url.url : String(url),
        init,
      });
      return Promise.resolve(Response.json(reply, { status }));
    },
  });
  return { broker, calls };
}

describe("the broker client", () => {
  it("signs each call and names its event", async () => {
    const { broker, calls } = answering(200, { issues: [3, 4] });
    expect(await broker.approvedIssues()).toEqual([3, 4]);
    const headers = new Headers(calls[0]?.init?.headers);
    expect(calls[0]?.url).toBe("https://broker.test/github/issues");
    expect(calls[0]?.init?.method).toBe("GET");
    expect(headers.get("authorization")).toBe("Bearer secret-token");
    expect(headers.get("x-factory-event")).toBe("poll");
  });

  it("reads the controls it knows and drops the rest", async () => {
    const { broker, calls } = answering(200, {
      issue: 3,
      approved: { value: true, eventId: 9, label: "approved" },
      budget: { value: 10 },
      ignored: [],
    });
    expect(await broker.controls(3)).toEqual({
      approved: { value: true, eventId: 9 },
      budget: { value: 10 },
    });
    expect(calls[0]?.url).toBe("https://broker.test/github/issues/3/controls");
  });

  it("reads an issue, and finds a branch's PR or none", async () => {
    const issue = { title: "T", body: "B", ownerComments: [] };
    expect(await answering(200, issue).broker.issue(3)).toEqual(issue);
    const pull = { number: 9, html_url: "https://x/9" };
    const found = answering(200, { pull });
    expect(await found.broker.openPullFor("task/3")).toEqual(pull);
    expect(found.calls[0]?.url).toBe(
      "https://broker.test/github/pulls?branch=task%2F3",
    );
    const none = answering(200, { pull: null });
    expect(await none.broker.openPullFor("task/3")).toBeUndefined();
  });

  it("sends each action's body", async () => {
    const { broker, calls } = answering(200, { number: 9, html_url: "u" });
    const pull = { issue: 3, branch: "task/3", title: "T", body: "B" };
    expect(await broker.openPull(pull)).toEqual({ number: 9, html_url: "u" });
    await broker.comment(3, "hello");
    await broker.label(3, { add: ["needs-human"] });
    await broker.merge(9, "abc");
    expect(
      calls.map(({ url, init }) => [
        init?.method,
        url.replace("https://broker.test/github", ""),
        init?.body,
      ]),
    ).toEqual([
      ["POST", "/pulls", JSON.stringify(pull)],
      ["POST", "/comments", '{"issue":3,"body":"hello"}'],
      ["POST", "/labels", '{"issue":3,"add":["needs-human"]}'],
      ["POST", "/merge", '{"pull":9,"sha":"abc"}'],
    ]);
  });

  it("passes on why the broker or GitHub refused", async () => {
    const refused = answering(403, { error: "refused", reasons: ["a", "b"] });
    await expect(refused.broker.merge(1, "x")).rejects.toEqual(
      new Refused(["a", "b"]),
    );
    const github = answering(409, {
      error: "github",
      status: 409,
      message: "Head branch was modified",
    });
    await expect(github.broker.merge(1, "x")).rejects.toThrow(
      "GitHub: Head branch was modified",
    );
  });

  it("marks what may pass on its own, and nothing else", async () => {
    for (const status of [429, 500, 502]) {
      await expect(
        answering(status, {}).broker.approvedIssues(),
      ).rejects.toBeInstanceOf(Transient);
    }
    const unauthorized = answering(401, { error: "unauthorized" });
    const failed = unauthorized.broker.approvedIssues();
    await expect(failed).rejects.toThrow("answered 401");
    await expect(failed).rejects.not.toBeInstanceOf(Transient);
  });

  it("does not repeat the request when the network fails", async () => {
    const broker = createBroker({
      url: "https://broker.test",
      token: "secret-token",
      event: "poll",
      fetch: () => Promise.reject(new Error("bad header secret-token")),
    });
    const failed = broker.approvedIssues();
    await expect(failed).rejects.toBeInstanceOf(Transient);
    await expect(failed).rejects.not.toThrow("secret-token");
  });
});
